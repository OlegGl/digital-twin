import { cookies } from 'next/headers';
import { can } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import CostsAdmin from './CostsAdmin';

/**
 * Admin → Costs & tariffs: the utility tariffs and the cost assumptions every
 * dollar estimate rests on. Editing needs `costs.edit`; the API checks again.
 */
export default async function Page() {
  const session = await getSession(await cookies());
  if (!can(session?.user.role, 'costs.edit')) {
    return (
      <div data-testid="admin-costs-denied" className="rounded-lg border border-gray-800 bg-[#111118] p-6 text-sm text-gray-400">
        Your account cannot edit tariffs and cost assumptions.
      </div>
    );
  }
  return <CostsAdmin />;
}
