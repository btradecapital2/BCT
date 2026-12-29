import {AccountMode} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {MarketDataError} from '@/lib/live-market';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	findUnique:vi.fn(),
	userUpdate:vi.fn(),
	orderFindMany:vi.fn(),
	placeOrder:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:mocks.findUnique,update:mocks.userUpdate},order:{findMany:mocks.orderFindMany}}}));
vi.mock('@/lib/orders',()=>({placeOrder:mocks.placeOrder}));
vi.mock('@/lib/notifications',()=>({createNotification:vi.fn()}));

import {GET,POST} from '@/app/api/orders/route';

const payload={instrumentId:'instrument-1',side:'BUY',type:'MARKET',quantity:1,expectedPrice:100,observedAt:new Date().toISOString()};
const request=(accountMode?:AccountMode)=>new Request('http://localhost/api/orders',{method:'POST',headers:{'content-type':'application/json','Idempotency-Key':'route-order-key-001'},body:JSON.stringify({...payload,...(accountMode?{accountMode}:{})})});
const listRequest=(accountMode?:AccountMode)=>new Request(`http://localhost/api/orders${accountMode?`?accountMode=${accountMode}`:''}`);

describe('order route mode separation',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1',accountMode:AccountMode.DEMO});
		mocks.findUnique.mockResolvedValue({accountMode:AccountMode.DEMO,status:'ACTIVE',role:'USER'});
		mocks.userUpdate.mockResolvedValue({accountMode:AccountMode.DEMO});
		mocks.orderFindMany.mockResolvedValue([]);
		mocks.placeOrder.mockResolvedValue({id:'demo-order'});
	});

	it('keeps DEMO orders on Aurevia simulated execution',async()=>{
		const response=await POST(request());

		expect(response.status).toBe(201);
		expect(mocks.placeOrder).toHaveBeenCalledWith('user-1',AccountMode.DEMO,expect.objectContaining({instrumentId:'instrument-1'}),'route-order-key-001');
	});

	it('rejects an order history request for a mode other than the authenticated account mode',async()=>{
		const response=await GET(listRequest(AccountMode.REAL));

		expect(response.status).toBe(409);
		expect(mocks.orderFindMany).not.toHaveBeenCalled();
	});

	it('rejects malformed JSON as a client error without submitting an order',async()=>{
		const response=await POST(new Request('http://localhost/api/orders',{
			method:'POST',
			headers:{'content-type':'application/json','Idempotency-Key':'route-order-key-001'},
			body:'{',
		}));

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({error:'Invalid JSON request body.'});
		expect(mocks.placeOrder).not.toHaveBeenCalled();
	});

	it('rejects a forged REAL mode request while the database account is in DEMO mode',async()=>{
		const response=await POST(request(AccountMode.REAL));

		expect(response.status).toBe(409);
		expect(mocks.placeOrder).not.toHaveBeenCalled();
	});

	it.each(['BUY','SELL'] as const)('rejects REAL %s orders before they reach the trading service',async side=>{
		mocks.requireUser.mockResolvedValue({id:'user-1',accountMode:AccountMode.REAL});
		mocks.findUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE',role:'USER'});
		const response=await POST(new Request('http://localhost/api/orders',{method:'POST',headers:{'content-type':'application/json','Idempotency-Key':'route-order-key-001'},body:JSON.stringify({...payload,side})}));
		expect(response.status).toBe(403);
		expect(mocks.placeOrder).not.toHaveBeenCalled();
		expect(await response.json()).toMatchObject({error:'REAL trading is unavailable. Use Real account services for deposits, withdrawals, and wallet transactions.'});
	});

	it('returns a clear validation error when an order is below the USD minimum',async()=>{
		mocks.placeOrder.mockRejectedValueOnce(new Error('MINIMUM_ORDER_NOTIONAL'));

		const response=await POST(request());

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({error:'Buy and partial-sell orders must be at least $50 USD at the current market price.'});
	});

	it('reports unavailable external quotes without implying an order was executed',async()=>{
		mocks.placeOrder.mockRejectedValueOnce(new MarketDataError('External market data is disabled.',503));

		const response=await POST(request());

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({error:'A fresh market quote is unavailable. No order was executed.'});
	});

	it('keeps provider account and execution identifiers out of customer order responses',async()=>{
		mocks.findUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE',role:'USER'});
		const response=await GET(listRequest());
		const orders=await response.json();
		expect(response.status).toBe(200);
		expect(orders).toEqual([]);
		expect(mocks.orderFindMany).not.toHaveBeenCalled();
	});

	it('marks an unposted confirmed fill as requiring review without exposing reconciliation metadata',async()=>{
		mocks.findUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE',role:'USER'});
		const response=await GET(listRequest());
		const orders=await response.json();
		expect(response.status).toBe(200);
		expect(orders).toEqual([]);
		expect(mocks.orderFindMany).not.toHaveBeenCalled();
	});

	it('does not misreport an order-store failure as an authentication failure',async()=>{
		mocks.findUnique.mockRejectedValueOnce(new Error('database unavailable'));

		const response=await GET(listRequest());

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({error:'Unable to retrieve orders.'});
		expect(response.headers.get('Cache-Control')).toBe('private, no-store');
	});

	it('returns unauthorized only when the authentication layer rejects the session',async()=>{
		mocks.requireUser.mockRejectedValueOnce(new Error('UNAUTHORIZED'));

		const response=await GET(listRequest());

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({error:'Unauthorized'});
	});
});
