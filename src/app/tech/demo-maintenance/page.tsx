'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { OrderStatusChip, TestMark } from '@/components/incidents/IncidentBits';
import { formatDateTime } from '@/components/monitoring/format';
import { PRIORITY_LABEL } from '@/lib/incidents/text';
import { MOCK_BANNER, MOCK_LABEL, type MockOrder } from '@/lib/maintenance/mock/system';
import { useSession } from '@/lib/platform/client';

interface Listing {
  workOrders: MockOrder[];
}

/**
 * The mock maintenance system's own screen: what "the other system" holds.
 * Everything here is test data. A change made here reaches the twin the way a
 * real system's would — through the work-order webhook.
 */
function DemoMaintenance() {
  const selectedId = useSearchParams().get('wo');
  const { can } = useSession();
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [cleared, setCleared] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    fetch('/api/maintenance/mock/workorders', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<Listing>) : Promise.reject(new Error(`Demo Maintenance answered ${r.status}`))))
      .then((data) => !stale && (setListing(data), setError(null)))
      .catch((err: unknown) => !stale && setError(err instanceof Error ? err.message : 'Request failed'));
    return () => {
      stale = true;
    };
  }, [tick]);

  const orders = listing?.workOrders ?? [];
  const selected = orders.find((o) => o.id === selectedId) ?? null;
  const post = async (body: Record<string, unknown>) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/maintenance/mock/workorders/${encodeURIComponent(selected.id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `Demo Maintenance answered ${res.status}`);
      setNote('');
      setTick((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  const finishedCount = orders.filter((o) => o.status === 'completed' || o.status === 'cancelled').length;
  /** Administrators only: removes the finished TEST jobs of simulated incidents, here and in the twin's copy. */
  const clearFinished = async () => {
    setBusy(true);
    setError(null);
    setCleared(null);
    try {
      const res = await fetch('/api/maintenance/mock/workorders?finished=1', { method: 'DELETE' });
      const body = (await res.json().catch(() => null)) as { removed?: number; error?: string } | null;
      if (!res.ok) throw new Error(body?.error ?? `Demo Maintenance answered ${res.status}`);
      const n = body?.removed ?? 0;
      setCleared(n === 0 ? 'Nothing to clear: no completed test job of a simulated fault.' : `${n} completed test ${n === 1 ? 'job' : 'jobs'} removed.`);
      setTick((t) => t + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="demo-maintenance" className="relative mx-auto h-full max-w-3xl space-y-4 overflow-y-auto p-4">
      <p data-testid="demo-maintenance-banner" role="note" className="flex items-start gap-2 rounded-lg border border-dashed border-violet-500/60 bg-violet-500/10 p-3 text-sm text-violet-100">
        <TestMark detail="everything on this screen is test data" className="mt-0.5 h-4 w-4" />
        <span>{MOCK_BANNER}</span>
      </p>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h1 className="text-xl font-bold text-white">{MOCK_LABEL}</h1>
        <span className="text-sm text-gray-400">work orders received from the twin</span>
        <Link href="/tech" className="ml-auto text-sm font-medium text-blue-300">Back to work orders</Link>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {can('integrations.manage') && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed border-violet-500/40 bg-violet-500/[0.04] p-3">
          <button
            type="button"
            data-testid="demo-maintenance-clear"
            disabled={busy || finishedCount === 0}
            onClick={() => void clearFinished()}
            title={finishedCount === 0 ? 'No completed or cancelled job to clear' : 'Remove the completed and cancelled test jobs of simulated faults'}
            className="inline-flex min-h-[40px] items-center rounded-md border border-gray-600 px-3 text-sm font-medium text-gray-100 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Clear completed test jobs
          </button>
          <span className="min-w-0 flex-1 text-xs text-gray-400">
            Removes finished jobs that were raised for simulated faults, here and from the technicians’ lists. Open jobs and anything from real alarms stay. Administrators only.
          </span>
          {cleared && <span role="status" data-testid="demo-maintenance-cleared" className="basis-full text-sm text-gray-200">{cleared}</span>}
        </div>
      )}

      {selected && (
        <section data-testid="demo-maintenance-order" data-status={selected.status} className="space-y-3 rounded-lg border border-gray-800 bg-[#111118] p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm text-gray-300">{selected.id}</span>
            <OrderStatusChip status={selected.status} />
            <span className="text-xs text-gray-400">{PRIORITY_LABEL[selected.priority]} priority</span>
          </div>
          <h2 className="text-base font-semibold text-white">{selected.title}</h2>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
            <div><dt className="text-gray-500">Requested by</dt><dd className="text-gray-200">{selected.requestedBy}</dd></div>
            <div><dt className="text-gray-500">Technician</dt><dd className="text-gray-200">{selected.assigneeName ?? '–'}</dd></div>
            <div><dt className="text-gray-500">Fix expected</dt><dd className="text-gray-200">{selected.eta ? formatDateTime(selected.eta) : '–'}</dd></div>
            <div><dt className="text-gray-500">Location</dt><dd className="text-gray-200">{selected.location ?? '–'}</dd></div>
            <div><dt className="text-gray-500">Labour</dt><dd className="text-gray-200">{selected.labourHours != null ? `${selected.labourHours} h` : '–'}</dd></div>
            <div><dt className="text-gray-500">Parts</dt><dd className="text-gray-200">{selected.parts ?? '–'}</dd></div>
          </dl>
          <p className="whitespace-pre-wrap rounded-md bg-black/30 p-3 font-mono text-xs leading-relaxed text-gray-300">{selected.description}</p>
          {selected.attachments.length > 0 && (
            <p className="text-xs text-gray-400">
              Photos (details only — no file storage in this demo): {selected.attachments.map((a) => a.name).join(', ')}
            </p>
          )}
          <ul className="space-y-1.5">
            {selected.notes.map((n) => (
              <li key={n.id} className="text-sm text-gray-200">
                <span className="text-xs text-gray-500">{n.author} · {formatDateTime(n.createdAt)}</span>
                <span className="block whitespace-pre-wrap">{n.body}</span>
              </li>
            ))}
          </ul>
          {can('workorders.update') && selected.status !== 'completed' && selected.status !== 'cancelled' && (
            <form
              className="flex flex-wrap gap-2 border-t border-gray-800 pt-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (note.trim()) void post({ type: 'note', body: note.trim() });
              }}
            >
              <input data-testid="demo-maintenance-note" aria-label="Add a note in Demo Maintenance" placeholder="Add a note here — it is pushed to the twin" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} className="min-w-0 flex-1 rounded-md border border-gray-700 bg-[#0a0a0f] px-3 py-2 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-500 focus:outline-none" />
              <button type="submit" data-testid="demo-maintenance-note-submit" disabled={busy || !note.trim()} className="min-h-[40px] rounded-md border border-gray-600 px-3 text-sm font-medium text-gray-100 hover:bg-white/5 disabled:opacity-50">Add note</button>
            </form>
          )}
          {selected.twinUrl && <a href={selected.twinUrl} className="inline-block text-xs font-medium text-blue-300">Open the incident in the twin</a>}
        </section>
      )}

      <ul data-testid="demo-maintenance-list" className="space-y-2">
        {!listing && !error && <li className="text-sm text-gray-500">Loading…</li>}
        {listing && orders.length === 0 && <li className="text-sm text-gray-500">No work orders have been sent yet. Send one from an incident on the Alerts page.</li>}
        {orders.map((o) => (
          <li key={o.id}>
            <Link href={`/tech/demo-maintenance?wo=${encodeURIComponent(o.id)}`} aria-current={o.id === selectedId ? 'true' : undefined} className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm ${o.id === selectedId ? 'border-blue-500/70 bg-blue-500/10' : 'border-gray-800 bg-[#111118] hover:border-gray-600'}`}>
              <span className="font-mono text-xs text-gray-400">{o.id}</span>
              <OrderStatusChip status={o.status} />
              <span className="min-w-0 flex-1 truncate text-gray-100">{o.title}</span>
              <span className="text-xs text-gray-500">{o.assigneeName ?? 'unassigned'} · {formatDateTime(o.createdAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function DemoMaintenancePage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-gray-400">Loading…</p>}>
      <DemoMaintenance />
    </Suspense>
  );
}
