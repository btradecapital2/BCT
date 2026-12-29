import {AccountMode} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	positionFindUnique:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:mocks.userFindUnique},position:{findUnique:mocks.positionFindUnique}}}));
vi.mock('@/lib/orders',()=>({closeSimulatedPositionTx:vi.fn(),resolveDemoExecutionQuote:vi.fn()}));

import {POST} from '@/app/api/positions/route';

describe('position route account-mode separation',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1',accountMode:AccountMode.REAL});
		mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE'});
	});

	it('rejects direct REAL position-closing requests before loading a position',async()=>{
		const response=await POST(new Request('http://localhost/api/positions',{
			method:'POST',
			headers:{'content-type':'application/json'},
			body:JSON.stringify({positionId:'legacy-real-position'}),
		}));

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({error:'REAL accounts do not support trading positions.'});
		expect(mocks.positionFindUnique).not.toHaveBeenCalled();
	});
});
