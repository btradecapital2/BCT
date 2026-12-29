import 'server-only';
import {getServerConfiguration} from '@/lib/config/env';
import {getRecentStorageErrors,privateStorageProviderErrorCode,requiredStorageBucketIds,type RequiredStorageBucketId} from '@/lib/private-storage';
import {supabaseApiKeyHeaders} from '@/lib/supabase-api-key-headers';

const privateBucketIds=new Set<RequiredStorageBucketId>([
	'kyc-documents','user-documents','company-documents','transaction-receipts','contracts',
]);
const minimumBucketLimits:Record<RequiredStorageBucketId,number>={
	avatars:5*1024*1024,
	'admin-avatars':5*1024*1024,
	'kyc-documents':15*1024*1024,
	'user-documents':15*1024*1024,
	'company-documents':15*1024*1024,
	'transaction-receipts':10*1024*1024,
	'platform-assets':10*1024*1024,
	contracts:20*1024*1024,
};
const requiredMimeTypes:Record<RequiredStorageBucketId,readonly string[]>={
	avatars:['image/jpeg','image/png','image/webp'],
	'admin-avatars':['image/jpeg','image/png','image/webp'],
	'kyc-documents':['application/pdf','image/jpeg','image/png','image/webp'],
	'user-documents':['application/pdf','image/jpeg','image/png','image/webp'],
	'company-documents':['application/pdf','image/jpeg','image/png','image/webp'],
	'transaction-receipts':['application/pdf','image/jpeg','image/png','image/webp'],
	'platform-assets':['image/jpeg','image/png','image/webp'],
	contracts:['application/pdf','image/jpeg','image/png','image/webp'],
};
const pageSize=100;
const maxCountedObjects=5000;
const maxListRequests=50;
let inventoryCache:{project:string;expiresAt:number;connectionStatus:'CONNECTED'|'ERROR';connectionError:string|null;buckets:StorageBucketInspection[]}|undefined;

export type StorageBucketInspection={
	id:RequiredStorageBucketId;
	status:'CONNECTED'|'MISSING'|'MISCONFIGURED'|'ACCESS_ERROR'|'CONFIGURATION_REQUIRED';
	public:boolean|null;
	fileSizeLimit:number|null;
	allowedMimeTypes:string[]|null;
	fileCount:number|null;
	fileCountIsLowerBound:boolean;
	accessError:string|null;
};

function safeProjectUrl(value:string){
	try{
		const url=new URL(value);
		const localHttp=url.protocol==='http:'&&['localhost','127.0.0.1','::1'].includes(url.hostname);
		return (url.protocol==='https:'||localHttp)&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash?url:null;
	}catch{return null}
}

async function countObjects(baseUrl:string,bucket:RequiredStorageBucketId,headers:Headers){
	const folders=[''];
	const visited=new Set<string>();
	let fileCount=0;
	let requests=0;
	while(folders.length){
		const prefix=folders.pop()!;
		if(visited.has(prefix))continue;
		visited.add(prefix);
		for(let offset=0;;offset+=pageSize){
			if(++requests>maxListRequests||fileCount>=maxCountedObjects){
				return {fileCount,fileCountIsLowerBound:true};
			}
			let response:Response;
			try{
				const listHeaders=new Headers(headers);
				listHeaders.set('Content-Type','application/json');
				response=await fetch(`${baseUrl}/storage/v1/object/list/${encodeURIComponent(bucket)}`,{
					method:'POST',
					headers:listHeaders,
					body:JSON.stringify({prefix,limit:pageSize,offset,sortBy:{column:'name',order:'asc'}}),
					cache:'no-store',
					redirect:'error',
					signal:AbortSignal.timeout(8_000),
				});
			}catch{
				return {fileCount:null,fileCountIsLowerBound:false,error:'Object listing could not be reached.'};
			}
			if(!response.ok){
				return {fileCount:null,fileCountIsLowerBound:false,error:`Object listing returned HTTP ${response.status}.`};
			}
			let entries:unknown;
			try{entries=await response.json()}
			catch{return {fileCount:null,fileCountIsLowerBound:false,error:'Object listing returned invalid JSON.'}}
			if(!Array.isArray(entries))return {fileCount:null,fileCountIsLowerBound:false,error:'Object listing returned an invalid response.'};
			for(const item of entries){
				if(!item||typeof item!=='object'||Array.isArray(item))continue;
				const entry=item as {id?:unknown;name?:unknown};
				if(typeof entry.name!=='string'||!entry.name)continue;
				if(entry.id===null){
					const folder=prefix?`${prefix}/${entry.name}`:entry.name;
					if(!visited.has(folder))folders.push(folder);
				}else{
					fileCount++;
				}
			}
			if(entries.length<pageSize)break;
		}
	}
	return {fileCount,fileCountIsLowerBound:false};
}

