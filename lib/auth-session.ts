export const AUTH_SESSION_ABSOLUTE_MAX_AGE_SECONDS=365*24*60*60;
export const AUTH_SESSION_MAX_AGE_SECONDS=AUTH_SESSION_ABSOLUTE_MAX_AGE_SECONDS;
export const AUTH_SESSION_DEFAULT_MAX_AGE_SECONDS=AUTH_SESSION_ABSOLUTE_MAX_AGE_SECONDS;
export const AUTH_SESSION_REMEMBERED_MAX_AGE_SECONDS=AUTH_SESSION_ABSOLUTE_MAX_AGE_SECONDS;

export function getAuthSessionCookieName(useSecureCookies:boolean){
	return `${useSecureCookies?'__Secure-':''}next-auth.session-token`;
}

export function getAuthSessionMaxAge(rememberDevice:boolean){
	return rememberDevice?AUTH_SESSION_REMEMBERED_MAX_AGE_SECONDS:AUTH_SESSION_DEFAULT_MAX_AGE_SECONDS;
}

export function isAuthSessionExpired(updatedAt:Date|null,now=Date.now(),maxAgeSeconds=AUTH_SESSION_DEFAULT_MAX_AGE_SECONDS){
	return !updatedAt||now-updatedAt.getTime()>=maxAgeSeconds*1000;
}

export function getAuthSessionExpiry(lastActivityAt:Date,createdAt:Date,maxIdleAgeSeconds:number){
	const idleExpiry=lastActivityAt.getTime()+maxIdleAgeSeconds*1000;
	const absoluteExpiry=createdAt.getTime()+AUTH_SESSION_ABSOLUTE_MAX_AGE_SECONDS*1000;
	return new Date(Math.min(idleExpiry,absoluteExpiry));
}
