import {NextResponse} from 'next/server';
import {z,ZodError} from 'zod';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';
import {matchesPrivateFileSignature} from '@/lib/private-file-format';
import {deletePlatformAsset,hasMatchingFileExtension,PrivateStorageError,uploadPlatformAsset} from '@/lib/private-storage';

const maxBytes=10*1024*1024;
const pathSchema=z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).refine(path=>!path.split('/').some(segment=>!segment||segment==='.'||segment==='..'));
const assetSchema=z.object({path:pathSchema});

export async function POST(request:Request){
	try{
		const admin=await requireAdmin();
		if(Number(request.headers.get('content-length')||0)>maxBytes+128*1024){
			return NextResponse.json({error:'Platform images must be 10 MB or smaller.'},{status:413});
		}
		const form=await request.formData();
		const file=form.get('file');
		const path=pathSchema.safeParse(form.get('path'));
		if(!path.success)return NextResponse.json({error:'Choose a valid platform image path.'},{status:400});
		if(!(file instanceof File))return NextResponse.json({error:'Choose a platform image.'},{status:400});
		if(!file.size||file.size>maxBytes)return NextResponse.json({error:'Platform images must be between 1 byte and 10 MB.'},{status:413});
		const bytes=Buffer.from(await file.arrayBuffer());
		if(!matchesPrivateFileSignature(bytes,file.type)||!hasMatchingFileExtension(path.data,file.type)){
			return NextResponse.json({error:'Choose a valid PNG, JPEG, or WebP image with a matching file path.'},{status:415});
		}
		const url=await uploadPlatformAsset(path.data,bytes,file.type);
		await db.auditLog.create({data:{
			actorId:admin.id,action:'PLATFORM_ASSET_UPLOADED',entity:'STORAGE_BUCKET',entityId:'platform-assets',
			metadata:{path:path.data,contentType:file.type,size:bytes.length},
		}});
		return NextResponse.json({ok:true,path:path.data,url},{status:201,headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		console.error('[admin-storage] Platform asset upload failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to upload the platform image.'},{status:503});
	}
}

export async function DELETE(request:Request){
	try{
		const admin=await requireAdmin();
		const {path}=assetSchema.parse(await request.json());
		await deletePlatformAsset(path);
		await db.auditLog.create({data:{
			actorId:admin.id,action:'PLATFORM_ASSET_DELETED',entity:'STORAGE_BUCKET',entityId:'platform-assets',
			metadata:{path},
		}});
		return NextResponse.json({ok:true},{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		if(error instanceof PrivateStorageError)return NextResponse.json({error:error.message},{status:error.status});
		if(error instanceof ZodError)return NextResponse.json({error:'Choose a valid platform image path.'},{status:400});
		console.error('[admin-storage] Platform asset deletion failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to delete the platform image.'},{status:503});
	}
}
