import {describe,expect,it} from 'vitest';
import {resolvePrefetchUrl} from '@/lib/smart-navigation';

describe('smart navigation prefetch',()=>{
	it('returns same-origin internal navigation URLs without hashes',()=>{
		expect(resolvePrefetchUrl('/wallet?tab=transactions#recent','https://btradecapital.test')).toBe('/wallet?tab=transactions');
	});

	it('ignores external, protocol, and page-anchor navigation',()=>{
		expect(resolvePrefetchUrl('https://example.com/dashboard','https://btradecapital.test')).toBeNull();
		expect(resolvePrefetchUrl('mailto:support@example.com','https://btradecapital.test')).toBeNull();
		expect(resolvePrefetchUrl('#platform','https://btradecapital.test')).toBeNull();
	});
});
