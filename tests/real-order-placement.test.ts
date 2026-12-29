import {AccountMode,OrderSide,OrderType,Prisma} from '@prisma/client';
import {describe,expect,it,vi} from 'vitest';

vi.mock('@/lib/db',()=>({db:{}}));

import {placeRealOrder} from '@/lib/orders';

describe('REAL order placement prohibition',()=>{
	it.each([OrderSide.BUY,OrderSide.SELL])('rejects direct REAL %s order placement before database or quote access',async side=>{
		await expect(placeRealOrder('user-1',{
			instrumentId:'instrument-1',
			side,
			type:OrderType.MARKET,
			quantity:1,
			expectedPrice:100,
			observedAt:new Date().toISOString(),
		},'real-order-key-001')).rejects.toThrow('REAL_EXECUTION_UNAVAILABLE');
	});

	it('keeps REAL and DEMO mode values isolated',()=>{
		expect(AccountMode.REAL).not.toBe(AccountMode.DEMO);
		expect(new Prisma.Decimal(100).toString()).toBe('100');
	});
});
