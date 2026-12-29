import 'server-only';
import {randomUUID} from 'node:crypto';
import {getServerConfiguration} from './config/env';
import {supabaseApiKeyHeaders} from './supabase-api-key-headers';

export type PrivateStorageArea='kyc'|'avatar'|'adminAvatar'|'receipt'|'support'|'clientStory'|'story'|'tax'|'userDocument'|'companyDocument'|'contract';

type StorageConfiguration={baseUrl:string;serviceKey?:string;authorizationKey?:string;request?:(path:string,init?:RequestInit)=>Promise<Response>};
type AreaConfiguration={bucket:string;legacyBuckets?:readonly string[];maxBytes:number;maxBytesByMime?:Readonly<Record<string,number>>;mimeTypes:readonly string[];legacyPrefix:string;allowPublic?:boolean};

const areas:Record<PrivateStorageArea,AreaConfiguration>={
	kyc:{bucket:'kyc-documents',maxBytes:15*1024*1024,mimeTypes:['application/pdf','image/jpeg','image/png','image/webp','application/octet-stream'],legacyPrefix:'kyc'},
	avatar:{bucket:'avatars',legacyBuckets:['profile-avatars'],maxBytes:5*1024*1024,mimeTypes:['image/jpeg','image/png','image/webp'],legacyPrefix:'avatars',allowPublic:true},
	adminAvatar:{bucket:'admin-avatars',legacyBuckets:['profile-avatars'],maxBytes:5*1024*1024,mimeTypes:['image/jpeg','image/png','image/webp'],legacyPrefix:'avatars',allowPublic:true},
	receipt:{bucket:'transaction-receipts',legacyBuckets:['wallet-receipts'],maxBytes:10*1024*1024,mimeTypes:['application/pdf','image/jpeg','image/png','image/webp','application/octet-stream'],legacyPrefix:'receipts'},
	support:{bucket:'user-documents',legacyBuckets:['support-attachments'],maxBytes:10*1024*1024,mimeTypes:['application/pdf','image/jpeg','image/png','image/webp','application/octet-stream'],legacyPrefix:'support'},
	clientStory:{bucket:'client-stories',maxBytes:5*1024*1024,mimeTypes:['image/jpeg','image/png','image/webp'],legacyPrefix:'client-stories'},
	story:{bucket:'stories',maxBytes:50*1024*1024,maxBytesByMime:{'image/jpeg':5*1024*1024,'image/png':5*1024*1024,'image/webp':5*1024*1024},mimeTypes:['image/jpeg','image/png','image/webp','video/mp4','video/webm'],legacyPrefix:'stories'},
	tax:{bucket:'user-documents',legacyBuckets:['tax-documents'],maxBytes:12*1024*1024,mimeTypes:['application/pdf','image/jpeg','image/png','image/webp','application/octet-stream'],legacyPrefix:'tax'},
	userDocument:{bucket:'user-documents',maxBytes:15*1024*1024,mimeTypes:['application/pdf','image/jpeg','image/png','image/webp'],legacyPrefix:'user-documents'},
	companyDocument:{bucket:'company-documents',maxBytes:15*1024*1024,mimeTypes:['application/pdf','image/jpeg','image/png','image/webp'],legacyPrefix:'company-documents'},
	contract:{bucket:'contracts',maxBytes:20*1024*1024,mimeTypes:['application/pdf','image/jpeg','image/png','image/webp'],legacyPrefix:'contracts'},
};

export function getPrivateStorageBucketNames(){
	return [...new Set([...Object.values(areas).map(area=>area.bucket),'client-stories','stories'])];
}

export const requiredStorageBucketIds=[
	'avatars','admin-avatars','kyc-documents','user-documents',
	'company-documents','transaction-receipts','platform-assets','contracts',
] as const;

export type RequiredStorageBucketId=typeof requiredStorageBucketIds[number];

export function isRequiredStorageBucketId(value:string):value is RequiredStorageBucketId{
	return (requiredStorageBucketIds as readonly string[]).includes(value);
}

