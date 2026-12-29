import type {Instrument} from '@prisma/client';
import {db} from './db';
import {MARKET_ASSETS} from './live-market';

export type MarketDataMode='LIVE'|'UNAVAILABLE';
export type MarketUpdate={symbol:string;price:number;change:number;source:string;dataMode:MarketDataMode;lastUpdatedAt:string};
export interface MarketDataProvider{
	source:string;
	dataMode:MarketDataMode;
	getInstruments():Promise<Instrument[]>;
	tick():Promise<MarketUpdate[]>;
}

const instrumentCatalog:MarketDataProvider={
	source:'External market data unavailable',
	dataMode:'UNAVAILABLE',
	getInstruments(){return db.instrument.findMany({where:{enabled:true},orderBy:{symbol:'asc'}});},
	async tick(){return [];},
};

let activeProvider:MarketDataProvider=instrumentCatalog;
let staticInstrumentSyncExpiresAt=0;

function normalizeInstrumentSymbol(symbol:string){
	return symbol.toUpperCase().replace(/=X$/,'').replace(/[^A-Z0-9]/g,'');
}

async function ensureStaticInstruments(){
	if(staticInstrumentSyncExpiresAt>Date.now())return;
	await Promise.all(MARKET_ASSETS.map(asset=>db.instrument.upsert({
		where:{symbol:asset.ticker},
		update:{name:asset.name,baseAsset:asset.id,quoteAsset:asset.currency,enabled:true},
		create:{
			symbol:asset.ticker,
			name:asset.name,
			baseAsset:asset.id,
			quoteAsset:asset.currency,
			price:0,
			enabled:true,
		},
	})));
	staticInstrumentSyncExpiresAt=Date.now()+5*60_000;
}

export function setMarketDataProvider(provider:MarketDataProvider){activeProvider=provider;}
export function getMarketDataProvider(){return activeProvider;}

export async function getMarket(){
	const provider=getMarketDataProvider();
	const instruments=await provider.getInstruments();
	if(provider===instrumentCatalog){
		await ensureStaticInstruments();
		const [databaseInstruments]=await Promise.all([provider.getInstruments()]);
		const staticAssets=new Map(MARKET_ASSETS.map(asset=>[normalizeInstrumentSymbol(asset.ticker),asset]));
		const byNormalizedSymbol=new Map(databaseInstruments.map(instrument=>[normalizeInstrumentSymbol(instrument.symbol),instrument]));
		return MARKET_ASSETS.flatMap(asset=>{
			const instrument=databaseInstruments.find(item=>item.symbol===asset.ticker)
				??byNormalizedSymbol.get(normalizeInstrumentSymbol(asset.ticker));
			if(!instrument)return [];
			const staticAsset=staticAssets.get(normalizeInstrumentSymbol(asset.ticker));
			return {
				...instrument,
				source:provider.source,
				dataMode:provider.dataMode,
				marketStatus:provider.dataMode==='UNAVAILABLE'?'UNAVAILABLE':'PROVIDER REPORTED',
				lastUpdatedAt:instrument.updatedAt,
				category:staticAsset?.type,
			};
		});
	}
	return instruments.map(instrument=>({
		...instrument,
		source:provider.source,
		dataMode:provider.dataMode,
		marketStatus:provider.dataMode==='UNAVAILABLE'?'UNAVAILABLE':'PROVIDER REPORTED',
		lastUpdatedAt:instrument.updatedAt,
	}));
}

export async function tickMarkets(){return getMarketDataProvider().tick();}
