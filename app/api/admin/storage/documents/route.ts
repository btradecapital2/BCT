import {NextResponse} from 'next/server';
import {UserStorageDocumentKind} from '@prisma/client';
import {requireAdmin} from '@/lib/auth';
import {db} from '@/lib/db';

export async function GET(){
	try{
		await requireAdmin();
		const documents=await db.userStorageDocument.findMany({
			where:{kind:UserStorageDocumentKind.COMPANY},
			select:{
				id:true,kind:true,filename:true,mimeType:true,size:true,createdAt:true,
				user:{select:{id:true,name:true,email:true}},
			},
			orderBy:{createdAt:'desc'},take:100,
		});
		return NextResponse.json(documents,{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		console.error('[admin-storage] Company document list failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to load company documents.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
