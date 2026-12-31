import { cookies } from 'next/headers';
import { hasPermission, type Action } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import NoAccess from './NoAccess';

/**
 * Server-side guard for a page or layout: renders `children` when the
 * signed-in user holds `action`, the "No access" page otherwise.
 *
 *   export default function Layout({ children }) {
 *     return <RequirePermission action="buildings.edit" what="the building editor">{children}</RequirePermission>;
 *   }
 */
export default async function RequirePermission({ action, what, children }: { action: Action; what: string; children: React.ReactNode }) {
  const session = await getSession(await cookies());
  if (!hasPermission(session, action)) return <NoAccess what={what} role={session?.user.role} />;
  return <>{children}</>;
}