type RecentStorageError={bucket:string;operation:'upload'|'access'|'delete';message:string;occurredAt:string};
const recentStorageErrors:RecentStorageError[]=[];

function rememberStorageError(bucket:string,operation:RecentStorageError['operation'],message:string){
	recentStorageErrors.unshift({bucket,operation,message,occurredAt:new Date().toISOString()});
	recentStorageErrors.length=Math.min(recentStorageErrors.length,50);
}

export function getRecentStorageErrors(){
	return recentStorageErrors.map(error=>({...error}));
}

export async function privateStorageProviderErrorCode(response:Response){
	try{
		const body=await response.clone().json() as unknown;
		if(!body||typeof body!=='object'||Array.isArray(body))return undefined;
		const result=body as Record<string,unknown>;
		const code=result.code??result.errorCode??result.error_code??result.error;
		if(typeof code!=='string')return undefined;
		const normalized=code.toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^_|_$/g,'').slice(0,64);
		return /^[A-Z][A-Z0-9_]{1,63}$/.test(normalized)?normalized:undefined;
	}catch(error){
		if(error instanceof SyntaxError||error instanceof TypeError)return undefined;
		throw error;
	}
}

const extensionByMime:Record<string,string>={
	'application/pdf':'pdf',
	'image/jpeg':'jpg',
	'image/png':'png',
	'image/webp':'webp',
	'video/mp4':'mp4',
	'video/webm':'webm',
	'application/octet-stream':'enc',
};
const maxSignedUrlSeconds=300;
const kycEvidencePrefix='kyc-evidence';

export class PrivateStorageError extends Error {
	constructor(message:string,readonly status=502){super(message);this.name='PrivateStorageError';}
}

type VerifiedStorageBucket={public:boolean;allowedMimeTypes:string[]|null};
const privateBucketCache=new Map<string,{expiresAt:number;promise:Promise<VerifiedStorageBucket>}>();

function configuration():StorageConfiguration{
	const config=getServerConfiguration().supabase;
	if(!config.url)throw new PrivateStorageError('Private file storage needs SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL in the server environment.',503);
	if(!config.serviceRoleKey)throw new PrivateStorageError('Private file storage needs a valid server-only SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY.',503);
	let parsed:URL;
	try{
		parsed=new URL(config.url);
	}catch{throw new PrivateStorageError('Private file storage URL must be an HTTPS Supabase project root URL without credentials, a path, query, or fragment.',503)}
	const isLocalHttp=parsed.protocol==='http:'&&['localhost','127.0.0.1','::1'].includes(parsed.hostname);
	if((parsed.protocol!=='https:'&&!isLocalHttp)||parsed.username||parsed.password||parsed.pathname!=='/'||parsed.search||parsed.hash)throw new PrivateStorageError('Private file storage URL must be an HTTPS Supabase project root URL without credentials, a path, query, or fragment.',503);
	return {baseUrl:config.url,serviceKey:config.serviceRoleKey,authorizationKey:config.storageAuthorizationKey};
}

function storageFetch(config:StorageConfiguration,path:string,init:RequestInit={},contentType?:string){
	const headers=config.serviceKey?supabaseApiKeyHeaders(config.serviceKey,init.headers):new Headers(init.headers);
	if(config.authorizationKey)headers.set('Authorization',`Bearer ${config.authorizationKey}`);
	if(contentType)headers.set('Content-Type',contentType);
	if(config.request)return config.request(path,{...init,headers});
	if(!config.serviceKey)throw new PrivateStorageError('Private file storage is not configured.',503);
	return fetch(`${config.baseUrl}/storage/v1/${path}`,{...init,headers});
}

function validateOwnerId(ownerId:string){
	if(!/^[A-Za-z0-9_-]{1,128}$/.test(ownerId))throw new PrivateStorageError('Invalid file owner.',400);
}

