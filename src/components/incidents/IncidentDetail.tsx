'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import CostEstimate from '@/components/costing/CostEstimate';
import { AlertRow, SeverityIcon } from '@/components/monitoring/AlertBits';
import AlertChart from '@/components/monitoring/AlertChart';
import { SEVERITY_META, alertHref, formatAgo, formatClock, formatDateTime } from '@/components/monitoring/format';
import { incidentSceneHref, patchIncident } from '@/lib/incidents/client';
import { PRIORITY_LABEL, placeText, renderTimes } from '@/lib/incidents/text';
import type { IncidentDetailView } from '@/lib/incidents/types';
import type { UseAlerts } from '@/lib/monitoring/client';
import { INCIDENT_TRANSITIONS, formatMoney, type IncidentStatus } from '@/lib/platform';
import { useSession } from '@/lib/platform/client';
import DispatchForm from './DispatchForm';
import { IncidentStatusChip, OrderStatusChip, TestMark, VerificationLine, describeScope } from './IncidentBits';

interface Props {
  incident: IncidentDetailView;
  alerts: UseAlerts;
  now: number;
  refreshKey: string;
  onBack: () => void;
  onChanged: () => Promise<void> | void;
}

const ACTION_LABEL: Partial<Record<IncidentStatus, string>> = { investigating: 'Start investigating', resolved: 'Mark resolved', closed: 'Close incident', open: 'Reopen' };
const button = 'inline-flex min-h-[40px] items-center rounded-md border border-gray-600 px-3 text-sm font-medium text-gray-100 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';

function Section({ title, children, testId, aside, workOrderId }: { title: string; children: ReactNode; testId?: string; aside?: ReactNode; workOrderId?: string }) {
  return (
    <section data-testid={testId} data-workorder-id={workOrderId} className="rounded-lg border border-gray-800 bg-[#111118] p-4">
      <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-gray-500">
        {title}
        {aside}
      </h3>
      {children}
    </section>
  );
}

const TIMELINE_LABEL: Record<IncidentDetailView['timeline'][number]['kind'], string> = {
  alert: 'Alarm', status: 'Incident', note: 'Note', workorder: 'Work order', 'technician-note': 'Technician note',
};

