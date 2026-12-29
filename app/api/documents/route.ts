import {NextResponse} from 'next/server';
import {UserStorageDocumentKind} from '@prisma/client';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {deletePrivateObject,createPrivateObjectKey,PrivateStorageError,uploadPrivateObject} from '@/lib/private-storage';
import {rateLimit} from '@/lib/rate-limit';
import {PrivateFileUploadError,validatePrivateFileUpload} from '@/lib/private-file-validation';
import {storageAreaForDocumentKind,storageDocumentMaxBytes} from '@/lib/storage-documents';

const maximumDocumentCount=100;
const noStore={'Cache-Control':'private, no-store'};

export async function GET(){
	try{
		const user=await requireUser();
		const documents=await db.userStorageDocument.findMany({
			where:{userId:user.id},
			select:{id:true,kind:true,filename:true,mimeType:true,size:true,createdAt:true,updatedAt:true},
			orderBy:{createdAt:'desc'},
		});
		return NextResponse.json(documents,{headers:noStore});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401,headers:noStore});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403,headers:noStore});
		console.error('[user-documents] Document list failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to load your documents.'},{status:503,headers:noStore});
	}
}

export async function POST(request:Request){
	let pendingObject:{area:ReturnType<typeof storageAreaForDocumentKind>;ownerId:string;key:string}|undefined;
	try{
		const user=await requireUser();
		rateLimit(`user-storage-document:${user.id}`,20,60*60_000);
		if(Number(request.headers.get('content-length')||0)>20*1024*1024+256*1024){
			return NextResponse.json({error:'The selected document is too large.'},{status:413,headers:noStore});
		}
		const form=await request.formData();
		const file=form.get('file');
		const kind=Object.values(UserStorageDocumentKind).find(value=>value===form.get('kind'));
		if(!kind)return NextResponse.json({error:'Choose a valid document category.'},{status:400,headers:noStore});
		if(!(file instanceof File))return NextResponse.json({error:'Choose a document to upload.'},{status:400,headers:noStore});
		const area=storageAreaForDocumentKind(kind);
		const maxBytes=storageDocumentMaxBytes(kind);
		const bytes=Buffer.from(await file.arrayBuffer());
		const validated=validatePrivateFileUpload(file,bytes,area,maxBytes);
		if(await db.userStorageDocument.count({where:{userId:user.id}})>=maximumDocumentCount){
			return NextResponse.json({error:'The document limit has been reached.'},{status:409,headers:noStore});
		}
		const key=createPrivateObjectKey(area,user.id,validated.contentType);
		pendingObject={area,ownerId:user.id,key};
		await uploadPrivateObject(area,user.id,key,bytes,validated.contentType);
		const document=await db.$transaction(async tx=>{
			const created=await tx.userStorageDocument.create({data:{
				userId:user.id,kind,filename:file.name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,255)||'document',
				storageKey:key,mimeType:validated.contentType,size:validated.size,
			}});
			await tx.auditLog.create({data:{
				actorId:user.id,action:'USER_STORAGE_DOCUMENT_UPLOADED',entity:'USER_STORAGE_DOCUMENT',entityId:created.id,
				metadata:{kind,size:validated.size,mimeType:validated.contentType},
			}});
			return created;
		});
		pendingObject=undefined;
		return NextResponse.json({
			id:document.id,kind:document.kind,filename:document.filename,mimeType:document.mimeType,
			size:document.size,createdAt:document.createdAt,updatedAt:document.updatedAt,
		},{status:201,headers:noStore});
	}catch(error){
		if(pendingObject)await deletePrivateObject(pendingObject.area,pendingObject.ownerId,pendingObject.key);
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401,headers:noStore});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403,headers:noStore});
		if(error instanceof Error&&error.message==='RATE_LIMITED')return NextResponse.json({error:'Too many document uploads. Try again later.'},{status:429,headers:noStore});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status,headers:noStore});
		if(error instanceof PrivateFileUploadError)return NextResponse.json({error:error.message},{status:error.status,headers:noStore});
		console.error('[user-documents] Upload failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to upload the document.'},{status:503,headers:noStore});
	}
}