export function isPrivateObjectKeyOwnedBy(area:PrivateStorageArea,ownerId:string,key:string){
	if(!Object.hasOwn(areas,area)||!/^[A-Za-z0-9_-]{1,128}$/.test(ownerId)||typeof key!=='string')return false;
	const allowedExtensions=areas[area].mimeTypes.flatMap(mime=>mime==='image/jpeg'?['jpg','jpeg']:[extensionByMime[mime]].filter((value):value is string=>Boolean(value)));
	if(!allowedExtensions.includes(key.split('.').at(-1)?.toLowerCase()||''))return false;
	const file=`[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(?:${allowedExtensions.join('|')})`;
	if(area==='kyc'&&new RegExp(`^${kycEvidencePrefix}/${ownerId}/${file}$`,'i').test(key))return true;
	const canonical=new RegExp(`^${ownerId}/${file}$`,'i');
	if(canonical.test(key))return true;
	const legacyPrefix=areas[area].legacyPrefix;
	const legacy=area==='receipt'
		?new RegExp(`^${legacyPrefix}/${ownerId}/[A-Za-z0-9_-]{1,128}/${file}$`,'i')
		:new RegExp(`^${legacyPrefix}/${ownerId}/${file}$`,'i');
	return legacy.test(key);
}

function assertOwnedKey(area:PrivateStorageArea,ownerId:string,key:string){
	validateOwnerId(ownerId);
	if(!isPrivateObjectKeyOwnedBy(area,ownerId,key))throw new PrivateStorageError('File ownership could not be verified.',403);
}

export function createPrivateObjectKey(area:PrivateStorageArea,ownerId:string,contentType:string){
	validateOwnerId(ownerId);
	const areaConfig=areas[area];
	if(!areaConfig||!areaConfig.mimeTypes.includes(contentType)||!extensionByMime[contentType])throw new PrivateStorageError('Unsupported file type.',415);
	return `${ownerId}/${randomUUID()}.${extensionByMime[contentType]}`;
}

export function hasMatchingFileExtension(filename:string,contentType:string){
	const expected=extensionByMime[contentType];
	const actual=/\.([A-Za-z0-9]+)$/.exec(filename.trim())?.[1]?.toLowerCase();
	return !!expected&&(actual===expected||(contentType==='image/jpeg'&&actual==='jpeg'));
}

async function storageTarget(area:PrivateStorageArea,key:string,bucketOverride?:string){
	if(area==='kyc'&&key.startsWith(`${kycEvidencePrefix}/`)){
		try{
			const {createKycSupabaseClient}=await import('./kyc-supabase-client');
			const client=createKycSupabaseClient();
			return {config:{baseUrl:client.url,request:client.request},bucket:client.bucket,allowPublic:false};
		}catch(error){
			if(error instanceof Error&&error.message==='KYC_STORAGE_CONFIGURATION_MISSING'){
				throw new PrivateStorageError('KYC evidence storage is not configured. Set KYC_SUPABASE_URL and KYC_SUPABASE_SERVICE_ROLE_KEY (or KYC_SUPABASE_SECRET_KEY).',503);
			}
			if(error instanceof Error&&error.message==='KYC_STORAGE_KEY_CONFIGURATION_INVALID'){
				throw new PrivateStorageError('KYC private storage requires KYC_SUPABASE_SECRET_KEY to be an sb_secret key or KYC_SUPABASE_SERVICE_ROLE_KEY to be a legacy service_role JWT.',503);
			}
			if(error instanceof Error&&error.message==='KYC_STORAGE_AUTHORIZATION_JWT_REQUIRED'){
				throw new PrivateStorageError('KYC Storage requires a legacy service-role JWT in KYC_SUPABASE_SERVICE_ROLE_KEY, or SUPABASE_SERVICE_ROLE_KEY when using the main project. An sb_secret API key alone is not sufficient for its Authorization header.',503);
			}
			throw new PrivateStorageError('KYC evidence storage URL is invalid.',503);
		}
	}
	const areaConfig=areas[area];
	if(!areaConfig)throw new PrivateStorageError('Private storage area is not supported.',400);
	return {config:configuration(),bucket:bucketOverride||areaConfig.bucket,allowPublic:areaConfig.allowPublic===true};
}

