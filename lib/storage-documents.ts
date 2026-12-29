import {UserStorageDocumentKind} from '@prisma/client';
import type {PrivateStorageArea} from '@/lib/private-storage';

export type UserStorageArea=Extract<PrivateStorageArea,'userDocument'|'companyDocument'|'contract'>;

export const userStorageDocumentKinds=[
	UserStorageDocumentKind.USER,
	UserStorageDocumentKind.COMPANY,
	UserStorageDocumentKind.CONTRACT,
] as const;

export function storageAreaForDocumentKind(kind:UserStorageDocumentKind):UserStorageArea{
	switch(kind){
		case UserStorageDocumentKind.USER:return 'userDocument';
		case UserStorageDocumentKind.COMPANY:return 'companyDocument';
		case UserStorageDocumentKind.CONTRACT:return 'contract';
	}
}

export function storageDocumentMaxBytes(kind:UserStorageDocumentKind){
	return kind===UserStorageDocumentKind.CONTRACT?20*1024*1024:15*1024*1024;
}
