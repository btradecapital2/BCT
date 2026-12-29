import {UserStorageDocumentKind} from '@prisma/client';
import {beforeEach,describe,expect,it,vi} from 'vitest';

const mocks=vi.hoisted(()=>({
	requireUser:vi.fn(),
	requireAdmin:vi.fn(),
	rateLimit:vi.fn(),
	findMany:vi.fn(),
	count:vi.fn(),
	create:vi.fn(),
	findFirst:vi.fn(),
	findUniqueOrThrow:vi.fn(),
	updateMany:vi.fn(),
	delete:vi.fn(),
	auditCreate:vi.fn(),
	transaction:vi.fn(),
	createPrivateObjectKey:vi.fn(),
	uploadPrivateObject:vi.fn(),
	createPrivateSignedUrl:vi.fn(),
	deletePrivateObject:vi.fn(),
}));

vi.mock('@/lib/auth',()=>({requireUser:mocks.requireUser,requireAdmin:mocks.requireAdmin}));
vi.mock('@/lib/db',()=>({db:{
	userStorageDocument:{
		findMany:mocks.findMany,count:mocks.count,create:mocks.create,findFirst:mocks.findFirst,
		findUniqueOrThrow:mocks.findUniqueOrThrow,updateMany:mocks.updateMany,delete:mocks.delete,
	},
	auditLog:{create:mocks.auditCreate},
	$transaction:mocks.transaction,
}}));
vi.mock('@/lib/private-storage',()=>({
	createPrivateObjectKey:mocks.createPrivateObjectKey,
	createPrivateSignedUrl:mocks.createPrivateSignedUrl,
	deletePrivateObject:mocks.deletePrivateObject,
	uploadPrivateObject:mocks.uploadPrivateObject,
	PrivateStorageError:class PrivateStorageError extends Error{status=503},
}));
vi.mock('@/lib/rate-limit',()=>({rateLimit:mocks.rateLimit}));

import {GET as listDocuments,POST as uploadDocument} from '@/app/api/documents/route';
import {DELETE as deleteDocument,GET as getDocument,PATCH as replaceDocument} from '@/app/api/documents/[id]/route';
import {GET as getCompanyDocument} from '@/app/api/admin/storage/documents/[id]/route';

const oldKey='user-1/123e4567-e89b-42d3-a456-426614174000.pdf';
const newKey='user-1/123e4567-e89b-42d3-a456-426614174001.pdf';
const companyDocument={
	id:'document-1',userId:'user-1',kind:UserStorageDocumentKind.COMPANY,
	filename:'certificate.pdf',mimeType:'application/pdf',size:32,storageKey:oldKey,
	createdAt:new Date('2026-01-01T00:00:00.000Z'),updatedAt:new Date('2026-01-01T00:00:00.000Z'),
};

function pdfForm(kind?:UserStorageDocumentKind){
	const form=new FormData();
	form.set('file',new File([Buffer.from('%PDF-1.7\nprivate')],'certificate.pdf',{type:'application/pdf'}));
	if(kind)form.set('kind',kind);
	return form;
}

function documentRequest(url:string,method:string,form?:FormData){
	return new Request(url,{method,...(form?{body:form}:{})});
}

function transactionWith(callback:(tx:unknown)=>unknown){
	return callback({
		userStorageDocument:{
			create:mocks.create,findFirst:mocks.findFirst,findUniqueOrThrow:mocks.findUniqueOrThrow,
			updateMany:mocks.updateMany,delete:mocks.delete,
		},
		auditLog:{create:mocks.auditCreate},
	});
}

beforeEach(()=>{
	vi.clearAllMocks();
	mocks.requireUser.mockResolvedValue({id:'user-1'});
	mocks.requireAdmin.mockResolvedValue({id:'admin-1'});
	mocks.rateLimit.mockReturnValue(undefined);
	mocks.findMany.mockResolvedValue([]);
	mocks.count.mockResolvedValue(0);
	mocks.create.mockResolvedValue(companyDocument);
	mocks.findFirst.mockResolvedValue(companyDocument);
	mocks.findUniqueOrThrow.mockResolvedValue(companyDocument);
	mocks.updateMany.mockResolvedValue({count:1});
	mocks.delete.mockResolvedValue(companyDocument);
	mocks.auditCreate.mockResolvedValue({});
	mocks.transaction.mockImplementation(transactionWith);
	mocks.createPrivateObjectKey.mockReturnValue(newKey);
	mocks.uploadPrivateObject.mockResolvedValue(undefined);
	mocks.createPrivateSignedUrl.mockResolvedValue('https://storage.example/signed-document');
	mocks.deletePrivateObject.mockResolvedValue(true);
});

