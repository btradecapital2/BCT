import {redirect} from 'next/navigation';
import Nav from '@/components/Nav';
import UserStorageDocuments from '@/components/UserStorageDocuments';
import {requireUser} from '@/lib/auth';

export const dynamic='force-dynamic';

export default async function DocumentsPage(){
	try{await requireUser()}catch{redirect('/login?callbackUrl=%2Fdocuments')}
	return <><Nav/><main className="account-page">
		<header className="account-heading"><div><span className="account-kicker">PRIVATE FILES</span><h1>Documents</h1><p>Manage your personal records, company verification files, and agreements.</p></div></header>
		<UserStorageDocuments/>
	</main></>;
}
