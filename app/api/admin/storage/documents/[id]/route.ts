import {NextResponse} from 'next/server';
import {UserStorageDocumentKind} from '@prisma/client';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {createPrivateSignedUrl,PrivateStorageError} from '@/lib/private-storage';
import {storageAreaForDocumentKind} from '@/lib/storage-documents';

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
	try{
		const admin=await requireAdmin();
		const {id}=await params;
		const document=await db.userStorageDocument.findFirst({
			where:{id,kind:UserStorageDocumentKind.COMPANY},
			select:{id:true,userId:true,kind:true,storageKey:true,filename:true,mimeType:true,size:true},
		});
		if(!document)return NextResponse.json({error:'Company document not found.'},{status:404,headers:{'Cache-Control':'private, no-store'}});
		await db.auditLog.create({data:{
			actorId:admin.id,action:'ADMIN_COMPANY_DOCUMENT_ACCESSED',
			entity:'USER_STORAGE_DOCUMENT',entityId:document.id,metadata:{userId:document.userId},
		}});
		const url=await createPrivateSignedUrl(storageAreaForDocumentKind(document.kind),document.userId,document.storageKey,120);
		return NextResponse.json({
			id:document.id,filename:document.filename,mimeType:document.mimeType,size:document.size,url,
		},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		console.error('[admin-storage] Company document access failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to access this company document.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
