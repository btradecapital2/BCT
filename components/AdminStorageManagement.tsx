'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {AlertTriangle,CheckCircle2,ExternalLink,HardDrive,LoaderCircle,RefreshCw,Trash2,Upload,XCircle} from 'lucide-react';

type BucketStatus='CONNECTED'|'MISSING'|'MISCONFIGURED'|'ACCESS_ERROR'|'CONFIGURATION_REQUIRED';
type Bucket={id:string;status:BucketStatus;public:boolean|null;fileSizeLimit:number|null;allowedMimeTypes:string[]|null;fileCount:number|null;fileCountIsLowerBound:boolean;accessError:string|null};
type StorageError={bucket:string;operation:'upload'|'access'|'delete';message:string;occurredAt:string};
type Inventory={connectionStatus:'CONNECTED'|'ERROR'|'CONFIGURATION_REQUIRED';connectionError:string|null;buckets:Bucket[];recentErrors:StorageError[]};
type CompanyDocument={id:string;filename:string;mimeType:string;size:number;createdAt:string;user:{id:string;name:string|null;email:string}};
type DocumentLink={url:string;filename:string;mimeType:string};

function statusText(status:BucketStatus){
	switch(status){
		case 'CONNECTED':return 'Connected';
		case 'MISSING':return 'Missing';
		case 'MISCONFIGURED':return 'Misconfigured';
		case 'CONFIGURATION_REQUIRED':return 'Configuration required';
		case 'ACCESS_ERROR':return 'Access error';
	}
}

function uploadAsset(path:string,file:File,onProgress:(progress:number)=>void){
	const form=new FormData();
	form.set('path',path);
	form.set('file',file,file.name);
	return new Promise<Record<string,unknown>>((resolve,reject)=>{
		const request=new XMLHttpRequest();
		request.open('POST','/api/admin/storage/assets');
		request.upload.onprogress=event=>{if(event.lengthComputable)onProgress(Math.round(event.loaded/event.total*100))};
		request.onerror=()=>reject(new Error('Platform image upload could not reach the server.'));
		request.onload=()=>{
			let result:Record<string,unknown>;
			try{result=JSON.parse(request.responseText) as Record<string,unknown>}
			catch{reject(new Error('Storage returned an invalid response.'));return}
			if(request.status<200||request.status>=300){reject(new Error(typeof result.error==='string'?result.error:'Platform image upload failed.'));return}
			resolve(result);
		};
		request.send(form);
	});
}

function sizeText(bytes:number){
	return bytes<1024*1024?`${Math.round(bytes/1024)} KB`:`${(bytes/(1024*1024)).toFixed(1)} MB`;
}

