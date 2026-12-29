import {AccountMode} from '@prisma/client';
import {NextResponse} from 'next/server';
import {requireUser} from '@/lib/auth';
import {db} from '@/lib/db';

export async function GET(_request:Request){
	try{
		const user=await requireUser();
		const currentUser=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,role:true}});
		if(!currentUser||currentUser.status!=='ACTIVE'||currentUser.role!=='USER')return NextResponse.json({error:'This account cannot preview conversions.'},{status:403});
		return NextResponse.json({error:currentUser.accountMode===AccountMode.REAL?'Real account conversion is unavailable because Real accounts do not support cryptocurrency trading.':'Bitcoin conversion is unavailable in Demo mode.'},{status:403});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		console.error('Bitcoin conversion preview rejected.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to create a conversion preview.'},{status:503});
	}
}

export async function POST(_request:Request){
	try{
		const user=await requireUser();
		const currentUser=await db.user.findUnique({where:{id:user.id},select:{accountMode:true,status:true,role:true}});
		if(!currentUser||currentUser.status!=='ACTIVE'||currentUser.role!=='USER')return NextResponse.json({error:'This account cannot submit conversion orders.'},{status:403});
		return NextResponse.json({error:currentUser.accountMode===AccountMode.REAL?'Real account conversion is unavailable because Real accounts do not support cryptocurrency trading.':'Bitcoin conversion is unavailable in Demo mode.'},{status:403});
	}catch(error){
		if(error instanceof Error&&error.message==='UNAUTHORIZED')return NextResponse.json({error:'Unauthorized'},{status:401});
		console.error('Bitcoin conversion submission rejected.',error instanceof Error?error.name:'UnknownError');
		return NextResponse.json({error:'Unable to submit a conversion.'},{status:503});
	}
}
