import {NextResponse} from 'next/server';
import {requireAdmin} from '@/lib/auth';
import {inspectRequiredStorageBuckets} from '@/lib/storage-management';

export const dynamic='force-dynamic';

export async function GET(){
	try{
		await requireAdmin();
		const result=await inspectRequiredStorageBuckets();
		return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		if(error instanceof Error&&error.message==='FORBIDDEN')return NextResponse.json({error:'Forbidden'},{status:403});
		console.error('[admin-storage] Storage inspection failed.',{errorName:error instanceof Error?error.name:'UnknownError'});
		return NextResponse.json({error:'Unable to inspect Supabase Storage.'},{status:503,headers:{'Cache-Control':'private, no-store'}});
	}
}
