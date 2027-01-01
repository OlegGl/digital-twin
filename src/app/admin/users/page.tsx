import { cookies } from 'next/headers';
import NoAccess from '@/components/auth/NoAccess';
import { hasPermission } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import UsersAdmin from './UsersAdmin';

// Admin → Users: who can sign in, their roles and status. Needs `users.manage`.
export default async function UsersPage() {
  const session = await getSession(await cookies());
  if (!session || !hasPermission(session, 'users.manage')) return <NoAccess what="user management" role={session?.user.role} />;
  return <UsersAdmin currentUserId={session.user.id} />;
}
