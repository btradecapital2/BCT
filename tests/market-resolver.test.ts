import {describe,expect,it} from 'vitest';
import {MARKET_ASSETS} from '@/lib/live-market';
import {eligibleMarketProviders,resolveMarketSymbol} from '@/lib/market-resolver';

describe('universal market resolver',()=>{
	it('preserves the complete configured provider universe',()=>{
		expect(MARKET_ASSETS).toHaveLength(52);
		expect(new Set(MARKET_ASSETS.map(asset=>asset.id)).size).toBe(MARKET_ASSETS.length);
		expect(new Set(MARKET_ASSETS.map(asset=>asset.type))).toEqual(new Set(['INDEX','FOREX','CRYPTO','STOCK','METAL','COMMODITY']));
	});

	it.each(MARKET_ASSETS)('resolves provider eligibility and a canonical symbol for $id',asset=>{
		expect(eligibleMarketProviders(asset).length).toBeGreaterThan(0);
		expect(resolveMarketSymbol(asset,eligibleMarketProviders(asset)[0])).toBeTruthy();
	});

	it('maps all crypto pairs without sharing a BTC symbol',()=>{
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='BTC')!, 'twelveData')).toBe('BTC/USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='ETH')!, 'twelveData')).toBe('ETH/USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='BNB')!, 'binance')).toBe('BNBUSDT');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='SOL')!, 'binance')).toBe('SOLUSDT');
	});

	it('maps forex and index identifiers explicitly',()=>{
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='EURUSD')!, 'twelveData')).toBe('EUR/USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='SPX')!, 'yahoo')).toBe('^GSPC');
	});

	it('maps newly supported Yahoo Finance crypto symbols',()=>{
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='ADA')!, 'yahoo')).toBe('ADA-USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='AVAX')!, 'yahoo')).toBe('AVAX-USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='LINK')!, 'yahoo')).toBe('LINK-USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='LTC')!, 'yahoo')).toBe('LTC-USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='DOT')!, 'yahoo')).toBe('DOT-USD');
		expect(resolveMarketSymbol(MARKET_ASSETS.find(asset=>asset.id==='SHIB')!, 'yahoo')).toBe('SHIB-USD');
	});
});
