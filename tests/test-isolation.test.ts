import {afterEach,describe,expect,it} from 'vitest';
import {isExternalMarketDataDisabledForE2E} from '@/lib/test-isolation';

const originalEnv={...process.env};

afterEach(()=>{
	process.env={...originalEnv};
});

describe('external market-data test isolation',()=>{
	it('enables the test-only kill switch for deterministic test databases',()=>{
		Object.assign(process.env,{NODE_ENV:'production'});
		process.env.AUREVIA_E2E_DISABLE_EXTERNAL_MARKET_DATA='1';
		process.env.AUREVIA_E2E_DATABASE_URL='postgresql://e2e@127.0.0.1:5432/aurevia_e2e';

		expect(isExternalMarketDataDisabledForE2E()).toBe(true);
	});

	it('does not allow an unrelated production database to inherit the test kill switch',()=>{
		Object.assign(process.env,{NODE_ENV:'production'});
		process.env.AUREVIA_E2E_DISABLE_EXTERNAL_MARKET_DATA='1';
		process.env.AUREVIA_E2E_DATABASE_URL='postgresql://app@db.example.com/platform';

		expect(isExternalMarketDataDisabledForE2E()).toBe(false);
	});

	it('does not disable production market data without an explicit isolated test database',()=>{
		Object.assign(process.env,{NODE_ENV:'production'});
		process.env.AUREVIA_E2E_DISABLE_EXTERNAL_MARKET_DATA='1';
		delete process.env.AUREVIA_E2E_DATABASE_URL;

		expect(isExternalMarketDataDisabledForE2E()).toBe(false);
	});
});
