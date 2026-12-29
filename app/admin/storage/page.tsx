import {redirect} from 'next/navigation';
import AdminNav from '@/components/AdminNav';
import AdminStorageManagement from '@/components/AdminStorageManagement';
import {requireAdmin} from '@/lib/auth';

export const dynamic='force-dynamic';

export default async function AdminStoragePage(){
	try{await requireAdmin()}catch{redirect('/admin/login')}
	return <><AdminNav/><AdminStorageManagement/></>;
}
