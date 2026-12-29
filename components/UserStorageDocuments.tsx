'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import Image from 'next/image';
import {Download,FileText,FolderOpen,Image as ImageIcon,LoaderCircle,RefreshCw,Trash2,Upload} from 'lucide-react';

type DocumentKind='USER'|'COMPANY'|'CONTRACT';
type UserDocument={id:string;kind:DocumentKind;filename:string;mimeType:string;size:number;createdAt:string;updatedAt:string};
type DownloadLink={url:string;filename:string;mimeType:string};

const kinds:Record<DocumentKind,{label:string;bucket:string;maxBytes:number}>={
	USER:{label:'Personal document',bucket:'user-documents',maxBytes:15*1024*1024},
	COMPANY:{label:'Company verification',bucket:'company-documents',maxBytes:15*1024*1024},
	CONTRACT:{label:'Agreement or contract',bucket:'contracts',maxBytes:20*1024*1024},
};
const allowedExtensions:Record<string,string[]>={'application/pdf':['pdf'],'image/jpeg':['jpg','jpeg'],'image/png':['png'],'image/webp':['webp']};

function validateFile(file:File,kind:DocumentKind){
	if(!file.size)return 'Choose a non-empty file.';
	if(file.size>kinds[kind].maxBytes)return `${kinds[kind].label} files must be no larger than ${Math.round(kinds[kind].maxBytes/(1024*1024))} MB.`;
	const extension=/\.([A-Za-z0-9]+)$/.exec(file.name.trim())?.[1]?.toLowerCase();
	return extension&&allowedExtensions[file.type]?.includes(extension)?'':'Choose a matching PDF, JPEG, PNG, or WebP file.';
}

function uploadFile(url:string,method:'POST'|'PATCH',form:FormData,onProgress:(value:number)=>void){
	return new Promise<Record<string,unknown>>((resolve,reject)=>{
		const request=new XMLHttpRequest();
		request.open(method,url);
		request.upload.onprogress=event=>{
			if(event.lengthComputable)onProgress(Math.round(event.loaded/event.total*100));
		};
		request.onerror=()=>reject(new Error('The document upload could not reach the server.'));
		request.onload=()=>{
			let result:Record<string,unknown>;
			try{result=JSON.parse(request.responseText) as Record<string,unknown>}
			catch{reject(new Error('The document server returned an invalid response.'));return}
			if(request.status<200||request.status>=300){
				reject(new Error(typeof result.error==='string'?result.error:'Document upload failed.'));
				return;
			}
			resolve(result);
		};
		request.send(form);
	});
}

function formatSize(bytes:number){
	if(bytes<1024*1024)return `${Math.max(1,Math.round(bytes/1024))} KB`;
	return `${(bytes/(1024*1024)).toFixed(1)} MB`;
}

