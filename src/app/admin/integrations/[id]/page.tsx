import { cookies } from 'next/headers';
import { hasPermission } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import Denied from '../Denied';
import PointsAdmin from '../PointsAdmin';

// Admin → Integrations → one integration: the points it has delivered and their mapping to twin sensors.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession(await cookies());
  if (!hasPermission(session, 'integrations.manage')) return <Denied />;
  return <PointsAdmin id={(await params).id} />;
}
