const extensionByMime:Record<string,string>={
	'image/jpeg':'jpg',
	'image/png':'png',
	'image/webp':'webp',
	'application/pdf':'pdf',
	'video/mp4':'mp4',
	'video/webm':'webm',
};

export function hasMatchingFileExtension(filename:string,contentType:string){
	const expected=extensionByMime[contentType];
	const actual=/\.([A-Za-z0-9]+)$/.exec(filename.trim())?.[1]?.toLowerCase();
	return !!expected&&(actual===expected||(contentType==='image/jpeg'&&actual==='jpeg'));
}