export default function UserStorageDocuments(){
	const inputRef=useRef<HTMLInputElement>(null);
	const [documents,setDocuments]=useState<UserDocument[]>([]);
	const [kind,setKind]=useState<DocumentKind>('USER');
	const [file,setFile]=useState<File|null>(null);
	const [links,setLinks]=useState<Record<string,DownloadLink>>({});
	const [loading,setLoading]=useState(true);
	const [busy,setBusy]=useState(false);
	const [progress,setProgress]=useState(0);
	const [error,setError]=useState('');
	const [message,setMessage]=useState('');

	const load=useCallback(async()=>{
		try{
			const response=await fetch('/api/documents',{cache:'no-store'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Unable to load documents.');
			setDocuments(result as UserDocument[]);
			setError('');
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to load documents.')}
		finally{setLoading(false)}
	},[]);
	useEffect(()=>{void load()},[load]);

	async function submit(event:React.FormEvent<HTMLFormElement>){
		event.preventDefault();
		if(!file||busy)return;
		const validation=validateFile(file,kind);
		if(validation){setError(validation);return}
		setBusy(true);setError('');setMessage('');setProgress(0);
		const form=new FormData();
		form.set('file',file,file.name);
		form.set('kind',kind);
		try{
			await uploadFile('/api/documents','POST',form,setProgress);
			setFile(null);
			if(inputRef.current)inputRef.current.value='';
			setMessage(`${kinds[kind].label} uploaded securely to ${kinds[kind].bucket}.`);
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Document upload failed.')}
		finally{setBusy(false);setProgress(0)}
	}

	async function replace(document:UserDocument,replacement:File|null){
		if(!replacement)return;
		const validation=validateFile(replacement,document.kind);
		if(validation){setError(validation);return}
		setBusy(true);setError('');setMessage('');setProgress(0);
		const form=new FormData();
		form.set('file',replacement,replacement.name);
		try{
			const result=await uploadFile(`/api/documents/${encodeURIComponent(document.id)}`,'PATCH',form,setProgress);
			setMessage(result.cleanupPending===true?'Document replaced. The previous file cleanup is pending.':'Document replaced successfully.');
			setLinks(current=>{const next={...current};delete next[document.id];return next});
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Document replacement failed.')}
		finally{setBusy(false);setProgress(0)}
	}

	async function openDocument(document:UserDocument){
		setError('');
		try{
			const response=await fetch(`/api/documents/${encodeURIComponent(document.id)}`,{cache:'no-store'});
			const result=await response.json();
			if(!response.ok||typeof result.url!=='string')throw new Error(result.error||'Unable to access this document.');
			setLinks(current=>({...current,[document.id]:{url:result.url,filename:document.filename,mimeType:document.mimeType}}));
		}catch(exception){setError(exception instanceof Error?exception.message:'Unable to access this document.')}
	}

	async function remove(document:UserDocument){
		if(busy||!window.confirm(`Delete ${document.filename}? This cannot be undone.`))return;
		setBusy(true);setError('');setMessage('');
		try{
			const response=await fetch(`/api/documents/${encodeURIComponent(document.id)}`,{method:'DELETE'});
			const result=await response.json();
			if(!response.ok)throw new Error(result.error||'Document deletion failed.');
			setMessage(result.cleanupPending===true?'Document record deleted. Storage cleanup is pending.':'Document deleted.');
			setLinks(current=>{const next={...current};delete next[document.id];return next});
			await load();
		}catch(exception){setError(exception instanceof Error?exception.message:'Document deletion failed.')}
		finally{setBusy(false)}
	}

	return <section className="account-panel card p-5" aria-labelledby="storage-documents-heading">
		<header className="account-panel-title"><div><h2 id="storage-documents-heading">Your documents</h2><p className="account-panel-subtitle">Private uploads are stored in your own account folder. Supported files: PDF, JPEG, PNG, and WebP.</p></div><FolderOpen size={19} aria-hidden="true"/></header>
		{error&&<p className="mt-3 text-sm text-loss" role="alert">{error}</p>}
		{message&&<p className="mt-3 text-sm text-profit" role="status">{message}</p>}
		<form className="mt-4 grid gap-3 sm:grid-cols-[minmax(150px,.7fr)_minmax(0,1.4fr)_auto]" onSubmit={event=>void submit(event)}>
			<label className="account-label">Document category
				<select className="input mt-2" value={kind} onChange={event=>setKind(event.target.value as DocumentKind)} disabled={busy}>
					{(Object.keys(kinds) as DocumentKind[]).map(value=><option key={value} value={value}>{kinds[value].label}</option>)}
				</select>
				<small className="mt-1 block muted">Private bucket: {kinds[kind].bucket}</small>
			</label>
			<label className="account-label">Choose file
				<input ref={inputRef} className="input mt-2" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={event=>{setError('');setMessage('');setFile(event.currentTarget.files?.[0]||null)}} disabled={busy}/>
			</label>
			<button className="btn bg-gold text-black self-end" type="submit" disabled={!file||busy}><Upload size={15}/>{busy?`Uploading ${progress}%`:'Upload document'}</button>
		</form>
		{busy&&<progress className="mt-3 w-full" max={100} value={progress} aria-label="Document upload progress">{progress}%</progress>}
		<div className="mt-5 overflow-x-auto">
			{loading?<p className="muted" role="status"><LoaderCircle className="mr-2 inline animate-spin" size={14}/>Loading documents…</p>:documents.length===0?<p className="muted">No documents uploaded.</p>:<table className="w-full text-left text-sm">
				<thead><tr><th className="p-2">File</th><th className="p-2">Category</th><th className="p-2">Size</th><th className="p-2">Uploaded</th><th className="p-2">Actions</th></tr></thead>
				<tbody>{documents.map(document=>{
					const link=links[document.id];
					return <tr className="border-t border-white/10" key={document.id}>
						<td className="max-w-64 truncate p-2"><FileText className="mr-2 inline" size={14}/>{document.filename}</td>
						<td className="p-2">{kinds[document.kind].label}</td>
						<td className="p-2">{formatSize(document.size)}</td>
						<td className="p-2">{new Date(document.createdAt).toLocaleDateString()}</td>
						<td className="p-2"><div className="flex flex-wrap gap-2">
							<button className="text-link" type="button" disabled={busy} onClick={()=>void openDocument(document)}><Download className="mr-1 inline" size={13}/>{link?'Refresh access':'View / download'}</button>
							<label className="text-link cursor-pointer"><RefreshCw className="mr-1 inline" size={13}/>Replace<input className="sr-only" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" disabled={busy} onChange={event=>{const selected=event.currentTarget.files?.[0]||null;event.currentTarget.value='';void replace(document,selected)}}/></label>
							<button className="text-loss" type="button" disabled={busy} onClick={()=>void remove(document)}><Trash2 className="mr-1 inline" size={13}/>Delete</button>
						</div>{link&&<div className="mt-2">{link.mimeType.startsWith('image/')?<a href={link.url} target="_blank" rel="noreferrer"><Image unoptimized width={192} height={192} className="max-h-48 max-w-48 rounded border border-white/10 object-contain" src={link.url} alt={link.filename}/></a>:<a className="text-link" href={link.url} target="_blank" rel="noreferrer">Open {link.filename}</a>}</div>}</td>
					</tr>;
				})}</tbody>
			</table>}
		</div>
		<p className="mt-3 text-xs muted"><ImageIcon className="mr-1 inline" size={13}/>Private images and documents use short-lived signed access links. Never share a signed link.</p>
	</section>;
}
