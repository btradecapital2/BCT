import {afterEach,describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {inspectRequiredStorageBuckets} from '@/lib/storage-management';

const serviceRoleJwt=`header.${Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')}.signature`;
const bucketIds=[
	'avatars','admin-avatars','kyc-documents','user-documents',
	'company-documents','transaction-receipts','platform-assets','contracts',
];

afterEach(()=>{
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('Supabase Storage inventory',()=>{
	it('checks all eight existing buckets and counts objects when listing is allowed',async()=>{
		vi.stubEnv('SUPABASE_URL','https://inventory-success.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const checkedBuckets:string[]=[];
		const listedBuckets:string[]=[];
		const fetchMock=vi.fn(async(input:RequestInfo|URL,_init?:RequestInit)=>{
			const url=String(input);
			const bucket=decodeURIComponent(url.split('/').at(-1)||'');
			if(url.includes('/storage/v1/bucket/')){
				checkedBuckets.push(bucket);
				return new Response(JSON.stringify({
					id:bucket,public:['avatars','admin-avatars','platform-assets'].includes(bucket),
					file_size_limit:25*1024*1024,allowed_mime_types:['application/pdf','image/jpeg','image/png','image/webp'],
				}),{status:200});
			}
			if(url.includes('/storage/v1/object/list/')){
				listedBuckets.push(bucket);
				return new Response(JSON.stringify([{id:'object-id',name:'file.pdf'}]),{status:200});
			}
			return new Response('{}',{status:404});
		});
		vi.stubGlobal('fetch',fetchMock);

		const result=await inspectRequiredStorageBuckets();

		expect(result.connectionStatus).toBe('CONNECTED');
		expect(result.buckets.map(bucket=>bucket.id)).toEqual(bucketIds);
		expect(result.buckets.every(bucket=>bucket.status==='CONNECTED'&&bucket.fileCount===1)).toBe(true);
		expect(checkedBuckets.sort()).toEqual([...bucketIds].sort());
		expect(listedBuckets.sort()).toEqual([...bucketIds].sort());
	});

	it('reports missing buckets and public private-document buckets without changing configuration',async()=>{
		vi.stubEnv('SUPABASE_URL','https://inventory-errors.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const requestMethods:Array<string|undefined>=[];
		const fetchMock=vi.fn(async(input:RequestInfo|URL,_init?:RequestInit)=>{
			requestMethods.push(_init?.method);
			const url=String(input);
			const bucket=decodeURIComponent(url.split('/').at(-1)||'');
			if(url.endsWith('/storage/v1/bucket/contracts'))return new Response('{}',{status:404});
			if(url.endsWith('/storage/v1/bucket/kyc-documents')){
				return new Response(JSON.stringify({
					id:bucket,public:true,file_size_limit:25*1024*1024,
					allowed_mime_types:['application/pdf','image/jpeg','image/png'],
				}),{status:200});
			}
			if(url.includes('/storage/v1/bucket/')){
				return new Response(JSON.stringify({id:bucket,public:false,file_size_limit:25*1024*1024}),{status:200});
			}
			return new Response('[]',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);

		const result=await inspectRequiredStorageBuckets();

		expect(result.connectionStatus).toBe('ERROR');
		expect(result.buckets.find(bucket=>bucket.id==='contracts')).toMatchObject({status:'MISSING',public:null});
		expect(result.buckets.find(bucket=>bucket.id==='kyc-documents')).toMatchObject({
			status:'MISCONFIGURED',public:true,fileCount:0,
			allowedMimeTypes:['application/pdf','image/jpeg','image/png'],
			accessError:'"kyc-documents" must remain private. "kyc-documents" must allow image/webp.',
		});
		expect(requestMethods.every(method=>!method||method==='POST')).toBe(true);
	});
});
