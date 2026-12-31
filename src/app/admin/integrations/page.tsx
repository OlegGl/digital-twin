import { cookies } from 'next/headers';
import { hasPermission } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import Denied from './Denied';
import IntegrationsAdmin from './IntegrationsAdmin';

// Admin → Integrations. The page checks the permission; every API route it calls checks it again.
export default async function Page() {
  const session = await getSession(await cookies());
  if (!hasPermission(session, 'integrations.manage')) return <Denied />;
  return <IntegrationsAdmin />;
}
