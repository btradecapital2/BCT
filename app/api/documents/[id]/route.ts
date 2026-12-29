import {NextResponse} from 'next/server';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';
import {createPrivateObjectKey,createPrivateSignedUrl,deletePrivateObject,PrivateStorageError,uploadPrivateObject} from '@/lib/private-storage';
import {PrivateFileUploadError,validatePrivateFileUpload} from '@/lib/private-file-validation';
import {storageAreaForDocumentKind,storageDocumentMaxBytes} from '@/lib/storage-documents';

type Params={params:Promise<{id:string}>};
const noStore={'Cache-Control':'private, no-store'};

export async function GET(_request:Request,{params}:Params){
	try{
		const user=await requireUser();
		const {id}=await params;
		const document=await db.userStorageDocument.findFirst({
			where:{id,userId:user.id},
			select:{id:true,kind:true,filename:true,mimeType:true,size:true,storageKey:true},
		});
		if(!document)return NextResponse.json({error:'Document not found.'},{status:404,headers:noStore});
		const url=await createPrivateSignedUrl(storageAreaForDocumentKind(document.kind),user.id,document.storageKey,120);
		return NextResponse.json({
			id:document.id,filename:document.filename,mimeType:document.mimeType,size:document.size,url,
		},{headers:noStore});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401,headers:noStore});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403,headers:noStore});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status,headers:noStore});
		console.error('[user-documents] Document access failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to access this document.'},{status:503,headers:noStore});
	}
}

export async function PATCH(request:Request,{params}:Params){
	let pendingObject:{area:ReturnType<typeof storageAreaForDocumentKind>;ownerId:string;key:string}|undefined;
	try{
		const user=await requireUser();
		const {id}=await params;
		const previous=await db.userStorageDocument.findFirst({
			where:{id,userId:user.id},
			select:{id:true,kind:true,storageKey:true},
		});
		if(!previous)return NextResponse.json({error:'Document not found.'},{status:404,headers:noStore});
		if(Number(request.headers.get('content-length')||0)>20*1024*1024+256*1024){
			return NextResponse.json({error:'The selected document is too large.'},{status:413,headers:noStore});
		}
		const form=await request.formData();
		const file=form.get('file');
		if(!(file instanceof File))return NextResponse.json({error:'Choose a replacement document.'},{status:400,headers:noStore});
		const area=storageAreaForDocumentKind(previous.kind);
		const bytes=Buffer.from(await file.arrayBuffer());
		const validated=validatePrivateFileUpload(file,bytes,area,storageDocumentMaxBytes(previous.kind));
		const newKey=createPrivateObjectKey(area,user.id,validated.contentType);
		pendingObject={area,ownerId:user.id,key:newKey};
		await uploadPrivateObject(area,user.id,newKey,bytes,validated.contentType);
		const updated=await db.$transaction(async tx=>{
			const result=await tx.userStorageDocument.updateMany({
				where:{id:previous.id,userId:user.id,storageKey:previous.storageKey},
				data:{
					filename:file.name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,255)||'document',
					storageKey:newKey,mimeType:validated.contentType,size:validated.size,
				},
			});
			if(result.count!==1)throw new Error('DOCUMENT_CHANGED');
			const document=await tx.userStorageDocument.findUniqueOrThrow({
				where:{id:previous.id},
				select:{id:true,kind:true,filename:true,mimeType:true,size:true,createdAt:true,updatedAt:true},
			});
			await tx.auditLog.create({data:{
				actorId:user.id,action:'USER_STORAGE_DOCUMENT_REPLACED',entity:'USER_STORAGE_DOCUMENT',entityId:document.id,
				metadata:{kind:document.kind,size:validated.size,mimeType:validated.contentType},
			}});
			return document;
		});
		pendingObject=undefined;
		const cleanupPending=!await deletePrivateObject(area,user.id,previous.storageKey);
		return NextResponse.json({
			id:updated.id,kind:updated.kind,filename:updated.filename,mimeType:updated.mimeType,
			size:updated.size,createdAt:updated.createdAt,updatedAt:updated.updatedAt,cleanupPending,
		},{headers:noStore});
	}catch(error){
		if(pendingObject)await deletePrivateObject(pendingObject.area,pendingObject.ownerId,pendingObject.key);
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401,headers:noStore});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403,headers:noStore});
		if(error instanceof Error&&error.message==='DOCUMENT_CHANGED')return NextResponse.json({error:'The document changed before replacement completed. Please retry.'},{status:409,headers:noStore});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status,headers:noStore});
		if(error instanceof PrivateFileUploadError)return NextResponse.json({error:error.message},{status:error.status,headers:noStore});
		console.error('[user-documents] Replacement failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to replace the document.'},{status:503,headers:noStore});
	}
}

export async function DELETE(_request:Request,{params}:Params){
	try{
		const user=await requireUser();
		const {id}=await params;
		const document=await db.$transaction(async tx=>{
			const current=await tx.userStorageDocument.findFirst({
				where:{id,userId:user.id},
				select:{id:true,kind:true,storageKey:true},
			});
			if(!current)return null;
			await tx.userStorageDocument.delete({where:{id:current.id}});
			await tx.auditLog.create({data:{
				actorId:user.id,action:'USER_STORAGE_DOCUMENT_DELETED',entity:'USER_STORAGE_DOCUMENT',entityId:current.id,
				metadata:{kind:current.kind},
			}});
			return current;
		});
		if(!document)return NextResponse.json({error:'Document not found.'},{status:404,headers:noStore});
		const cleanupPending=!await deletePrivateObject(storageAreaForDocumentKind(document.kind),user.id,document.storageKey);
		return NextResponse.json({ok:true,cleanupPending},{headers:noStore});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401,headers:noStore});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403,headers:noStore});
		console.error('[user-documents] Document deletion failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to delete this document.'},{status:503,headers:noStore});
	}
}
