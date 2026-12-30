'use client';

import {useEffect,useState} from 'react';
import Image from 'next/image';

type BeforeInstallPromptEvent=Event&{
	prompt:()=>Promise<void>;
	userChoice:Promise<{outcome:'accepted'|'dismissed';platform:string}>;
};

const installDismissedKey='btradecapital-pwa-install-dismissed';

function isiOSDevice(){
	const userAgent=navigator.userAgent||navigator.vendor;
	return /iPad|iPhone|iPod/.test(userAgent)||(/Macintosh/.test(userAgent)&&navigator.maxTouchPoints>1);
}

export default function PwaInstallPrompt(){
	const [installPrompt,setInstallPrompt]=useState<BeforeInstallPromptEvent|null>(null);
	const [showIosInstall,setShowIosInstall]=useState(false);
	const [installed,setInstalled]=useState(false);
	const [dismissed,setDismissed]=useState(false);
	useEffect(()=>{
		if(typeof window==='undefined')return;
		const standalone=window.matchMedia('(display-mode: standalone)').matches
			||('standalone' in navigator&&Boolean(navigator.standalone));
		setInstalled(standalone);
		try{setDismissed(Date.now()-Number(localStorage.getItem(installDismissedKey)||0)<7*24*60*60*1000)}catch{}
		if(standalone)return;
		const beforeInstallPrompt=(event:Event)=>{
			event.preventDefault();
			setInstallPrompt(event as BeforeInstallPromptEvent);
		};
		const appInstalled=()=>setInstalled(true);
		window.addEventListener('beforeinstallprompt',beforeInstallPrompt);
		window.addEventListener('appinstalled',appInstalled);
		if(isiOSDevice()&&/Safari/.test(navigator.userAgent)&&!(/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent))){
			setShowIosInstall(true);
		}
		return()=>{
			window.removeEventListener('beforeinstallprompt',beforeInstallPrompt);
			window.removeEventListener('appinstalled',appInstalled);
		};
	},[]);
	useEffect(()=>{
		if(typeof window==='undefined')return;
		let cancelled=false;
		let registration:ServiceWorkerRegistration|null=null;
		const refreshServiceWorker=()=>{
			if(document.visibilityState!=='visible'||!registration)return;
			void registration.update().catch(error=>{
				console.error('BtradeCapital service worker refresh failed.',error);
			});
		};
		const serviceWorkers='serviceWorker' in navigator?navigator.serviceWorker:null;
		const serviceWorkersAvailable=Boolean(
			serviceWorkers
			&&typeof serviceWorkers.addEventListener==='function'
			&&typeof serviceWorkers.register==='function',
		);
		window.addEventListener('online',refreshServiceWorker);
		document.addEventListener('visibilitychange',refreshServiceWorker);

		if(serviceWorkersAvailable&&serviceWorkers){
			void serviceWorkers.register('/sw.js',{updateViaCache:'none'})
				.then(serviceWorkerRegistration=>{
					if(cancelled||!serviceWorkerRegistration||typeof serviceWorkerRegistration.addEventListener!=='function')return;
					registration=serviceWorkerRegistration;
					void serviceWorkers.ready.then(readyRegistration=>{
						const resourceUrls=performance.getEntriesByType('resource').flatMap(resource=>{
							const url=new URL(resource.name,window.location.href);
							const publicAsset=url.pathname==='/btradecapital-logo.png'||url.pathname.startsWith('/icons/')
								||url.pathname.startsWith('/images/')||url.pathname.startsWith('/fonts/')
								||url.pathname.startsWith('/_next/static/');
							return url.origin===window.location.origin&&publicAsset
								&&/\.(?:css|woff2?|ttf|otf|eot|png|jpe?g|webp|svg|ico|js)$/.test(url.pathname)?[url.href]:[];
						});
						const urls=Array.from(new Set(resourceUrls)).slice(0,100);
						if(urls.length)readyRegistration.active?.postMessage({type:'BTRADECAPITAL_CACHE_ASSETS',urls});
					}).catch(error=>{
						console.error('Unable to warm BtradeCapital static assets for offline use.',error);
					});
					void serviceWorkerRegistration.update().catch(error=>{
						console.error('BtradeCapital service worker update check failed.',error);
					});
				})
				.catch(error=>{
					console.error('Service worker registration failed.',error);
				});
		}

		return()=>{
			cancelled=true;
			window.removeEventListener('online',refreshServiceWorker);
			document.removeEventListener('visibilitychange',refreshServiceWorker);
		};
	},[]);

	const dismiss=()=>{
		setDismissed(true);
		try{localStorage.setItem(installDismissedKey,String(Date.now()))}catch{}
	};
	const install=async()=>{
		if(!installPrompt)return;
		await installPrompt.prompt();
		const choice=await installPrompt.userChoice;
		if(choice.outcome==='accepted')setInstalled(true);
		setInstallPrompt(null);
	};
	if(installed||dismissed||(!installPrompt&&!showIosInstall))return null;
	return <aside className="pwa-install-prompt" role="dialog" aria-labelledby="pwa-install-title">
		<button type="button" className="pwa-install-close" onClick={dismiss} aria-label="Dismiss install prompt">×</button>
		<span className="pwa-install-icon" aria-hidden="true"><Image src="/icons/icon-192.png" alt="" width={44} height={44} unoptimized/></span>
		<div><strong id="pwa-install-title">Install BtradeCapital</strong><p>{showIosInstall?'Tap Share, then Add to Home Screen for fast, stable access.':'Install for fast, app-like access on this device.'}</p></div>
		{installPrompt&&<button type="button" className="pwa-install-button" onClick={()=>void install()}>Install</button>}
	</aside>;
}