async function verifyPrivateBucket(config:StorageConfiguration,bucket:string,allowPublic=false,contentType?:string){
	const cacheKey=`${config.baseUrl}:${bucket}`;
	const cached=privateBucketCache.get(cacheKey);
	if(cached&&cached.expiresAt>Date.now()){
		const verified=await cached.promise;
		if(verified.public&&!allowPublic)throw new PrivateStorageError('Configured file storage bucket must remain private.',503);
		if(contentType&&verified.allowedMimeTypes&&!verified.allowedMimeTypes.includes(contentType)){
			throw new PrivateStorageError(`Storage bucket "${bucket}" does not allow ${contentType}. Ask an administrator to update its allowed MIME types.`,503);
		}
		return verified.public;
	}
	const promise=(async()=>{
		const matchingAreas=Object.values(areas).filter(area=>area.bucket===bucket||area.legacyBuckets?.includes(bucket));
		const minimumSize=bucket==='platform-assets'?10*1024*1024:
			bucket==='kyc-evidence'?areas.kyc.maxBytes:
				Math.max(0,...matchingAreas.map(area=>area.maxBytes));
		const isSupported=bucket==='platform-assets'||bucket==='kyc-evidence'||matchingAreas.length>0;
		if(!isSupported)throw new PrivateStorageError('Private storage bucket is not supported.',503);
		let response:Response;
		try{response=await storageFetch(config,`bucket/${encodeURIComponent(bucket)}`,{cache:'no-store',signal:AbortSignal.timeout(5_000)})}
		catch{rememberStorageError(bucket,'access','Storage bucket could not be reached.');throw new PrivateStorageError('Private file storage is unavailable.',503)}
		const providerCode=response.ok?undefined:await privateStorageProviderErrorCode(response);
		if(response.status===404||providerCode==='NOSUCHBUCKET'){
			rememberStorageError(bucket,'access',`Required Storage bucket "${bucket}" is missing.`);
			throw new PrivateStorageError(`Required private storage bucket "${bucket}" is missing. Create it in the configured Supabase project and keep it private.`,503);
		}
		if(!response.ok){
			rememberStorageError(bucket,'access',storageResponseMessage('bucket check',response.status,providerCode));
			console.error('[private-storage] Bucket check rejected.',{
				bucket,
				httpStatus:response.status,
				...(providerCode?{providerCode}:{}),
			});
			throw new PrivateStorageError(storageResponseMessage('bucket check',response.status,providerCode),503);
		}
		const result=await response.json() as {id?:string;public?:boolean;file_size_limit?:number|null;allowed_mime_types?:unknown};
		if(result.id!==bucket||typeof result.public!=='boolean')throw new PrivateStorageError('Configured file storage bucket metadata is invalid.',503);
		if(result.public&&!allowPublic)throw new PrivateStorageError('Configured file storage bucket must remain private.',503);
		if(typeof result.file_size_limit==='number'&&result.file_size_limit<minimumSize)throw new PrivateStorageError(`Private storage bucket "${bucket}" has a file-size limit below the required ${minimumSize} bytes. Ask an administrator to adjust the bucket configuration.`,503);
		if(result.allowed_mime_types!==undefined&&result.allowed_mime_types!==null
			&&(!Array.isArray(result.allowed_mime_types)||result.allowed_mime_types.some(type=>typeof type!=='string'))){
			throw new PrivateStorageError('Configured file storage MIME restrictions are invalid.',503);
		}
		const allowedMimeTypes=Array.isArray(result.allowed_mime_types)
			?result.allowed_mime_types.filter((type):type is string=>typeof type==='string')
			:null;
		if(contentType&&allowedMimeTypes&&!allowedMimeTypes.includes(contentType)){
			throw new PrivateStorageError(`Storage bucket "${bucket}" does not allow ${contentType}. Ask an administrator to update its allowed MIME types.`,503);
		}
		return {public:result.public,allowedMimeTypes};
	})().catch(error=>{privateBucketCache.delete(cacheKey);throw error});
	privateBucketCache.set(cacheKey,{expiresAt:Date.now()+60_000,promise});
	const verified=await promise;
	if(verified.public&&!allowPublic)throw new PrivateStorageError('Configured file storage bucket must remain private.',503);
	return verified.public;
}

