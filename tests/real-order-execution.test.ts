import {Prisma} from '@prisma/client';
import {describe,expect,it,vi} from 'vitest';

vi.mock('@/lib/db',()=>({db:{}}));

import {executeRealOrderTx} from '@/lib/orders';

describe('REAL order execution prohibition',()=>{
	it('rejects direct REAL execution at the transaction service boundary',async()=>{
		const tx={} as Prisma.TransactionClient;
		await expect(executeRealOrderTx(tx,'real-order-1',{
			price:100,
			updatedAt:new Date().toISOString(),
			source:'Twelve Data',
		},new Prisma.Decimal(1))).rejects.toThrow('REAL_EXECUTION_UNAVAILABLE');
	});
});
