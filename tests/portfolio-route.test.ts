import {AccountMode} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {Prisma} from '@prisma/client';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	userFindUnique:vi.fn(),
	accountFindUnique:vi.fn(),
	positionFindMany:vi.fn(),
	positionAggregate:vi.fn(),
	positionGroupBy:vi.fn(),
	investmentFindMany:vi.fn(),
	fundingAggregate:vi.fn(),
	fundingFindMany:vi.fn(),
	opportunityFindMany:vi.fn(),
	orderFindMany:vi.fn(),
	snapshotUpsert:vi.fn(),
	snapshotFindMany:vi.fn(),
	marketQuote:vi.fn(),
	balance:vi.fn(),
	reservedWithdrawalAmount:vi.fn(),
	paperOrderCollateral:vi.fn(),
	walletBackedPaperInstrumentIds:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser}));
vi.mock('@/lib/db',()=>({db:{
	user:{findUnique:mocks.userFindUnique},
	ledgerAccount:{findUnique:mocks.accountFindUnique},
	position:{findMany:mocks.positionFindMany,aggregate:mocks.positionAggregate,groupBy:mocks.positionGroupBy},
	investmentRequest:{findMany:mocks.investmentFindMany},
	fundingRequest:{aggregate:mocks.fundingAggregate,findMany:mocks.fundingFindMany},
	investmentOpportunity:{findMany:mocks.opportunityFindMany},
	order:{findMany:mocks.orderFindMany},
	portfolioSnapshot:{upsert:mocks.snapshotUpsert,findMany:mocks.snapshotFindMany},
}}));
vi.mock('@/lib/ledger',()=>({balance:mocks.balance,reservedWithdrawalAmount:mocks.reservedWithdrawalAmount}));
vi.mock('@/lib/bitcoin-funding',()=>({LEGACY_EXTERNAL_PROVIDER:'alpaca-paper',BTC_FUNDING_METHOD:'btc',paperOrderCollateral:mocks.paperOrderCollateral}));
vi.mock('@/lib/market-data-service',()=>({
	getMarketQuoteWithFallback:mocks.marketQuote,
	getAdditionalMarketProviderKeys:vi.fn(()=>({})),
}));
vi.mock('@/lib/free-market-quotes',()=>({
	getFreeMarketQuote:vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/paper-ledger-reconciliation',()=>({getWalletBackedPaperInstrumentIds:mocks.walletBackedPaperInstrumentIds}));

import {GET} from '@/app/api/portfolio/route';
const portfolioRequest=(accountMode?:AccountMode)=>new Request(`https://aurevia.test/api/portfolio${accountMode?`?accountMode=${accountMode}`:''}`);

const paperPosition=(updatedAt:Date)=>({
	id:'paper-position-1',
	instrumentId:'instrument-1',
	side:'BUY',
	quantity:new Prisma.Decimal(2),
	entryPrice:new Prisma.Decimal(100),
	realizedPnl:new Prisma.Decimal(0),
	openedAt:new Date('2026-10-28T08:00:00.000Z'),
	providerName:'alpaca-paper',
	instrument:{
		id:'instrument-1',
		symbol:'AAPL',
		name:'Apple',
		category:'STOCK',
		baseAsset:'AAPL',
		quoteAsset:'USD',
		price:new Prisma.Decimal(110),
		updatedAt,
	},
});

describe('portfolio route provider valuation',()=>{
	beforeEach(()=>{
		vi.clearAllMocks();
		mocks.requireUser.mockResolvedValue({id:'user-1'});
		mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.REAL,status:'ACTIVE'});
		mocks.accountFindUnique.mockResolvedValue({id:'real-usd',startingBalance:new Prisma.Decimal(0)});
		mocks.positionFindMany.mockResolvedValue([]);
		mocks.positionAggregate.mockResolvedValue({_sum:{realizedPnl:null}});
		mocks.positionGroupBy.mockResolvedValue([]);
		mocks.investmentFindMany.mockResolvedValue([]);
		mocks.fundingAggregate.mockResolvedValue({_sum:{amount:null,creditedAmount:null}});
		mocks.fundingFindMany.mockResolvedValue([]);
		mocks.opportunityFindMany.mockResolvedValue([]);
		mocks.orderFindMany.mockResolvedValue([]);
		mocks.snapshotUpsert.mockResolvedValue({});
		mocks.snapshotFindMany.mockResolvedValue([]);
		mocks.balance.mockResolvedValue(new Prisma.Decimal(250));
		mocks.reservedWithdrawalAmount.mockResolvedValue(new Prisma.Decimal(0));
		mocks.paperOrderCollateral.mockReturnValue({committed:new Prisma.Decimal(0)});
		mocks.walletBackedPaperInstrumentIds.mockResolvedValue(new Set(['instrument-1']));
		mocks.marketQuote.mockResolvedValue({price:110,updatedAt:new Date().toISOString(),source:'Twelve Data',isStale:false});
	});

	it('rejects a portfolio request for a mode other than the authenticated account mode',async()=>{
		const response=await GET(portfolioRequest(AccountMode.DEMO));

		expect(response.status).toBe(409);
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
	});

	it('does not expose legacy REAL trading positions even when wallet-backed',async()=>{
		mocks.positionFindMany.mockResolvedValue([paperPosition(new Date(Date.now()-120_000))]);

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result.positions).toEqual([]);
		expect(result.paperPositions).toEqual([]);
		expect(result.paperPositionValue).toBeNull();
		expect(result.cashBalance).toBe('250');
		expect(result.availableCashBalance).toBe('250');
		expect(result.totalValue).toBe('250');
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
		expect(mocks.marketQuote).not.toHaveBeenCalled();
	});

	it('keeps unreconciled REAL position history out of portfolio output',async()=>{
		mocks.positionFindMany.mockResolvedValue([paperPosition(new Date())]);
		mocks.walletBackedPaperInstrumentIds.mockResolvedValue(new Set());

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(result.cashBalance).toBe('250');
		expect(result.totalValue).toBe('250');
		expect(result.unreconciledPaperPositionCount).toBe(0);
		expect(result.paperPositions).toEqual([]);
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
		expect(mocks.snapshotUpsert).toHaveBeenCalledOnce();
	});

	it('does not request or expose stale provider marks for REAL trading history',async()=>{
		const quotedAt=new Date(Date.now()-120_000);
		mocks.positionFindMany.mockResolvedValue([paperPosition(quotedAt)]);
		mocks.marketQuote.mockResolvedValue({price:110,updatedAt:quotedAt.toISOString(),source:'Twelve Data',isStale:true});

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result.paperPositions).toEqual([]);
		expect(result.paperPositionValue).toBeNull();
		expect(result.paperUnrealizedPnl).toBeNull();
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
		expect(mocks.marketQuote).not.toHaveBeenCalled();
	});

	it('does not query REAL positions when no quote timestamp is available',async()=>{
		mocks.positionFindMany.mockResolvedValue([paperPosition(new Date())]);
		mocks.marketQuote.mockRejectedValue(new Error('provider unavailable'));

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result.paperPositions).toEqual([]);
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
		expect(mocks.marketQuote).not.toHaveBeenCalled();
	});

	it('does not expose REAL positions when providers are unavailable',async()=>{
		mocks.positionFindMany.mockResolvedValue([{...paperPosition(new Date()),providerName:null}]);
		mocks.marketQuote.mockRejectedValue(new Error('provider unavailable'));

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result.positions).toEqual([]);
		expect(result.totalValue).toBe('250');
		expect(result.unrealizedPnl).toBe('0');
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
		expect(mocks.marketQuote).not.toHaveBeenCalled();
	});

	it('does not expose REAL positions when only an internal simulated mark is available',async()=>{
		mocks.positionFindMany.mockResolvedValue([{...paperPosition(new Date()),providerName:null}]);
		mocks.marketQuote.mockResolvedValue({
			price:110,updatedAt:new Date().toISOString(),source:'Aurevia Internal',isStale:false,
		});

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result.positions).toEqual([]);
		expect(result.totalValue).toBe('250');
		expect(result.externalValuationAvailable).toBe(false);
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
	});

	it('uses a fresh internal mark to value DEMO positions when providers are unavailable',async()=>{
		mocks.userFindUnique.mockResolvedValue({accountMode:AccountMode.DEMO,status:'ACTIVE'});
		mocks.accountFindUnique.mockResolvedValue({id:'demo-usd',startingBalance:new Prisma.Decimal(5000)});
		mocks.positionFindMany.mockResolvedValue([{...paperPosition(new Date()),providerName:null}]);
		mocks.marketQuote.mockRejectedValue(new Error('provider unavailable'));

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result.positions[0]).toMatchObject({
			currentPrice:'110',marketValue:'220',unrealizedPnl:'20',valuationStatus:'CURRENT',valuationSource:'BtradeCapital Internal',
		});
		expect(result.totalValue).toBe('470');
		expect(result.marketDataMode).toBe('INTERNAL_SIMULATED');
		expect(result.externalValuationAvailable).toBe(false);
	});

	it('does not expose REAL positions even when a fresh provider quote exists',async()=>{
		mocks.positionFindMany.mockResolvedValue([{...paperPosition(new Date()),providerName:null}]);

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(result.positions).toEqual([]);
		expect(result.totalValue).toBe('250');
		expect(result.unrealizedPnl).toBe('0');
		expect(mocks.positionFindMany).not.toHaveBeenCalled();
		expect(mocks.marketQuote).not.toHaveBeenCalled();
		expect(mocks.snapshotUpsert).toHaveBeenCalledOnce();
	});

	it('does not reserve Real cash for legacy Paper orders',async()=>{
		mocks.paperOrderCollateral.mockReturnValue({committed:new Prisma.Decimal(102)});

		const response=await GET(portfolioRequest());
		const result=await response.json();

		expect(response.status).toBe(200);
		expect(mocks.paperOrderCollateral).not.toHaveBeenCalled();
		expect(result.paperAvailableBalance).toBe('250');
		expect(result.availableCashBalance).toBe('250');
	});
});