function storageResponseMessage(operation:string,status:number,providerCode?:string){
	const providerDetail=providerCode?` Provider code: ${providerCode}.`:'';
	if(status===400)return `Private Storage rejected the ${operation} request (HTTP 400). Confirm the project URL, server API key, bucket permissions, and request configuration.${providerDetail}`;
	if(status===401)return `Private Storage rejected server authentication during the ${operation} (HTTP 401). Verify the configured project credentials.${providerDetail}`;
	if(status===403)return `Private Storage denied the ${operation} (HTTP 403). Verify service-role permissions and bucket configuration.${providerDetail}`;
	if(status===404)return `The required private Storage bucket or object was not found during the ${operation} (HTTP 404).${providerDetail}`;
	if(status===429)return `Private Storage rate-limited the ${operation} (HTTP 429). Retry after the provider cooldown.${providerDetail}`;
	if(status>=500)return `Private Storage is temporarily unavailable during the ${operation} (HTTP ${status}).${providerDetail}`;
	return `Private Storage rejected the ${operation} (HTTP ${status}). Verify bucket configuration and request parameters.${providerDetail}`;
}

function objectPath(bucket:string,key:string){
	const path=key.split('/').map(segment=>encodeURIComponent(segment)).join('/');
	return `object/${encodeURIComponent(bucket)}/${path}`;
}

export async function uploadPrivateObject(area:PrivateStorageArea,ownerId:string,key:string,bytes:Buffer,contentType:string,options:{upsert?:boolean}={}){
	assertOwnedKey(area,ownerId,key);
	const areaConfig=areas[area];
	if(!areaConfig.mimeTypes.includes(contentType)||!hasMatchingFileExtension(key,contentType))throw new PrivateStorageError('File type and extension do not match.',415);
	if(bytes.length===0||bytes.length>(areaConfig.maxBytesByMime?.[contentType]??areaConfig.maxBytes))throw new PrivateStorageError('Uploaded file is outside the permitted size.',413);
	const {config,bucket}=await storageTarget(area,key);
	await verifyPrivateBucket(config,bucket,areaConfig.allowPublic===true,contentType);
	let response:Response;
	try{response=await storageFetch(config,objectPath(bucket,key),{method:'POST',headers:{'x-upsert':options.upsert?'true':'false'},body:new Uint8Array(bytes)},contentType)}
	catch{rememberStorageError(bucket,'upload','Storage upload could not be reached.');throw new PrivateStorageError('Private file storage is unavailable.',503)}
	if(!response.ok){
		const providerCode=await privateStorageProviderErrorCode(response);
		rememberStorageError(bucket,'upload',storageResponseMessage('upload',response.status,providerCode));
		console.error('[private-storage] Upload rejected.',{
			httpStatus:response.status,
			...(providerCode?{providerCode}:{}),
		});
		throw new PrivateStorageError(response.status===413?'Uploaded file is too large.':storageResponseMessage('upload',response.status),response.status===413?413:502);
	}
}

