import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createPrivateObjectKey,createPrivateSignedUrl,deletePrivateObject,getPrivateStorageBucketNames,hasMatchingFileExtension,isPrivateObjectKeyOwnedBy,PrivateStorageError,requiredStorageBucketIds,uploadPlatformAsset,uploadPrivateObject} from '../lib/private-storage';
import {createKycSupabaseClient} from '../lib/kyc-supabase-client';

vi.mock('server-only',()=>({}));

const owner='user_123';
const key='user_123/123e4567-e89b-42d3-a456-426614174000.pdf';
const serviceRoleJwt=`header.${Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')}.signature`;

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()});
beforeEach(()=>{
	vi.stubEnv('SUPABASE_URL','');
	vi.stubEnv('SUPABASE_SECRET_KEY','');
	vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','');
	vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','');
	vi.stubEnv('KYC_SUPABASE_SECRET_KEY','');
});

describe('private Storage ownership and upload validation',()=>{
	it('lists every application bucket that must remain private',()=>{
		expect(getPrivateStorageBucketNames()).toEqual(expect.arrayContaining([
			'avatars','admin-avatars','kyc-documents','user-documents','company-documents',
			'transaction-receipts','contracts','client-stories','stories',
		]));
		expect(requiredStorageBucketIds).toEqual([
			'avatars','admin-avatars','kyc-documents','user-documents',
			'company-documents','transaction-receipts','platform-assets','contracts',
		]);
	});

	it('generates user-namespaced opaque keys with a normalized extension',()=>{
		const generated=createPrivateObjectKey('kyc',owner,'image/jpeg');
		expect(generated).toMatch(/^user_123\/[0-9a-f-]{36}\.jpg$/);
		expect(isPrivateObjectKeyOwnedBy('kyc',owner,generated)).toBe(true);
		expect(isPrivateObjectKeyOwnedBy('kyc','other_user',generated)).toBe(false);
	});

	it('supports opaque video keys in the private stories bucket',()=>{
		const generated=createPrivateObjectKey('story',owner,'video/mp4');
		expect(generated).toMatch(/^user_123\/[0-9a-f-]{36}\.mp4$/);
		expect(isPrivateObjectKeyOwnedBy('story',owner,generated)).toBe(true);
		expect(isPrivateObjectKeyOwnedBy('clientStory',owner,generated)).toBe(false);
	});

	it('uploads stories media only through the private Storage bucket',async()=>{
		vi.stubEnv('SUPABASE_URL','https://story-storage.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/stories'))return new Response(JSON.stringify({id:'stories',public:false}),{status:200});
			return new Response('{}',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);
		const videoKey=createPrivateObjectKey('story',owner,'video/mp4');
		await uploadPrivateObject('story',owner,videoKey,Buffer.from('0000ftyp'),'video/mp4');
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(String(fetchMock.mock.calls[1][0])).toContain('/storage/v1/object/stories/user_123/');
	});

	it('records only sanitized provider details for a rejected upload',async()=>{
		vi.stubEnv('SUPABASE_URL','https://upload-error-storage.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			if(String(input).endsWith('/storage/v1/bucket/client-stories'))return new Response(JSON.stringify({id:'client-stories',public:false}),{status:200});
			return new Response(JSON.stringify({error:'Asset Already Exists',message:'do not log this provider response'}),{status:400});
		});
		vi.stubGlobal('fetch',fetchMock);
		const errorLog=vi.spyOn(console,'error').mockImplementation(()=>{});
		const imageKey=createPrivateObjectKey('clientStory',owner,'image/png');

		try{
			await expect(uploadPrivateObject('clientStory',owner,imageKey,Buffer.from('image'),'image/png'))
				.rejects.toMatchObject({status:502,message:expect.stringContaining('HTTP 400')});
			expect(errorLog).toHaveBeenCalledWith('[private-storage] Upload rejected.',{
				httpStatus:400,
				providerCode:'ASSET_ALREADY_EXISTS',
			});
			expect(JSON.stringify(errorLog.mock.calls)).not.toContain('do not log this provider response');
			expect(JSON.stringify(errorLog.mock.calls)).not.toContain(serviceRoleJwt);
		}finally{errorLog.mockRestore()}
	});

	it('returns actionable diagnostics for rejected Storage authentication and permissions',async()=>{
		vi.stubEnv('SUPABASE_URL','https://storage-diagnostics.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async()=>new Response('{}',{status:401}));
		vi.stubGlobal('fetch',fetchMock);
		const avatarKey=createPrivateObjectKey('avatar',owner,'image/webp');

		await expect(uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp'))
			.rejects.toMatchObject({status:503,message:expect.stringContaining('project credentials')});
		expect(fetchMock).toHaveBeenCalledOnce();

		fetchMock.mockResolvedValue(new Response('{}',{status:403}));
		await expect(uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp'))
			.rejects.toMatchObject({status:503,message:expect.stringContaining('service-role permissions')});
	});

	it('uses a new Supabase secret key for apikey and the legacy service-role JWT for Storage Authorization',async()=>{
		vi.stubEnv('SUPABASE_URL','https://secret-key-storage.example.test');
		vi.stubEnv('SUPABASE_SECRET_KEY','sb_secret_storage-key');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(_input:RequestInfo|URL,_init?:RequestInit)=>new Response(JSON.stringify({id:'avatars',public:false}),{status:200}));
		vi.stubGlobal('fetch',fetchMock);
		const avatarKey=createPrivateObjectKey('avatar',owner,'image/webp');

		await uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp');

		const headers=new Headers(fetchMock.mock.calls[0][1]?.headers);
		expect(headers.get('apikey')).toBe('sb_secret_storage-key');
		expect(headers.get('authorization')).toBe(`Bearer ${serviceRoleJwt}`);
	});

	it('uploads with a server-only secret key and public URL fallback without a legacy JWT',async()=>{
		vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://secret-key-storage-fallback.example.test/');
		vi.stubEnv('SUPABASE_SECRET_KEY','sb_secret_storage-key');
		const fetchMock=vi.fn(async(input:RequestInfo|URL,_init?:RequestInit)=>{
			if(String(input).endsWith('/storage/v1/bucket/avatars'))return new Response(JSON.stringify({id:'avatars',public:false}),{status:200});
			return new Response('{}',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);
		const avatarKey=createPrivateObjectKey('avatar',owner,'image/webp');

		await uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp');

		expect(fetchMock).toHaveBeenCalledTimes(2);
		for(const [,init] of fetchMock.mock.calls){
			const headers=new Headers(init?.headers);
			expect(headers.get('apikey')).toBe('sb_secret_storage-key');
			expect(headers.get('authorization')).toBeNull();
		}
	});

	it('refuses to create a missing avatar bucket during an upload request',async()=>{
		vi.stubEnv('SUPABASE_URL','https://avatar-storage.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/avatars')){
				return new Response(JSON.stringify({message:'Bucket not found'}),{status:404});
			}
			return new Response('{}',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);
		const avatarKey=createPrivateObjectKey('avatar',owner,'image/webp');

		await expect(uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp'))
			.rejects.toMatchObject({status:503,message:expect.stringContaining('Create it in the configured Supabase project')});

		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('recognizes Supabase NOSUCHBUCKET errors returned with HTTP 400',async()=>{
		vi.stubEnv('SUPABASE_URL','https://avatar-storage.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async()=>new Response(JSON.stringify({statusCode:'404',error:'Not Found',message:'Bucket not found',code:'NoSuchBucket'}),{status:400}));
		vi.stubGlobal('fetch',fetchMock);
		const avatarKey=createPrivateObjectKey('avatar',owner,'image/webp');

		await expect(uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp'))
			.rejects.toMatchObject({
				status:503,
				message:expect.stringContaining('Required private storage bucket "avatars" is missing'),
			});
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('keeps an existing public avatar bucket public and uploads to it',async()=>{
		vi.stubEnv('SUPABASE_URL','https://public-avatar-storage.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/storage/v1/bucket/avatars')
			?new Response(JSON.stringify({id:'avatars',public:true}),{status:200})
			:new Response('{}',{status:200}));
		vi.stubGlobal('fetch',fetchMock);
		const avatarKey=createPrivateObjectKey('avatar',owner,'image/webp');

		await expect(uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp')).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('rejects an upload when the bucket MIME allowlist excludes its file type',async()=>{
		vi.stubEnv('SUPABASE_URL','https://avatar-mime.storage.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async()=>new Response(JSON.stringify({
			id:'avatars',public:true,allowed_mime_types:['image/jpeg','image/png'],
		}),{status:200}));
		vi.stubGlobal('fetch',fetchMock);
		const avatarKey=createPrivateObjectKey('avatar',owner,'image/webp');

		await expect(uploadPrivateObject('avatar',owner,avatarKey,Buffer.from('webp'),'image/webp'))
			.rejects.toMatchObject({status:503,message:expect.stringContaining('does not allow image/webp')});
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it.each([
		{area:'adminAvatar' as const,bucket:'admin-avatars',mime:'image/webp'},
		{area:'receipt' as const,bucket:'transaction-receipts',mime:'application/pdf'},
		{area:'userDocument' as const,bucket:'user-documents',mime:'application/pdf'},
		{area:'companyDocument' as const,bucket:'company-documents',mime:'application/pdf'},
		{area:'contract' as const,bucket:'contracts',mime:'application/pdf'},
	])('uploads $area files to the $bucket bucket',async({area,bucket,mime})=>{
		const projectUrl=`https://${bucket}.storage.example.test`;
		vi.stubEnv('SUPABASE_URL',projectUrl);
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith(`/storage/v1/bucket/${bucket}`)
			?new Response(JSON.stringify({id:bucket,public:false}),{status:200})
			:new Response('{}',{status:200}));
		vi.stubGlobal('fetch',fetchMock);
		const key=createPrivateObjectKey(area,owner,mime);

		await uploadPrivateObject(area,owner,key,Buffer.from('file'),mime);

		expect(String(fetchMock.mock.calls[1][0])).toContain(`/storage/v1/object/${bucket}/${owner}/`);
	});

	it('uploads platform images to the existing platform-assets bucket',async()=>{
		const projectUrl='https://platform-assets.storage.example.test';
		vi.stubEnv('SUPABASE_URL',projectUrl);
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/storage/v1/bucket/platform-assets')
			?new Response(JSON.stringify({id:'platform-assets',public:true}),{status:200})
			:new Response('{}',{status:200}));
		vi.stubGlobal('fetch',fetchMock);

		await uploadPlatformAsset('logo.png',Buffer.from('image'),'image/png');

		expect(String(fetchMock.mock.calls[1][0])).toContain('/storage/v1/object/platform-assets/logo.png');
	});

	it('uploads new KYC evidence only to the main project kyc-documents bucket',async()=>{
		vi.stubEnv('SUPABASE_URL','https://aurevia-main.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL,_init?:RequestInit)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/kyc-documents'))return new Response(JSON.stringify({id:'kyc-documents',public:false}),{status:200});
			return new Response('{}',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);
		const kycKey=createPrivateObjectKey('kyc',owner,'application/pdf');

		await uploadPrivateObject('kyc',owner,kycKey,Buffer.from('%PDF-'),'application/pdf');

		expect(kycKey).toMatch(/^user_123\//);
		expect(String(fetchMock.mock.calls[0][0])).toBe('https://aurevia-main.example.test/storage/v1/bucket/kyc-documents');
		expect(String(fetchMock.mock.calls[1][0])).toContain(`https://aurevia-main.example.test/storage/v1/object/kyc-documents/${owner}/`);
		const requestHeaders=new Headers(fetchMock.mock.calls[0][1]?.headers);
		expect(requestHeaders.get('authorization')).toBe(`Bearer ${serviceRoleJwt}`);
		expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(serviceRoleJwt);
	});

	it('refuses to create a missing KYC bucket during submission',async()=>{
		vi.stubEnv('SUPABASE_URL','https://kyc-create.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/kyc-documents')){
				return new Response(JSON.stringify({message:'Bucket not found'}),{status:404});
			}
			return new Response('{}',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);
		const kycKey=createPrivateObjectKey('kyc',owner,'application/pdf');

		await expect(uploadPrivateObject('kyc',owner,kycKey,Buffer.from('%PDF-'),'application/pdf'))
			.rejects.toMatchObject({status:503,message:expect.stringContaining('Create it in the configured Supabase project')});

		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('does not alter an undersized KYC bucket and reports the required limit',async()=>{
		vi.stubEnv('SUPABASE_URL','https://kyc-upgrade.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/kyc-documents'))return new Response(JSON.stringify({id:'kyc-documents',public:false,file_size_limit:10*1024*1024}),{status:200});
			return new Response('{}',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);
		const kycKey=createPrivateObjectKey('kyc',owner,'application/pdf');

		await expect(uploadPrivateObject('kyc',owner,kycKey,Buffer.from('%PDF-'),'application/pdf'))
			.rejects.toMatchObject({status:503,message:expect.stringContaining('file-size limit below the required')});

		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('retries bounded temporary KYC Storage read failures without retrying writes',async()=>{
		vi.stubEnv('KYC_SUPABASE_URL','https://kyc-retry.example.test');
		vi.stubEnv('KYC_SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn()
			.mockResolvedValueOnce(new Response('{}',{status:503}))
			.mockResolvedValueOnce(new Response('{}',{status:503}))
			.mockResolvedValueOnce(new Response('{}',{status:200}));
		vi.stubGlobal('fetch',fetchMock);
		const client=createKycSupabaseClient();

		const read=await client.request('bucket/kyc-evidence',{method:'GET'});
		expect(read.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(3);

		fetchMock.mockReset().mockRejectedValue(new Error('temporary network failure'));
		await expect(client.request('object/kyc-evidence/key',{method:'POST'})).rejects.toThrow('temporary network failure');
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('retrieves new evidence with a short-lived URL from the main project',async()=>{
		vi.stubEnv('SUPABASE_URL','https://aurevia-read.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const generated=createPrivateObjectKey('kyc',owner,'application/pdf');
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/kyc-documents'))return new Response(JSON.stringify({id:'kyc-documents',public:false}),{status:200});
			return new Response(JSON.stringify({signedURL:`/object/sign/kyc-documents/${generated}?token=short-lived`}),{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);

		const signedUrl=await createPrivateSignedUrl('kyc',owner,generated,120);

		expect(String(fetchMock.mock.calls[1][0])).toContain(`https://aurevia-read.example.test/storage/v1/object/sign/kyc-documents/${owner}/`);
		expect(signedUrl).toContain(`https://aurevia-read.example.test/storage/v1/object/sign/kyc-documents/${owner}/`);
		expect(signedUrl).toContain('token=short-lived');
	});

	it('refuses to upload KYC evidence when the KYC bucket is public',async()=>{
		vi.stubEnv('SUPABASE_URL','https://kyc-public.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async()=>new Response(JSON.stringify({id:'kyc-documents',public:true}),{status:200}));
		vi.stubGlobal('fetch',fetchMock);
		const generated=createPrivateObjectKey('kyc',owner,'application/pdf');

		await expect(uploadPrivateObject('kyc',owner,generated,Buffer.from('%PDF-'),'application/pdf'))
			.rejects.toMatchObject({status:503});
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it('deletes new evidence from the main project',async()=>{
		vi.stubEnv('SUPABASE_URL','https://aurevia-delete.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const generated=createPrivateObjectKey('kyc',owner,'application/pdf');
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/kyc-documents'))return new Response(JSON.stringify({id:'kyc-documents',public:false}),{status:200});
			return new Response(null,{status:204});
		});
		vi.stubGlobal('fetch',fetchMock);

		await expect(deletePrivateObject('kyc',owner,generated)).resolves.toBe(true);

		expect(String(fetchMock.mock.calls[1][0])).toContain(`https://aurevia-delete.example.test/storage/v1/object/kyc-documents/${owner}/`);
	});

	it('accepts a key only for its recorded owner and expected Storage area',()=>{
		expect(isPrivateObjectKeyOwnedBy('kyc',owner,key)).toBe(true);
		expect(isPrivateObjectKeyOwnedBy('kyc','other_user',key)).toBe(false);
		expect(isPrivateObjectKeyOwnedBy('avatar',owner,key)).toBe(false);
		expect(isPrivateObjectKeyOwnedBy('kyc',owner,'user_123/../other/document.pdf')).toBe(false);
	});

	it('rejects cross-owner uploads and deletions before contacting Storage',async()=>{
		await expect(uploadPrivateObject('kyc','other_user',key,Buffer.from('%PDF-'),'application/pdf'))
			.rejects.toMatchObject({status:403});
		await expect(deletePrivateObject('kyc','other_user',key)).rejects.toMatchObject({status:403});
	});

	it('treats a missing private object as an idempotent deletion success',async()=>{
		vi.stubEnv('SUPABASE_URL','https://retention-storage.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			if(String(input).endsWith('/storage/v1/bucket/kyc-documents'))return new Response(JSON.stringify({id:'kyc-documents',public:false}),{status:200});
			return new Response(null,{status:404});
		});
		vi.stubGlobal('fetch',fetchMock);
		await expect(deletePrivateObject('kyc',owner,key)).resolves.toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('recognizes only MIME-matching filename extensions',()=>{
		expect(hasMatchingFileExtension('proof.jpeg','image/jpeg')).toBe(true);
		expect(hasMatchingFileExtension('proof.png','image/jpeg')).toBe(false);
		expect(hasMatchingFileExtension('proof.pdf.exe','application/pdf')).toBe(false);
	});

	it('refuses signed URLs longer than five minutes',async()=>{
		await expect(createPrivateSignedUrl('kyc',owner,key,301)).rejects.toMatchObject({status:400});
	});

	it('requires an elevated server key even when the public URL is available',async()=>{
		vi.stubEnv('SUPABASE_URL','');
		vi.stubEnv('SUPABASE_SECRET_KEY','');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','');
		vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://public.example.invalid');
		await expect(uploadPrivateObject('kyc',owner,key,Buffer.from('%PDF-'), 'application/pdf'))
			.rejects.toMatchObject({
				status:503,
				message:expect.stringContaining('valid server-only SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY'),
			} satisfies Partial<PrivateStorageError>);
	});

	it('routes historical KYC evidence keys to the configured legacy project',async()=>{
		vi.stubEnv('SUPABASE_URL','https://aurevia-main.example.test');
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		vi.stubEnv('KYC_SUPABASE_URL','https://legacy-kyc.example.test');
		vi.stubEnv('KYC_SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
			const url=String(input);
			if(url.endsWith('/storage/v1/bucket/kyc-evidence'))return new Response(JSON.stringify({id:'kyc-evidence',public:false}),{status:200});
			return new Response(null,{status:204});
		});
		vi.stubGlobal('fetch',fetchMock);
		const legacyKycKey='kyc-evidence/user_123/123e4567-e89b-42d3-a456-426614174000.pdf';

		await expect(deletePrivateObject('kyc',owner,legacyKycKey)).resolves.toBe(true);
		expect(String(fetchMock.mock.calls[1][0])).toContain('https://legacy-kyc.example.test/storage/v1/object/kyc-evidence/kyc-evidence/user_123/');
	});

	it('uses the main project service-role JWT for the KYC bucket',async()=>{
		const projectUrl='https://same-project.example.test';
		vi.stubEnv('SUPABASE_URL',projectUrl);
		vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY',serviceRoleJwt);
		const fetchMock=vi.fn(async(input:RequestInfo|URL,_init?:RequestInit)=>{
			if(String(input).endsWith('/storage/v1/bucket/kyc-documents')){
				return new Response(JSON.stringify({id:'kyc-documents',public:false,file_size_limit:15*1024*1024}),{status:200});
			}
			return new Response('{}',{status:200});
		});
		vi.stubGlobal('fetch',fetchMock);
		const kycKey=createPrivateObjectKey('kyc',owner,'application/pdf');

		await expect(uploadPrivateObject('kyc',owner,kycKey,Buffer.from('%PDF-'),'application/pdf')).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const headers=new Headers(fetchMock.mock.calls[0][1]?.headers);
		expect(headers.get('apikey')).toBe(serviceRoleJwt);
		expect(headers.get('authorization')).toBe(`Bearer ${serviceRoleJwt}`);
	});
});
