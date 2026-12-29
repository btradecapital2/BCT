import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:mocks.userFindUnique}}}));

import {GET,POST} from '@/app/api/wallet/convert-bitcoin/route';

const request=()=>new Request('http://localhost/api/wallet/convert-bitcoin',{
	method:'POST',
	headers:{'content-type':'application/json','Idempotency-Key':'conversion-key-001'},
	body:JSON.stringify({direction:'BUY',amount:'100.00',confirmed:true,referencePrice:'100000',observedAt:new Date().toISOString()}),
});

describe('Bitcoin conversion prohibition',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.userFindUnique.mockResolvedValue({accountMode:'REAL',status:'ACTIVE',role:'USER'});
	});

	it('rejects REAL conversion previews',async()=>{
		const response=await GET(new Request('http://localhost/api/wallet/convert-bitcoin?direction=BUY&amount=100'));
		expect(response.status).toBe(403);
		expect((await response.json()).error).toContain('unavailable');
	});

	it('rejects direct REAL conversion submissions',async()=>{
		const response=await POST(request());
		expect(response.status).toBe(403);
		expect((await response.json()).error).toContain('unavailable');
	});

	it('also rejects conversion submissions for inactive or non-user accounts',async()=>{
		mocks.userFindUnique.mockResolvedValue({accountMode:'DEMO',status:'SUSPENDED',role:'USER'});
		const response=await POST(request());
		expect(response.status).toBe(403);
	});
});