export async function deletePrivateObject(area:PrivateStorageArea,ownerId:string,key:string){
	assertOwnedKey(area,ownerId,key);
	try{
		const areaConfig=areas[area];
		const candidates=[areaConfig.bucket,...(areaConfig.legacyBuckets||[])];
		let failed=false;
		for(let index=0;index<candidates.length;index++){
			const bucket=candidates[index];
			try{
				const {config,bucket:targetBucket,allowPublic}=await storageTarget(area,key,bucket);
				await verifyPrivateBucket(config,targetBucket,allowPublic);
				const response=await storageFetch(config,objectPath(targetBucket,key),{method:'DELETE',signal:AbortSignal.timeout(5_000)});
				if(response.ok||response.status===404)continue;
				failed=true;
				rememberStorageError(targetBucket,'delete',storageResponseMessage('delete',response.status,await privateStorageProviderErrorCode(response)));
			}catch(error){
				if(index===0)throw error;
				if(error instanceof PrivateStorageError&&error.message.includes(`Required private storage bucket "${bucket}" is missing`))continue;
				failed=true;
			}
		}
		return !failed;
	}catch(error){
		const reason=error instanceof PrivateStorageError?String(error.status):error instanceof Error?error.name:'UnknownError';
		console.error(`Private file cleanup failed (${reason}).`);
		return false;
	}
}

export async function createPrivateSignedUrl(area:PrivateStorageArea,ownerId:string,key:string,expiresIn=120){
	assertOwnedKey(area,ownerId,key);
	if(!Number.isInteger(expiresIn)||expiresIn<1||expiresIn>maxSignedUrlSeconds)throw new PrivateStorageError('Signed file access duration is invalid.',400);
	const path=key.split('/').map(segment=>encodeURIComponent(segment)).join('/');
	const areaConfig=areas[area];
	const candidates=[areaConfig.bucket,...(areaConfig.legacyBuckets||[])];
	let firstError:unknown;
	for(const [index,bucket]of candidates.entries()){
		try{
			const {config,bucket:targetBucket,allowPublic}=await storageTarget(area,key,bucket);
			await verifyPrivateBucket(config,targetBucket,allowPublic);
			let response:Response;
			try{response=await storageFetch(config,`object/sign/${encodeURIComponent(targetBucket)}/${path}`,{method:'POST',headers:{'Cache-Control':'no-store'},body:JSON.stringify({expiresIn})},'application/json')}
			catch{rememberStorageError(targetBucket,'access','Signed file access could not be reached.');throw new PrivateStorageError('Private file storage is unavailable.',503)}
			if(!response.ok){
				const providerCode=await privateStorageProviderErrorCode(response);
				rememberStorageError(targetBucket,'access',storageResponseMessage('signed URL request',response.status,providerCode));
				throw new PrivateStorageError(storageResponseMessage('signed URL request',response.status,providerCode),502);
			}
			const result=await response.json() as {signedURL?:string;signedUrl?:string};
			const signedPath=result.signedURL||result.signedUrl;
			if(!signedPath)throw new PrivateStorageError('Private file is unavailable.',502);
			let signedUrl:URL;
			try{
				const normalized=signedPath.startsWith('/object/sign/')?`/storage/v1${signedPath}`:signedPath;
				signedUrl=new URL(normalized,`${config.baseUrl}/storage/v1/`);
			}catch{throw new PrivateStorageError('Private file is unavailable.',502)}
			const expectedPath=`/storage/v1/object/sign/${targetBucket}/`;
			if(signedUrl.origin!==new URL(config.baseUrl).origin||!signedUrl.pathname.startsWith(expectedPath))throw new PrivateStorageError('Private file is unavailable.',502);
			return signedUrl.toString();
		}catch(error){
			if(index===0)firstError=error;
		}
	}
	if(firstError instanceof Error)throw firstError;
	throw new PrivateStorageError('Private file is unavailable.',404);
}

const platformAssetMimeTypes=['image/jpeg','image/png','image/webp'] as const;

function assertPlatformAssetKey(key:string){
	if(typeof key!=='string'||key.length>200||key.startsWith('/')||key.split('/').some(segment=>!segment||segment==='.'||segment==='..'||!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment))){
		throw new PrivateStorageError('Invalid platform asset path.',400);
	}
	const extension=key.split('.').at(-1)?.toLowerCase();
	if(!['jpg','jpeg','png','webp'].includes(extension||''))throw new PrivateStorageError('Unsupported platform asset type.',415);
}