describe('owner-scoped storage documents',()=>{
	it('lists only documents belonging to the authenticated user',async()=>{
		mocks.findMany.mockResolvedValue([companyDocument]);
		const response=await listDocuments();

		expect(response.status).toBe(200);
		expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
			where:{userId:'user-1'},
		}));
	});

	it('stores company documents in the company bucket namespace and records their owner',async()=>{
		const response=await uploadDocument(documentRequest(
			'https://btradecapital.test/api/documents','POST',pdfForm(UserStorageDocumentKind.COMPANY),
		));

		expect(response.status).toBe(201);
		expect(mocks.createPrivateObjectKey).toHaveBeenCalledWith('companyDocument','user-1','application/pdf');
		expect(mocks.uploadPrivateObject).toHaveBeenCalledWith(
			'companyDocument','user-1',newKey,expect.any(Buffer),'application/pdf',
		);
		expect(mocks.create).toHaveBeenCalledWith({data:expect.objectContaining({
			userId:'user-1',kind:UserStorageDocumentKind.COMPANY,storageKey:newKey,mimeType:'application/pdf',
		})});
	});

	it('only signs a document found under the authenticated owner',async()=>{
		mocks.findFirst.mockResolvedValue(null);
		const response=await getDocument(documentRequest(
			'https://btradecapital.test/api/documents/document-1','GET',
		),{params:Promise.resolve({id:'document-1'})});

		expect(response.status).toBe(404);
		expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
			where:{id:'document-1',userId:'user-1'},
		}));
		expect(mocks.createPrivateSignedUrl).not.toHaveBeenCalled();
	});

	it('replaces the owner’s document and removes the old object after the database update',async()=>{
		const response=await replaceDocument(documentRequest(
			'https://btradecapital.test/api/documents/document-1','PATCH',pdfForm(),
		),{params:Promise.resolve({id:'document-1'})});

		expect(response.status).toBe(200);
		expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
			where:{id:'document-1',userId:'user-1',storageKey:oldKey},
			data:expect.objectContaining({storageKey:newKey,filename:'certificate.pdf'}),
		}));
		expect(mocks.deletePrivateObject).toHaveBeenCalledWith('companyDocument','user-1',oldKey);
	});

	it('deletes only a document owned by the authenticated user',async()=>{
		mocks.findFirst.mockResolvedValue(null);
		const response=await deleteDocument(documentRequest(
			'https://btradecapital.test/api/documents/document-1','DELETE',
		),{params:Promise.resolve({id:'document-1'})});

		expect(response.status).toBe(404);
		expect(mocks.delete).not.toHaveBeenCalled();
		expect(mocks.deletePrivateObject).not.toHaveBeenCalled();
	});

	it('removes an owned document and its private Storage object',async()=>{
		const response=await deleteDocument(documentRequest(
			'https://btradecapital.test/api/documents/document-1','DELETE',
		),{params:Promise.resolve({id:'document-1'})});

		expect(response.status).toBe(200);
		expect(mocks.delete).toHaveBeenCalledWith({where:{id:'document-1'}});
		expect(mocks.deletePrivateObject).toHaveBeenCalledWith('companyDocument','user-1',oldKey);
	});

	it('audits and signs company-document access for an authorized administrator',async()=>{
		const response=await getCompanyDocument(documentRequest(
			'https://btradecapital.test/api/admin/storage/documents/document-1','GET',
		),{params:Promise.resolve({id:'document-1'})});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({url:'https://storage.example/signed-document'});
		expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
			where:{id:'document-1',kind:UserStorageDocumentKind.COMPANY},
		}));
		expect(mocks.auditCreate).toHaveBeenCalledWith({data:expect.objectContaining({
			actorId:'admin-1',action:'ADMIN_COMPANY_DOCUMENT_ACCESSED',entityId:'document-1',
		})});
		expect(mocks.createPrivateSignedUrl).toHaveBeenCalledWith('companyDocument','user-1',oldKey,120);
	});

	it('requires administrator authorization before exposing a company document',async()=>{
		mocks.requireAdmin.mockRejectedValue(new Error('FORBIDDEN'));
		const response=await getCompanyDocument(documentRequest(
			'https://btradecapital.test/api/admin/storage/documents/document-1','GET',
		),{params:Promise.resolve({id:'document-1'})});

		expect(response.status).toBe(403);
		expect(mocks.findFirst).not.toHaveBeenCalled();
		expect(mocks.createPrivateSignedUrl).not.toHaveBeenCalled();
	});
});
