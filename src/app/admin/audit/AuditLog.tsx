'use client';

import { useCallback, useEffect, useState } from 'react';
import { ROLE_LABELS, type AuditEvent } from '@/lib/platform';

const AREAS = [
  { value: '', label: 'Everything' },
  { value: 'session.', label: 'Sign-ins and sign-outs' },
  { value: 'user.', label: 'Users and roles' },
  { value: 'alert.', label: 'Alert actions' },
  { value: 'building.', label: 'Building edits' },
  { value: 'simulator.', label: 'Fault simulator' },
  { value: 'incident.', label: 'Incidents' },
  { value: 'workorder.', label: 'Work orders' },
  { value: 'integration.', label: 'Integrations' },
];

/** Plain words for the actions this module writes; anything else is shown as "area: verb". */
const ACTION_TEXT: Record<string, string> = {
  'session.login': 'Signed in',
  'session.logout': 'Signed out',
  'session.login_failed': 'Failed sign-in',
  'user.create': 'Created a user',
  'user.update': 'Renamed a user',
  'user.role_change': 'Changed a role',
  'user.disable': 'Disabled a user',
  'user.enable': 'Enabled a user',
  'user.password_reset': 'Reset a password',
  'user.password_change': 'Changed own password',
  'user.sessions_revoke': 'Signed a user out everywhere',
  'alert.acknowledge': 'Acknowledged an alert',
  'alert.note': 'Added a note to an alert',
  'alert.resolve': 'Resolved an alert',
  'alert.reopen': 'Reopened an alert',
  'building.create': 'Created a building',
  'building.update': 'Edited a building',
  'building.delete': 'Deleted a building',
  'simulator.start': 'Started a test fault',
  'simulator.stop': 'Stopped a test fault',
};

const describe = (action: string) => ACTION_TEXT[action] ?? action.replace(/_/g, ' ').replace('.', ': ');

function detailText(detail: Record<string, unknown>): string {
  return Object.entries(detail)
    .map(([k, v]) => `${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

const field =
  'mt-1 block min-h-[36px] w-full rounded-md border border-gray-700 bg-[#0a0a0f] px-2 text-sm text-gray-100 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400';

export default function AuditLog() {
  const [area, setArea] = useState('');
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (before: string | null) => {
      setLoading(true);
      setError(null);
      const q = new URLSearchParams();
      if (area) q.set('action', area);
      if (search.trim()) q.set('search', search.trim());
      if (from) q.set('from', new Date(`${from}T00:00:00`).toISOString());
      if (to) q.set('to', new Date(`${to}T23:59:59.999`).toISOString());
      if (before) q.set('before', before);
      try {
        const res = await fetch(`/api/audit?${q}`, { cache: 'no-store', credentials: 'same-origin' });
        const data = (await res.json().catch(() => ({}))) as { events?: AuditEvent[]; nextBefore?: string | null; error?: string };
        if (!res.ok) throw new Error(data.error ?? 'Could not load the audit log');
        setEvents((prev) => (before && prev ? [...prev, ...(data.events ?? [])] : (data.events ?? [])));
        setNextBefore(data.nextBefore ?? null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load the audit log');
      }
      setLoading(false);
    },
    [area, search, from, to],
  );

  // Reload when a filter changes (typing in the search box waits a moment).
  useEffect(() => {
    const t = window.setTimeout(() => void load(null), 250);
    return () => window.clearTimeout(t);
  }, [load]);

  return (
    <div className="mx-auto max-w-5xl space-y-4" data-testid="audit-log">
      <div>
        <h2 className="text-lg font-semibold text-gray-100">Audit log</h2>
        <p className="mt-0.5 text-sm text-gray-400">Every sign-in and every change, with who made it. Newest first. Entries cannot be edited or removed.</p>
      </div>

      <form className="grid gap-3 rounded-lg border border-gray-800 bg-[#111118] p-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => e.preventDefault()}>
        <label className="block text-xs text-gray-400">
          Show
          <select data-testid="audit-area" value={area} onChange={(e) => setArea(e.target.value)} className={field}>
            {AREAS.map((a) => (
              <option key={a.value} value={a.value}>{a.label}</option>
            ))}
          </select>
        </label>
        <label className="block text-xs text-gray-400">
          Search (person, item, detail)
          <input data-testid="audit-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} className={field} />
        </label>
        <label className="block text-xs text-gray-400">
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={field} />
        </label>
        <label className="block text-xs text-gray-400">
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={field} />
        </label>
      </form>

      {error && (
        <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</p>
      )}

      {events && events.length === 0 && !loading && <p data-testid="audit-empty" className="text-sm text-gray-400">Nothing matches these filters.</p>}
      {!events && !error && <p className="text-sm text-gray-400">Loading…</p>}

      {events && events.length > 0 && (
        <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800 bg-[#111118]" data-testid="audit-events">
          {events.map((e) => (
            <li key={e.id} data-testid="audit-event" data-action={e.action} className="grid gap-x-4 gap-y-0.5 px-3 py-2.5 sm:grid-cols-[11rem_1fr]">
              <time dateTime={e.at} className="text-xs tabular-nums text-gray-400">
                {new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}
              </time>
              <div className="min-w-0">
                <p className="text-sm text-gray-100">
                  <span className="font-medium">{describe(e.action)}</span>
                  <span className="text-gray-400">
                    {' '}— {e.actorLabel}
                    {e.actorRole ? ` (${ROLE_LABELS[e.actorRole]})` : ''}
                  </span>
                </p>
                <p className="break-words text-xs text-gray-400">
                  {e.targetType}
                  {e.targetId ? ` ${e.targetId}` : ''}
                  {e.buildingId ? ` · building ${e.buildingId}` : ''}
                  {Object.keys(e.detail).length > 0 ? ` · ${detailText(e.detail)}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {nextBefore && (
        <button
          type="button"
          disabled={loading}
          onClick={() => void load(nextBefore)}
          className="inline-flex min-h-[40px] items-center rounded-md border border-gray-700 px-4 text-sm font-medium text-gray-200 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Show older entries'}
        </button>
      )}
    </div>
  );
}