async function inspectBucket(id:RequiredStorageBucketId,baseUrl:URL,headers:Headers):Promise<StorageBucketInspection>{
	const initial:StorageBucketInspection={
		id,status:'ACCESS_ERROR',public:null,fileSizeLimit:null,allowedMimeTypes:null,fileCount:null,
		fileCountIsLowerBound:false,accessError:null,
	};
	let response:Response;
	try{
		response=await fetch(new URL(`/storage/v1/bucket/${encodeURIComponent(id)}`,baseUrl),{
			headers:new Headers(headers),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8_000),
		});
	}catch{
		return {...initial,accessError:'Bucket metadata could not be reached.'};
	}
	const providerCode=response.ok?undefined:await privateStorageProviderErrorCode(response);
	if(response.status===404||providerCode==='NOSUCHBUCKET'){
		return {...initial,status:'MISSING',accessError:`Required bucket "${id}" is missing.`};
	}
	if(!response.ok){
		return {...initial,status:'ACCESS_ERROR',accessError:`Bucket metadata returned HTTP ${response.status}${providerCode?` (${providerCode})`:''}.`};
	}
	let bucket:{id?:unknown;public?:unknown;file_size_limit?:unknown;allowed_mime_types?:unknown};
	try{bucket=await response.json() as {id?:unknown;public?:unknown;file_size_limit?:unknown;allowed_mime_types?:unknown}}
	catch{return {...initial,status:'ACCESS_ERROR',accessError:'Bucket metadata returned invalid JSON.'}}
	if(bucket.id!==id||typeof bucket.public!=='boolean'){
		return {...initial,status:'ACCESS_ERROR',accessError:'Bucket metadata did not match the requested bucket.'};
	}
	if(bucket.allowed_mime_types!==undefined&&bucket.allowed_mime_types!==null
		&&(!Array.isArray(bucket.allowed_mime_types)||bucket.allowed_mime_types.some(type=>typeof type!=='string'))){
		return {...initial,status:'ACCESS_ERROR',accessError:'Bucket MIME restrictions returned invalid metadata.'};
	}
	const allowedMimeTypes=Array.isArray(bucket.allowed_mime_types)
		?bucket.allowed_mime_types.filter((type):type is string=>typeof type==='string')
		:null;
	const fileSizeLimit=typeof bucket.file_size_limit==='number'?bucket.file_size_limit:null;
	const counted=await countObjects(baseUrl.origin,id,headers);
	const fileCount=counted.fileCount;
	const fileCountIsLowerBound=counted.fileCountIsLowerBound;
	const countError='error'in counted?counted.error??null:null;
	const common={
		public:bucket.public,fileSizeLimit,allowedMimeTypes,fileCount,fileCountIsLowerBound,
	};
	const configurationErrors:string[]=[];
	if(privateBucketIds.has(id)&&bucket.public)configurationErrors.push(`"${id}" must remain private.`);
	if(fileSizeLimit!==null&&fileSizeLimit<minimumBucketLimits[id]){
		configurationErrors.push(`"${id}" has a ${fileSizeLimit}-byte limit; at least ${minimumBucketLimits[id]} bytes are required.`);
	}
	if(allowedMimeTypes){
		const missing=requiredMimeTypes[id].filter(type=>!allowedMimeTypes.includes(type));
		if(missing.length)configurationErrors.push(`"${id}" must allow ${missing.join(', ')}.`);
	}
	if(configurationErrors.length){
		return {...initial,...common,status:'MISCONFIGURED',accessError:[...configurationErrors,...(countError?[countError]:[])].join(' ')};
	}
	return {
		...initial,...common,status:'CONNECTED',
		accessError:countError,
	};
}

export async function inspectRequiredStorageBuckets(){
	const config=getServerConfiguration().supabase;
	const baseUrl=config.url?safeProjectUrl(config.url):null;
	if(!baseUrl||!config.serviceRoleKey||config.serviceKeyType==='invalid'){
		return {
			connectionStatus:'CONFIGURATION_REQUIRED' as const,
			connectionError:!baseUrl?'Set a valid HTTPS Supabase project root URL.':'Configure a valid server-only Supabase secret or service-role key.',
			buckets:requiredStorageBucketIds.map(id=>({
				id,status:'CONFIGURATION_REQUIRED' as const,public:null,fileSizeLimit:null,allowedMimeTypes:null,fileCount:null,
				fileCountIsLowerBound:false,accessError:'Supabase Storage credentials or project URL are not configured.',
			})),
			recentErrors:getRecentStorageErrors(),
		};
	}
	if(inventoryCache&&inventoryCache.project===baseUrl.origin&&inventoryCache.expiresAt>Date.now()){
		return {
			connectionStatus:inventoryCache.connectionStatus,connectionError:inventoryCache.connectionError,
			buckets:inventoryCache.buckets,recentErrors:getRecentStorageErrors(),
		};
	}
	const headers=supabaseApiKeyHeaders(config.serviceRoleKey);
	if(config.storageAuthorizationKey)headers.set('Authorization',`Bearer ${config.storageAuthorizationKey}`);
	const buckets=await Promise.all(requiredStorageBucketIds.map(id=>inspectBucket(id,baseUrl,headers)));
	const failed=buckets.find(bucket=>bucket.status!=='CONNECTED');
	const result={
		connectionStatus:failed?'ERROR' as const:'CONNECTED' as const,
		connectionError:failed?.accessError||null,
		buckets,
		recentErrors:getRecentStorageErrors(),
	};
	inventoryCache={
		project:baseUrl.origin,expiresAt:Date.now()+60_000,
		connectionStatus:result.connectionStatus,connectionError:result.connectionError,buckets:result.buckets,
	};
	return result;
}
