'use client';

import {useEffect} from 'react';

type NavigationRouter={prefetch:(href:string)=>void};

export function resolvePrefetchUrl(href:string|null,origin:string){
	if(!href||href.startsWith('#')||href.startsWith('mailto:')||href.startsWith('tel:')||href.startsWith('javascript:'))return null;
	try{
		const url=new URL(href,origin);
		if(url.origin!==origin)return null;
		return `${url.pathname}${url.search}`;
	}catch{
		return null;
	}
}

export function useSmartNavigationPrefetch(router:NavigationRouter){
	useEffect(()=>{
		const prefetched=new Set<string>();
		const prefetch=(event:Event)=>{
			const target=event.target;
			if(!(target instanceof Element))return;
			const anchor=target.closest<HTMLAnchorElement>('a[href]');
			const href=resolvePrefetchUrl(anchor?.getAttribute('href')??null,window.location.origin);
			if(!href||prefetched.has(href)||anchor?.hasAttribute('download')||anchor?.target&&anchor.target!=='_self')return;
			prefetched.add(href);
			router.prefetch(href);
		};
		document.addEventListener('pointerover',prefetch,{passive:true});
		document.addEventListener('focusin',prefetch);
		document.addEventListener('touchstart',prefetch,{passive:true});
		return()=>{
			document.removeEventListener('pointerover',prefetch);
			document.removeEventListener('focusin',prefetch);
			document.removeEventListener('touchstart',prefetch);
		};
	},[router]);
}