export async function uploadPlatformAsset(key:string,bytes:Buffer,contentType:string){
	assertPlatformAssetKey(key);
	if(!platformAssetMimeTypes.includes(contentType as typeof platformAssetMimeTypes[number])||!hasMatchingFileExtension(key,contentType)){
		throw new PrivateStorageError('Platform image type and extension do not match.',415);
	}
	if(bytes.length===0||bytes.length>10*1024*1024)throw new PrivateStorageError('Platform image must be 10 MB or smaller.',413);
	const config=configuration();
	const bucket='platform-assets';
	await verifyPrivateBucket(config,bucket,true,contentType);
	let response:Response;
	try{response=await storageFetch(config,objectPath(bucket,key),{method:'POST',headers:{'x-upsert':'true'},body:new Uint8Array(bytes)},contentType)}
	catch{rememberStorageError(bucket,'upload','Storage upload could not be reached.');throw new PrivateStorageError('Platform asset storage is unavailable.',503)}
	if(!response.ok){
		const providerCode=await privateStorageProviderErrorCode(response);
		rememberStorageError(bucket,'upload',storageResponseMessage('upload',response.status,providerCode));
		throw new PrivateStorageError(storageResponseMessage('upload',response.status,providerCode),502);
	}
	return getPlatformAssetUrl(key);
}

export async function deletePlatformAsset(key:string){
	assertPlatformAssetKey(key);
	const config=configuration();
	await verifyPrivateBucket(config,'platform-assets',true);
	const response=await storageFetch(config,objectPath('platform-assets',key),{method:'DELETE',signal:AbortSignal.timeout(5_000)});
	if(!response.ok&&response.status!==404){
		const providerCode=await privateStorageProviderErrorCode(response);
		rememberStorageError('platform-assets','delete',storageResponseMessage('delete',response.status,providerCode));
		throw new PrivateStorageError(storageResponseMessage('delete',response.status,providerCode),502);
	}
}

export async function getPlatformAssetUrl(key:string){
	assertPlatformAssetKey(key);
	const config=configuration();
	const isPublic=await verifyPrivateBucket(config,'platform-assets',true);
	const path=key.split('/').map(segment=>encodeURIComponent(segment)).join('/');
	if(isPublic)return `${config.baseUrl}/storage/v1/object/public/platform-assets/${path}`;
	const signedUrl=await createPlatformAssetSignedUrl(config,key);
	return signedUrl;
}

async function createPlatformAssetSignedUrl(config:StorageConfiguration,key:string){
	const path=key.split('/').map(segment=>encodeURIComponent(segment)).join('/');
	let response:Response;
	try{response=await storageFetch(config,`object/sign/platform-assets/${path}`,{method:'POST',headers:{'Cache-Control':'no-store'},body:JSON.stringify({expiresIn:120})},'application/json')}
	catch{rememberStorageError('platform-assets','access','Signed asset access could not be reached.');throw new PrivateStorageError('Platform asset storage is unavailable.',503)}
	if(!response.ok){
		const providerCode=await privateStorageProviderErrorCode(response);
		rememberStorageError('platform-assets','access',storageResponseMessage('signed URL request',response.status,providerCode));
		throw new PrivateStorageError(storageResponseMessage('signed URL request',response.status,providerCode),502);
	}
	const result=await response.json() as {signedURL?:string;signedUrl?:string};
	const signedPath=result.signedURL||result.signedUrl;
	if(!signedPath)throw new PrivateStorageError('Platform asset is unavailable.',502);
	const normalized=signedPath.startsWith('/object/sign/')?`/storage/v1${signedPath}`:signedPath;
	const signedUrl=new URL(normalized,`${config.baseUrl}/storage/v1/`);
	if(signedUrl.origin!==new URL(config.baseUrl).origin||!signedUrl.pathname.startsWith('/storage/v1/object/sign/platform-assets/')){
		throw new PrivateStorageError('Platform asset is unavailable.',502);
	}
	return signedUrl.toString();
}

export function isPrivateStorageConfigured(){
	const config=getServerConfiguration().supabase;
	return Boolean(config.url&&config.serviceRoleKey);
}