export default function IncidentDetail({ incident, alerts, now, refreshKey, onBack, onChanged }: Props) {
  const { can } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);

  const m = SEVERITY_META[incident.severity];
  const order = incident.workOrder;
  const orderActive = !!order && order.status !== 'completed' && order.status !== 'cancelled';
  const open = incident.status !== 'resolved' && incident.status !== 'closed';
  const manage = can('incidents.manage') && !incident.readOnly;
  const present = incident.activeAlertCount > 0;
  const listed = new Map((alerts.data?.alerts ?? []).map((a) => [a.id, a]));
  const primaryAlert = incident.primaryAlertId ? listed.get(incident.primaryAlertId) : undefined;

  // Status changes a person may make: not the ones that follow the work order, and "resolved" only once the alarms have cleared.
  const moves = INCIDENT_TRANSITIONS[incident.status].filter((to) => {
    if (to === 'dispatched' || to === 'in_progress') return false;
    if (to === 'resolved') return !present;
    if (to === 'investigating') return !orderActive;
    return true;
  });

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work — nothing was changed');
    } finally {
      setBusy(false);
    }
  };
  const addNote = (e: FormEvent) => {
    e.preventDefault();
    const text = note.trim();
    if (!text) return;
    void run(async () => {
      await patchIncident(incident.id, { note: text });
      setNote('');
    });
  };
  const rename = (e: FormEvent) => {
    e.preventDefault();
    const title = (renaming ?? '').trim();
    if (!title) return;
    void run(async () => {
      await patchIncident(incident.id, { title });
      setRenaming(null);
    });
  };

  const sources = incident.equipment.filter((e) => e.role === 'source');
  const dependents = incident.equipment.filter((e) => e.role === 'dependent');
  const floors = incident.affectedFloors.map((f) => f.name).join(', ');

  return (
    <article data-testid="incident-detail" data-incident-id={incident.id} data-status={incident.status} className="space-y-3">
      <header className="rounded-lg border border-gray-800 bg-[#111118] p-4">
        <button type="button" data-testid="incident-back" onClick={onBack} className="mb-2 inline-flex min-h-[32px] items-center gap-1 text-xs font-medium text-blue-300 hover:text-blue-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
          ← Alerts and incidents
        </button>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={`inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide ${m.text}`}>
            <SeverityIcon severity={incident.severity} className="h-4 w-4" />
            {m.label} incident
          </span>
          <IncidentStatusChip status={incident.status} />
          {incident.simulated && (
            <span className="inline-flex items-center gap-1 text-[11px] text-gray-400">
              <TestMark detail="incident raised by a simulated fault" /> from a simulated fault
            </span>
          )}
        </div>
        {renaming === null ? (
          <h2 className="mt-1.5 text-lg font-bold leading-snug text-white">{incident.title}</h2>
        ) : (
          <form onSubmit={rename} className="mt-1.5 flex flex-wrap gap-2">
            <input aria-label="Incident title" data-testid="incident-title-input" value={renaming} maxLength={200} onChange={(e) => setRenaming(e.target.value)} className="min-w-0 flex-1 rounded-md border border-gray-700 bg-[#0a0a0f] px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none" />
            <button type="submit" disabled={busy || !renaming.trim()} className={button}>Save</button>
            <button type="button" onClick={() => setRenaming(null)} className={button}>Cancel</button>
          </form>
        )}
        <p className="mt-1 text-sm text-gray-400">
          {describeScope(incident)}
          {floors ? ` · ${floors}` : ''} · opened {formatAgo(incident.openedAt, now) || formatClock(incident.openedAt)}
        </p>
        {incident.summary && <p className="mt-2 text-sm text-gray-300">{incident.summary}</p>}
        {can('financials.view') && incident.costBreakdown ? (
          <div data-testid="incident-cost" className="mt-3 rounded-md border border-gray-800 p-3">
            <CostEstimate estimate={incident.costBreakdown} canEdit={can('costs.edit')} variant="block" testId="incident-cost-estimate" />
          </div>
        ) : can('financials.view') && incident.costEstimate ? (
          <p data-testid="incident-cost" className="mt-2 text-sm text-gray-200">
            Estimated cost <span className="font-semibold tabular-nums">{formatMoney(incident.costEstimate)}</span>
            <span className="text-xs text-gray-500"> — as last estimated while the fault was present</span>
          </p>
        ) : null}
        {incident.resolution && incident.verification?.state !== 'verified' && (
          <p data-testid="incident-resolution" className="mt-2 text-sm text-green-300">
            {incident.resolution.text} <span className="text-gray-500">({formatDateTime(incident.resolution.at)})</span>
          </p>
        )}
        {incident.verification && <div className="mt-3"><VerificationLine verification={incident.verification} block /></div>}
        {incident.readOnly && (
          <p role="status" className="mt-3 rounded-md border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-xs text-orange-100">
            Incidents cannot be saved right now, so this one cannot be edited and no work order can be sent. It is a live grouping of the current alarms.
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href={incidentSceneHref(incident.id)} data-testid="incident-view-3d" className={`${button} border-blue-500/60 text-blue-200`}>
            View in 3D
          </Link>
          {manage &&
            moves.map((to) => (
              <button key={to} type="button" data-testid={`incident-set-${to}`} disabled={busy} onClick={() => void run(() => patchIncident(incident.id, { status: to }))} className={button}>
                {ACTION_LABEL[to] ?? to}
              </button>
            ))}
          {manage && renaming === null && incident.status !== 'closed' && (
            <button type="button" onClick={() => setRenaming(incident.title)} className={button}>Rename</button>
          )}
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      </header>

      {incident.probableCause && (
        <Section title="Probable cause" testId="incident-cause">
          <p className="text-sm font-medium text-white">{incident.probableCause.title}</p>
          <p className="mt-0.5 text-xs text-gray-400">
            {[incident.probableCause.equipmentName, incident.probableCause.sensorName].filter(Boolean).join(' · ')}
          </p>
          <p className="mt-2 text-sm text-gray-300">{incident.probableCause.reason}</p>
        </Section>
      )}

      {incident.kind === 'proactive' && incident.suggestedAction && (
        <Section title="Suggested action" testId="incident-suggested">
          <p className="text-sm text-gray-200">{incident.suggestedAction}</p>
          {incident.prediction?.breachAt && <p className="mt-1 text-xs text-gray-400">Projected to reach its limit {formatDateTime(incident.prediction.breachAt)} ({incident.prediction.confidence} confidence).</p>}
        </Section>
      )}

      {order && (
        <Section title="Work order" testId="incident-workorder" workOrderId={order.id} aside={order.test ? <TestMark detail={`${order.systemLabel} stands in for your real maintenance system`} /> : undefined}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-200">
            <OrderStatusChip status={order.status} />
            <span className="font-medium">{order.title}</span>
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
            <div><dt className="text-gray-500">Technician</dt><dd data-testid="incident-assignee" className="text-gray-200">{order.assignee?.name ?? 'Not assigned'}</dd></div>
            <div><dt className="text-gray-500">Fix expected</dt><dd data-testid="incident-eta" className="text-gray-200">{order.eta ? formatDateTime(order.eta) : 'Not set yet'}</dd></div>
            <div><dt className="text-gray-500">Priority</dt><dd className="text-gray-200">{PRIORITY_LABEL[order.priority]}</dd></div>
            <div><dt className="text-gray-500">Labour</dt><dd className="text-gray-200">{order.labourHours != null ? `${order.labourHours} h` : '–'}</dd></div>
          </dl>
          {order.followUp && order.followUp.state !== 'cleared' && !(order.followUp.state === 'reopened' && order.status === 'completed') && (
            <p data-testid="incident-follow-up" data-state={order.followUp.state} role="status" className="mt-3 flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
              <svg className="mt-0.5 h-4 w-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3 2.5 20h19L12 3Z" />
                <path d="M12 10v4.5M12 17.5v.2" />
              </svg>
              <span>
                <span className="font-semibold">
                  {order.followUp.state === 'needs-another-look'
                    ? `Needs another look — sent back to ${order.assignee?.name ?? 'the technician'}`
                    : `Needs another look — reopened${order.followUp.reopenedBy ? ` by ${order.followUp.reopenedBy}` : ''}`}
                </span>
                <span className="block text-xs text-amber-100/80">
                  {order.followUp.reading ?? 'Readings still out of limits after the fix'} · as read {formatDateTime(order.followUp.at)}
                </span>
              </span>
            </p>
          )}
          {order.latestNotes.length > 0 && (
            <ul data-testid="incident-workorder-notes" className="mt-3 space-y-1.5 border-t border-gray-800 pt-2">
              {order.latestNotes.map((n) => (
                <li key={`${n.createdAt}${n.body}`} className="text-sm text-gray-200">
                  <span className="text-xs text-gray-500">{n.author} · {formatDateTime(n.createdAt)}</span>
                  <span className="block whitespace-pre-wrap">{n.body}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
            <span>
              {order.externalId} in {order.systemLabel}
              {order.test ? ' — a stand-in for your real maintenance system; its data is test data' : ''}
            </span>
            {order.syncedAt && <span title={new Date(order.syncedAt).toLocaleString()}>updated {formatAgo(order.syncedAt, now) || formatClock(order.syncedAt)}</span>}
            {order.externalUrl && <Link href={order.externalUrl} className="font-medium text-blue-300 hover:text-blue-200">Open in {order.systemLabel}</Link>}
          </p>
        </Section>
      )}

      {can('workorders.dispatch') && !incident.readOnly && open && !orderActive && <DispatchForm incident={incident} onDone={onChanged} />}

      <Section title={`Evidence — ${incident.alerts.length === 1 ? '1 alarm' : `${incident.alerts.length} alarms`}`} testId="incident-evidence">
        {incident.alerts.length === 0 ? (
          <p className="text-sm text-gray-400">No alarm has been raised. This incident was opened from an early warning{incident.prediction ? ` on ${incident.prediction.sensorName}` : ''}.</p>
        ) : (
          <div className="space-y-2">
            {primaryAlert && <AlertChart alert={primaryAlert} refreshKey={refreshKey} />}
            {incident.alerts.map((a) => {
              const live = listed.get(a.alertId);
              return live ? (
                <div key={a.alertId} data-testid="incident-alert" data-alert-id={a.alertId} data-primary={a.isPrimary}>
                  {a.isPrimary && incident.alerts.length > 1 && <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Probable cause</div>}
                  <AlertRow alert={live} now={now} compact />
                </div>
              ) : (
                <div key={a.alertId} data-testid="incident-alert" data-alert-id={a.alertId} data-primary={a.isPrimary} className="rounded-lg border border-gray-800 px-3 py-2 text-sm text-gray-300">
                  <span className="font-medium text-gray-100">{a.title}</span>
                  <span className="block text-xs text-gray-500">
                    {placeText(a.structureName, a.floorName)} · started {formatDateTime(a.startedAt)} · no longer in the alerts list
                  </span>
                </div>
              );
            })}
            {primaryAlert && (
              <Link href={alertHref(primaryAlert.id)} className="inline-block text-xs font-medium text-blue-300 hover:text-blue-200">
                Open the alarm with its full evidence and runbook
              </Link>
            )}
          </div>
        )}
      </Section>

      {incident.equipment.length > 0 && (
        <Section title="Affected equipment" testId="incident-equipment">
          <ul className="space-y-1 text-sm">
            {sources.map((e) => (
              <li key={e.id} data-equipment-id={e.id} className="text-gray-100">
                {e.name} <span className="text-xs text-gray-500">· {placeText(e.structureName, e.floorName)}</span>
              </li>
            ))}
          </ul>
          {dependents.length > 0 && (
            <>
              <p className="mb-1 mt-3 text-xs text-gray-400">Fed by the probable cause, per the twin’s drawing:</p>
              <ul className="space-y-1 text-sm">
                {dependents.map((e) => (
                  <li key={e.id} data-equipment-id={e.id} className="text-gray-200">
                    {e.name} <span className="text-xs text-gray-500">· {placeText(e.structureName, e.floorName)}{e.dependency === 'hard' ? ' · no other feed drawn' : ''}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-gray-600">The drawing is a demo-level sketch, not the building’s single-line diagram.</p>
            </>
          )}
        </Section>
      )}

      {incident.runbook.length > 0 && (
        <Section title="First response" testId="incident-runbook">
          <ol className="list-decimal space-y-1 pl-5 text-sm text-gray-200">
            {incident.runbook.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </Section>
      )}

      <Section title="Timeline" testId="incident-timeline">
        <ol className="space-y-2">
          {incident.timeline.map((t) => (
            <li key={t.id} data-testid="incident-timeline-entry" data-kind={t.kind} className="flex gap-3 text-sm">
              <time dateTime={t.at} title={new Date(t.at).toLocaleString()} className="w-20 flex-none pt-0.5 text-xs tabular-nums text-gray-500">{formatDateTime(t.at)}</time>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                  {TIMELINE_LABEL[t.kind]}
                  {t.actor !== 'system' && <span className="normal-case tracking-normal text-gray-400">· {t.actor}</span>}
                  {t.test && <TestMark detail={t.kind === 'workorder' || t.kind === 'technician-note' ? 'from the stand-in maintenance system' : 'from a simulated fault'} />}
                </span>
                <span className="block whitespace-pre-wrap text-gray-200">{renderTimes(t.text, formatDateTime)}</span>
              </span>
            </li>
          ))}
        </ol>
        {manage && (
          <form onSubmit={addNote} className="mt-3 flex flex-wrap gap-2 border-t border-gray-800 pt-3">
            <input data-testid="incident-note-input" aria-label="Add a note to the incident" placeholder="Add a note…" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} className="min-w-0 flex-1 rounded-md border border-gray-700 bg-[#0a0a0f] px-3 py-2 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-500 focus:outline-none" />
            <button type="submit" data-testid="incident-note-submit" disabled={busy || !note.trim()} className={button}>Add note</button>
          </form>
        )}
      </Section>
    </article>
  );
}