export default function AdminStorageManagement(){
	const inputRef=useRef<HTMLInputElement>(null);
	const [inventory,setInventory]=useState<Inventory|null>(null);
	const [documents,setDocuments]=useState<CompanyDocument[]>([]);
	const [documentLinks,setDocumentLinks]=useState<Record<string,DocumentLink>>({});
	const [loading,setLoading]=useState(true);
	const [busy,setBusy]=useState(false);
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');
	const [assetPath,setAssetPath]=useState('');
	const [assetFile,setAssetFile]=useState<File|null>(null);
	const [assetProgress,setAssetProgress]=useState(0);
	const [uploadedAsset,setUploadedAsset]=useState<{path:string;url:string}|null>(null);

	const load=useCallback(async()=>{
		setLoading(true);setError('');
		try{
			const [storageResponse,documentsResponse]=await Promise.all([
				fetch('/api/admin/storage',{cache:'no-store'}),
				fetch('/api/admin/storage/documents',{cache:'no-store'}),
			]);
			const [storageResult,documentsResult]=await Promise.all([storageResponse.json(),documentsResponse.json()]);
			if(!storageResponse.ok)throw new Error(storageResult.error||'Unable to inspect Storage.');
			if(!documentsResponse.ok)throw new Error(documentsResult.error||'Unable to load company documents.');
			setInventory(storageResult as Inventory);
			setDocuments(documentsResult as CompanyDocument[]);
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to load Storage information.')}
		finally{setLoading(false)}
	},[]);
	useEffect(()=>{void load()},[load]);

	async function uploadPlatformImage(event:React.FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!assetPath.trim()||!assetFile||busy)return;
		setBusy(true);setError('');setMessage('');setAssetProgress(0);
		try{
			const result=await uploadAsset(assetPath.trim(),assetFile, setAssetProgress);
			if(typeof result.url!=='string'||typeof result.path!=='string')throw new Error('Storage returned invalid platform image details.');
			setUploadedAsset({path:result.path,url:result.url});
			setAssetFile(null);
			setAssetPath('');
			if(inputRef.current)inputRef.current.value='';
			setMessage('Platform image uploaded or replaced successfully.');
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Platform image upload failed.')}
		finally{setBusy(false);setAssetProgress(0)}
	}

	async function removePlatformImage(){
		if(!uploadedAsset||busy)return;
		setBusy(true);setError('');setMessage('');
		try{
			const response=await fetch('/api/admin/storage/assets',{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({path:uploadedAsset.path})});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Platform image deletion failed.');
			setUploadedAsset(null);
			setMessage('Platform image deleted.');
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Platform image deletion failed.')}
		finally{setBusy(false)}
	}

	async function accessCompanyDocument(document:CompanyDocument){
		setError('');
		try{
			const response=await fetch(`/api/admin/storage/documents/${encodeURIComponent(document.id)}`,{cache:'no-store'});
			const result=await response.json();
			if(!response.ok||typeof result.url!=='string')throw new Error(result.error||'Unable to access this company document.');
			setDocumentLinks(current=>({...current,[document.id]:{url:result.url,filename:document.filename,mimeType:document.mimeType}}));
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to access this company document.')}
	}

	return <main className="account-page">
		<header className="account-heading"><div><span className="account-kicker">SUPABASE STORAGE</span><h1>Storage management</h1><p>Read-only bucket detection, access diagnostics, and authorized platform-image management.</p></div><button className="btn bg-white/5" type="button" disabled={loading} onClick={()=>void load()}><RefreshCw size={15} className={loading?'animate-spin':''}/>Refresh</button></header>
		{error&&<p className="account-callout mb-4" role="alert">{error}</p>}
		{message&&<p className="mb-4 text-sm text-profit" role="status">{message}</p>}
		<section className="account-panel card p-5" aria-labelledby="storage-inventory-heading">
			<header className="account-panel-title"><div><h2 id="storage-inventory-heading">Required bucket inventory</h2><p className="account-panel-subtitle">All eight configured buckets are checked individually. Visibility is reported as configured; this page does not change it.</p></div><HardDrive size={19}/></header>
			{inventory?.connectionError&&<p className="account-callout mt-3" role="status"><AlertTriangle size={16}/>{inventory.connectionError}</p>}
			<div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm">
				<thead><tr><th className="p-2">Bucket</th><th className="p-2">Connection</th><th className="p-2">Visibility</th><th className="p-2">Files</th><th className="p-2">File size limit</th><th className="p-2">Allowed MIME types</th><th className="p-2">Access errors</th></tr></thead>
				<tbody>{inventory?.buckets.map(bucket=><tr className="border-t border-white/10" key={bucket.id}>
					<td className="p-2 font-medium">{bucket.id}</td>
					<td className="p-2">{bucket.status==='CONNECTED'?<span className="text-profit"><CheckCircle2 className="mr-1 inline" size={14}/>{statusText(bucket.status)}</span>:<span className="text-loss"><XCircle className="mr-1 inline" size={14}/>{statusText(bucket.status)}</span>}</td>
					<td className="p-2">{bucket.public===null?'Unknown':bucket.public?'Public':'Private'}</td>
					<td className="p-2">{bucket.fileCount===null?'Unavailable':`${bucket.fileCountIsLowerBound?'At least ':''}${bucket.fileCount.toLocaleString()}`}</td>
					<td className="p-2">{bucket.fileSizeLimit===null?'Unknown':sizeText(bucket.fileSizeLimit)}</td>
					<td className="max-w-72 p-2">{bucket.allowedMimeTypes===null?'Unrestricted or not reported':bucket.allowedMimeTypes.length?bucket.allowedMimeTypes.join(', '):'No types listed'}</td>
					<td className="max-w-72 p-2">{bucket.accessError||'None reported'}</td>
				</tr>)}</tbody>
			</table>{loading&&!inventory&&<p className="p-3 muted" role="status"><LoaderCircle className="mr-2 inline animate-spin" size={14}/>Checking each bucket…</p>}</div>
		</section>
		<section className="account-panel card mt-4 p-5" aria-labelledby="platform-assets-heading">
			<header className="account-panel-title"><div><h2 id="platform-assets-heading">Platform assets</h2><p className="account-panel-subtitle">Upload or replace a logo, banner, or site image in <code>platform-assets</code>. Existing bucket visibility is not changed.</p></div><Upload size={19}/></header>
			<form className="mt-4 grid gap-3 sm:grid-cols-[minmax(180px,.7fr)_minmax(0,1.3fr)_auto]" onSubmit={event=>void uploadPlatformImage(event)}>
				<label className="account-label">Storage path<input className="input mt-2" value={assetPath} onChange={event=>setAssetPath(event.target.value)} placeholder="logo.png" maxLength={200} required disabled={busy}/><small className="mt-1 block muted">Use the same path to replace an image.</small></label>
				<label className="account-label">PNG, JPEG, or WebP image<input ref={inputRef} className="input mt-2" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" onChange={event=>setAssetFile(event.currentTarget.files?.[0]||null)} required disabled={busy}/></label>
				<button className="btn bg-gold text-black self-end" type="submit" disabled={!assetPath.trim()||!assetFile||busy}>{busy?`Uploading ${assetProgress}%`:'Upload image'}</button>
			</form>
			{busy&&assetFile&&<progress className="mt-3 w-full" max={100} value={assetProgress} aria-label="Platform asset upload progress">{assetProgress}%</progress>}
			{uploadedAsset&&<div className="mt-4 flex flex-wrap items-center gap-3 rounded border border-white/10 p-3"><a className="text-link" href={uploadedAsset.url} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 inline" size={14}/>{uploadedAsset.path}</a><button className="text-loss" type="button" disabled={busy} onClick={()=>void removePlatformImage()}><Trash2 className="mr-1 inline" size={14}/>Delete</button></div>}
		</section>
		<section className="account-panel card mt-4 p-5" aria-labelledby="storage-upload-errors-heading">
			<header className="account-panel-title"><div><h2 id="storage-upload-errors-heading">Recent Storage errors</h2><p className="account-panel-subtitle">Application-instance errors are held in memory and are not durable across restarts.</p></div><AlertTriangle size={19}/></header>
			{inventory?.recentErrors.length?<ul className="mt-3 grid gap-2">{inventory.recentErrors.map((item,index)=><li key={`${item.occurredAt}-${index}`} className="rounded border border-white/10 p-3 text-sm"><b>{item.operation==='upload'?'Upload error':'Storage access error'} · {item.bucket}</b><p className="mt-1 muted">{item.message}</p><time className="text-xs muted" dateTime={item.occurredAt}>{new Date(item.occurredAt).toLocaleString()}</time></li>)}</ul>:<p className="mt-3 muted">No recent upload or Storage access errors have been recorded by this application instance.</p>}
		</section>
		<section className="account-panel card mt-4 p-5" aria-labelledby="company-documents-heading">
			<header className="account-panel-title"><div><h2 id="company-documents-heading">Company verification documents</h2><p className="account-panel-subtitle">Private files are listed as metadata only; opening one generates a 2-minute signed URL and records an audit event.</p></div><HardDrive size={19}/></header>
			{documents.length===0?<p className="mt-3 muted">No company documents submitted.</p>:<div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm">
				<thead><tr><th className="p-2">File</th><th className="p-2">Account</th><th className="p-2">Size</th><th className="p-2">Submitted</th><th className="p-2">Access</th></tr></thead>
				<tbody>{documents.map(document=><tr className="border-t border-white/10" key={document.id}>
					<td className="p-2">{document.filename} <span className="muted">· {document.mimeType}</span></td>
					<td className="p-2">{document.user.name||document.user.email}</td>
					<td className="p-2">{sizeText(document.size)}</td>
					<td className="p-2">{new Date(document.createdAt).toLocaleDateString()}</td>
					<td className="p-2">{documentLinks[document.id]?<a className="text-link" href={documentLinks[document.id].url} target="_blank" rel="noreferrer">Open signed file</a>:<button className="text-link" type="button" onClick={()=>void accessCompanyDocument(document)}>Create secure access</button>}</td>
				</tr>)}</tbody>
			</table></div>}
		</section>
	</main>;
}
