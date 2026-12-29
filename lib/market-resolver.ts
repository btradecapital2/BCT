import type {LiveMarketAsset} from '@/lib/live-market';

export type MarketProviderId='twelveData'|'alpaca'|'tiingo'|'massive'|'finnhub'|'alphaVantage'|'fmp'|'binance'|'coingecko'|'yahoo';

const providerSymbols:Partial<Record<MarketProviderId,Record<string,string>>>={
	twelveData:{
		BTC:'BTC/USD',ETH:'ETH/USD',SOL:'SOL/USD',XRP:'XRP/USD',BNB:'BNB/USD',DOGE:'DOGE/USD',
		ADA:'ADA/USD',AVAX:'AVAX/USD',LINK:'LINK/USD',LTC:'LTC/USD',DOT:'DOT/USD',SHIB:'SHIB/USD',
	},
	binance:{BTC:'BTCUSDT',ETH:'ETHUSDT',SOL:'SOLUSDT',XRP:'XRPUSDT',BNB:'BNBUSDT',DOGE:'DOGEUSDT',ADA:'ADAUSDT',AVAX:'AVAXUSDT',LINK:'LINKUSDT',LTC:'LTCUSDT',DOT:'DOTUSDT',SHIB:'SHIBUSDT'},
	massive:{BTC:'X:BTC-USD',ETH:'X:ETH-USD',SOL:'X:SOL-USD',XRP:'X:XRP-USD',BNB:'X:BNB-USD',DOGE:'X:DOGE-USD',ADA:'X:ADA-USD',AVAX:'X:AVAX-USD',LINK:'X:LINK-USD',LTC:'X:LTC-USD',DOT:'X:DOT-USD',SHIB:'X:SHIB-USD'},
	yahoo:{
		DJI:'^DJI',SPX:'^GSPC',NASDAQ:'^IXIC',SP100:'^OEX',NDX:'^NDX',DAX:'^GDAXI',IBEX:'^IBEX',NIKKEI:'^N225',
		ADA:'ADA-USD',AVAX:'AVAX-USD',LINK:'LINK-USD',LTC:'LTC-USD',DOT:'DOT-USD',SHIB:'SHIB-USD',
		XAU:'GC=F',XAG:'SI=F',WTI:'CL=F',BRENT:'BZ=F',COPPER:'HG=F',
	},
};

export function resolveMarketSymbol(asset:LiveMarketAsset,provider:MarketProviderId){
	const mapped=providerSymbols[provider]?.[asset.id];
	if(mapped)return mapped;
	if(asset.type==='FOREX'){
		const pair=asset.ticker.replace(/=.*/,'');
		if(provider==='twelveData'||provider==='alphaVantage')return `${pair.slice(0,3)}/${pair.slice(3,6)}`;
		if(provider==='fmp')return asset.ticker.replace(/=X$/,'');
	}
	return asset.ticker;
}

export function eligibleMarketProviders(asset:LiveMarketAsset):MarketProviderId[]{
	if(asset.type==='CRYPTO')return asset.currency==='USDT'
		?['binance','twelveData','coingecko','massive','alpaca','yahoo']
		:['twelveData','coingecko','massive','alpaca','yahoo'];
	if(asset.type==='FOREX')return ['twelveData','alphaVantage','massive','fmp','yahoo'];
	if(asset.type==='INDEX')return ['fmp','massive','twelveData','yahoo'];
	return ['alpaca','twelveData','massive','finnhub','tiingo','alphaVantage','fmp','yahoo'];
}
