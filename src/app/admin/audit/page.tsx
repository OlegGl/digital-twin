import { cookies } from 'next/headers';
import NoAccess from '@/components/auth/NoAccess';
import { hasPermission } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import AuditLog from './AuditLog';

// Admin → Audit log: who did what, and when. Needs `audit.view`.
export default async function AuditPage() {
  const session = await getSession(await cookies());
  if (!session || !hasPermission(session, 'audit.view')) return <NoAccess what="the audit log" role={session?.user.role} />;
  return <AuditLog />;
}
