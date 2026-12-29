export function isExternalMarketDataDisabledForE2E(){
	if(process.env.AUREVIA_E2E_DISABLE_EXTERNAL_MARKET_DATA!== '1')return false;
	if(process.env.NODE_ENV==='test')return true;
	const databaseUrl=process.env.AUREVIA_E2E_DATABASE_URL;
	if(!databaseUrl)return false;
	try{
		const parsed=new URL(databaseUrl);
		const databaseName=decodeURIComponent(parsed.pathname.replace(/^\/+/,''));
		return ['postgresql:','postgres:'].includes(parsed.protocol)
			&&['localhost','127.0.0.1','::1'].includes(parsed.hostname)
			&&/_e2e$/i.test(databaseName);
	}catch{
		return false;
	}
}
