'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { OrderStatusChip, TestMark } from '@/components/incidents/IncidentBits';
import { formatDateTime } from '@/components/monitoring/format';
import { useTechnicians, useWorkOrders } from '@/lib/incidents/client';
import { PRIORITY_LABEL } from '@/lib/incidents/text';
import type { WorkOrderSummary } from '@/lib/incidents/types';
import { useSession } from '@/lib/platform/client';

/** Completed, but the readings are still out of limits: waiting to be taken back by its technician. */
const needsLook = (o: WorkOrderSummary) => o.followUp?.state === 'needs-another-look' && o.status === 'completed';
/** Taken back after "needs another look" and not finished again yet. */
const lookingAgain = (o: WorkOrderSummary) => o.followUp?.state === 'reopened' && o.status !== 'completed' && o.status !== 'cancelled';
const done = (o: WorkOrderSummary) => (o.status === 'completed' || o.status === 'cancelled') && !needsLook(o);

/** Jobs that need another look first; then soonest expected fix; jobs without a time after those; finished jobs last. */
function byUrgency(a: WorkOrderSummary, b: WorkOrderSummary): number {
  return (
    Number(needsLook(b) || lookingAgain(b)) - Number(needsLook(a) || lookingAgain(a)) ||
    Number(done(a)) - Number(done(b)) ||
    (a.eta ?? '9999').localeCompare(b.eta ?? '9999') ||
    b.createdAt.localeCompare(a.createdAt)
  );
}

function TechHome() {
  const { session, can, loading } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const dispatcher = can('workorders.dispatch');
  const viewAs = dispatcher ? params.get('as') : null;
  const orders = useWorkOrders(dispatcher ? viewAs : 'me', !loading && !!session);
  const people = useTechnicians(dispatcher);
  const list = [...(orders.data?.workOrders ?? [])].sort(byUrgency);
  const open = list.filter((o) => !done(o));
  const suffix = viewAs ? `?as=${encodeURIComponent(viewAs)}` : '';

  if (!loading && !session) {
    return <p className="p-6 text-base text-gray-200">Sign in to see your work.</p>;
  }

  return (
    <div data-testid="tech-page" className="relative mx-auto h-full max-w-2xl overflow-y-auto p-4">
      <h1 className="text-2xl font-bold text-white">{dispatcher ? 'Work orders' : 'My work'}</h1>
      <p className="mt-1 text-base text-gray-300">
        {!orders.data ? 'Loading…' : open.length === 0 ? 'Nothing waiting for you right now.' : `${open.length} ${open.length === 1 ? 'job' : 'jobs'} to do.`}
      </p>

      {dispatcher && (
        <label className="mt-4 block text-sm font-medium text-gray-300">
          Showing work for
          <select
            data-testid="tech-view-as"
            value={viewAs ?? ''}
            onChange={(e) => router.replace(e.target.value ? `/tech?as=${encodeURIComponent(e.target.value)}` : '/tech')}
            className="mt-1 block min-h-[48px] w-full rounded-lg border border-gray-600 bg-[#111118] px-3 text-base text-white"
          >
            <option value="">All technicians</option>
            {(people.data?.technicians ?? []).map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
          <span className="mt-1 block text-xs font-normal text-gray-500">You send work orders, so you can look at any technician’s list. A technician sees only their own.</span>
        </label>
      )}

      {orders.error && <p role="alert" className="mt-4 rounded-lg border border-orange-500/50 bg-orange-500/10 p-3 text-base text-orange-100">Could not load the work orders. {orders.data ? 'Showing the last list.' : ''}</p>}

      <ul data-testid="tech-workorders" data-count={list.length} className="mt-4 space-y-3">
        {list.map((o) => (
          <li key={o.id}>
            <Link
              href={`/tech/${encodeURIComponent(o.id)}${suffix}`}
              data-testid="tech-workorder"
              data-workorder-id={o.id}
              data-status={o.status}
              data-follow-up={needsLook(o) || lookingAgain(o) ? o.followUp!.state : undefined}
              className={`block rounded-xl border-2 p-4 focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-400 ${
                needsLook(o) || lookingAgain(o) ? 'border-amber-500/70 bg-amber-500/10 active:bg-amber-500/15' : done(o) ? 'border-gray-800 bg-[#111118] opacity-70' : 'border-gray-600 bg-[#16161f] active:bg-[#1d1d28]'
              }`}
            >
              {(needsLook(o) || lookingAgain(o)) && (
                <span data-testid="tech-needs-look" className="mb-2 flex items-start gap-2 text-base font-bold leading-snug text-amber-200">
                  <svg className="mt-0.5 h-5 w-5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3 2.5 20h19L12 3Z" />
                    <path d="M12 10v4.5M12 17.5v.2" />
                  </svg>
                  Needs another look — readings still out of limits
                </span>
              )}
              <span className="flex flex-wrap items-center gap-2">
                <OrderStatusChip status={o.status} large />
                <span className="text-sm font-semibold text-gray-200">{PRIORITY_LABEL[o.priority]} priority</span>
                {o.test && <TestMark detail={`work order in ${o.systemLabel}, the stand-in maintenance system`} className="h-4 w-4" />}
              </span>
              <span className="mt-2 block text-lg font-semibold leading-snug text-white">{o.title}</span>
              {o.location && (
                <span data-testid="tech-job-location" className="mt-1 block text-base font-medium text-sky-200">
                  {o.location.name}
                  {o.location.address && <span className="font-normal text-gray-400"> · {o.location.address}</span>}
                </span>
              )}
              {(needsLook(o) || lookingAgain(o)) && o.followUp?.reading && (
                <span className="mt-1 block text-base font-semibold text-white">{o.followUp.reading}</span>
              )}
              <span className="mt-1 block text-base text-gray-300">
                {needsLook(o) ? `Completed ${formatDateTime(o.followUp!.completedAt)} — open it to take another look` : o.eta ? `Fix expected ${formatDateTime(o.eta)}` : done(o) ? `Finished ${formatDateTime(o.completedAt ?? o.updatedAt)}` : 'No expected fix time set yet'}
              </span>
              {dispatcher && o.assignee && <span className="mt-1 block text-sm text-gray-400">{o.assignee.name}</span>}
            </Link>
          </li>
        ))}
      </ul>

      <p className="mt-6 text-sm text-gray-500">
        Jobs marked with the flask come from Demo Maintenance, a stand-in for your real maintenance system.{' '}
        <Link href="/tech/demo-maintenance" className="font-medium text-blue-300">Open Demo Maintenance</Link>
      </p>
    </div>
  );
}

export default function TechPage() {
  return (
    <Suspense fallback={<p className="p-6 text-base text-gray-400">Loading…</p>}>
      <TechHome />
    </Suspense>
  );
}
