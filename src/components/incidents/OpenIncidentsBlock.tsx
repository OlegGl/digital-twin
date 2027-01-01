'use client';

import Link from 'next/link';
import { useIncidents } from '@/lib/incidents/client';
import { useSession } from '@/lib/platform/client';
import { IncidentCard } from './IncidentBits';

/** Dashboard: how many problems are being worked, and the worst three. Hidden while there are none. */
export default function OpenIncidentsBlock({ buildingId, refreshKey, now }: { buildingId: string; refreshKey: string; now: number }) {
  const { data } = useIncidents(buildingId, refreshKey);
  const { can } = useSession();
  const open = (data?.incidents ?? []).filter((i) => i.status !== 'resolved' && i.status !== 'closed');
  if (open.length === 0) return null;
  return (
    <section data-testid="dashboard-incidents" data-count={open.length} aria-label="Open incidents" className="mb-6">
      <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
        Open incidents
        <span className="rounded-full bg-white/10 px-1.5 text-[11px] font-semibold tabular-nums normal-case text-gray-200">{open.length}</span>
        <span className="font-normal normal-case tracking-normal text-gray-600">· related alarms grouped into one problem</span>
        <Link href="/alerts" className="ml-auto text-[11px] font-medium normal-case tracking-normal text-blue-300 hover:text-blue-200">
          All incidents
        </Link>
      </h2>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        {open.slice(0, 3).map((i) => (
          <IncidentCard key={i.id} incident={i} now={now} showMoney={can('financials.view')} />
        ))}
      </div>
    </section>
  );
}
