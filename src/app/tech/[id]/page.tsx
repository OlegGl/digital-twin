'use client';

import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { OrderStatusChip, TestMark } from '@/components/incidents/IncidentBits';
import { formatClock, formatDateTime, formatValue, statusClasses, statusLabel, type LiveStatus } from '@/components/monitoring/format';
import { incidentSceneHref, postJobAction, useJob } from '@/lib/incidents/client';
import type { TechJob } from '@/lib/incidents/job';
import { PRIORITY_LABEL } from '@/lib/incidents/text';
import type { TechAction } from '@/lib/maintenance/serviceCore';
import { useAlerts, useBuilding } from '@/lib/monitoring/client';

const shape = 'flex min-h-[56px] items-center justify-center rounded-xl px-4 text-lg font-bold focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-300 disabled:cursor-not-allowed disabled:opacity-50';
const big = `${shape} w-full`;
const primary = `${big} bg-blue-600 text-white active:bg-blue-700`;
const go = `${big} bg-green-600 text-white active:bg-green-700`;
const plainLook = 'border-2 border-gray-500 bg-[#16161f] text-white active:bg-[#22222e]';
const plain = `${big} ${plainLook}`;
/** A button as wide as its label (beside an input). */
const plainInline = `${shape} flex-none ${plainLook}`;

/**
 * After a press is answered the buttons rearrange (the job has a new status).
 * For this long they stay disabled, so that a second tap — a double tap, or a
 * tap repeated because the first seemed to do nothing — cannot land on
 * whichever button has moved under the finger.
 */
const SETTLE_MS = 900;
const input = 'block min-h-[52px] w-full rounded-xl border-2 border-gray-600 bg-[#0a0a0f] px-3 text-lg text-white placeholder:text-gray-500 focus:border-blue-400 focus:outline-none';

function Block({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} className="rounded-xl border border-gray-700 bg-[#111118] p-4">
      <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-gray-400">{title}</h2>
      {children}
    </section>
  );
}

/** A value for <input type="datetime-local"> in the reader's own time zone. */
function localInputValue(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/** Which building the job is at — the first thing to know when the jobs span several locations. */
function Location({ buildingId }: { buildingId: string }) {
  const building = useBuilding(buildingId);
  if (!building) return null;
  return (
    <p data-testid="tech-location" className="mb-1 text-base font-medium text-sky-200">
      {building.name}
      {building.address && <span className="font-normal text-gray-400"> · {building.address}</span>}
    </p>
  );
}

function Readings({ job }: { job: NonNullable<TechJob['incident']> }) {
  const alerts = useAlerts(job.buildingId);
  const building = useBuilding(job.buildingId);
  const sensors = new Map((building?.floors ?? []).flatMap((f) => f.sensors.map((s) => [s.id, s] as const)));
  if (job.points.length === 0) return null;
  return (
    <Block title="Readings right now" testId="tech-readings">
      <ul className="space-y-3">
        {job.points.map((p) => {
          const unit = p.unit || sensors.get(p.sensorId)?.unit || '';
          const value = alerts.data?.latestValues?.[p.sensorId];
          const status: LiveStatus = alerts.data?.sensorStatus[p.sensorId] ?? 'normal';
          const alert = alerts.data?.alerts.find((a) => a.id === p.alertId);
          return (
            <li key={p.sensorId} data-testid="tech-reading" data-sensor-id={p.sensorId} data-status={alerts.data ? status : 'unknown'}>
              <div className="text-base font-semibold text-white">{p.sensorName}</div>
              {p.where && <div className="text-sm text-gray-400">{p.where}</div>}
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="text-2xl font-bold tabular-nums text-white">{alerts.data ? formatValue(value, unit) : '…'}</span>
                {alerts.data && <span className={`rounded-md px-2 py-1 text-sm font-bold ${statusClasses(status)}`}>{statusLabel(status)}</span>}
              </div>
              {alert?.threshold && <div className="mt-0.5 text-sm text-gray-300">{alert.threshold.label}</div>}
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-sm text-gray-400">
        {alerts.updatedAt ? `Read at ${formatClock(alerts.updatedAt)}. Refreshes every 10 seconds.` : alerts.error ? 'Readings are unavailable right now.' : 'Loading the readings…'}
      </p>
      {job.simulated && (
        <p className="mt-2 flex items-start gap-2 text-sm text-gray-400">
          <TestMark detail="simulated fault" className="mt-0.5 h-4 w-4" />
          This job comes from a simulated fault (test data). The fault shows in these readings only in the browser where the simulation is running.
        </p>
      )}
    </Block>
  );
}

function JobPage() {
  const { id } = useParams<{ id: string }>();
  const viewAs = useSearchParams().get('as');
  const loaded = useJob(id);
  const [fresh, setFresh] = useState<TechJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [hours, setHours] = useState('');
  const [etaOpen, setEtaOpen] = useState(false);
  const [etaValue, setEtaValue] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (settleTimer.current && clearTimeout(settleTimer.current)), []);

  // The answer to the last button press wins over an older poll.
  const polled = loaded.data?.job ?? null;
  const job = fresh && (!polled || fresh.workOrder.updatedAt >= polled.workOrder.updatedAt) ? fresh : polled;
  const back = `/tech${viewAs ? `?as=${encodeURIComponent(viewAs)}` : ''}`;

  if (!job) {
    return (
      <div className="mx-auto max-w-2xl p-4">
        <Link href={back} className="text-base font-semibold text-blue-300">← My work</Link>
        <p className="mt-6 text-lg text-gray-200">{loaded.loading ? 'Loading the job…' : 'This job could not be found.'}</p>
      </div>
    );
  }

  const o = job.workOrder;
  const finished = o.status === 'completed' || o.status === 'cancelled';
  const followUp = o.followUp ?? null;
  /** Completed, but the readings are still out of limits: the job is waiting to be taken back. */
  const needsLook = followUp?.state === 'needs-another-look' && o.status === 'completed';
  /** Taken back and being worked again. */
  const lookingAgain = followUp?.state === 'reopened' && !finished;
  const wait = busy || settling;
  const act = async (action: TechAction, done: string) => {
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      const { job: next } = await postJobAction(o.id, action);
      setFresh(next);
      setSaid(done);
      setSettling(true);
      if (settleTimer.current) clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(() => setSettling(false), SETTLE_MS);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not go through. Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const setEta = async (ms: number) => {
    if (await act({ type: 'eta', eta: new Date(ms).toISOString() }, 'Expected fix time saved.')) setEtaOpen(false);
  };

  return (
    <div data-testid="tech-workorder" data-workorder-id={o.id} data-status={o.status} className="relative mx-auto h-full max-w-2xl space-y-4 overflow-y-auto p-4 pb-16">
      <Link href={back} data-testid="tech-back" className="inline-flex min-h-[44px] items-center text-base font-semibold text-blue-300">← My work</Link>

      <header>
        <div className="flex flex-wrap items-center gap-2">
          <OrderStatusChip status={o.status} large />
          <span className="text-base font-semibold text-gray-200">{PRIORITY_LABEL[o.priority]} priority</span>
        </div>
        <h1 className="mt-2 text-2xl font-bold leading-tight text-white">{o.title}</h1>
        <p data-testid="tech-eta" className="mt-1 text-lg text-gray-200">
          {o.eta ? `Fix expected ${formatDateTime(o.eta)}` : finished ? '' : 'No expected fix time set yet'}
        </p>
        {o.assignee && <p className="text-base text-gray-400">Assigned to {o.assignee.name}</p>}
      </header>

      {job.system.test && (
        <p data-testid="tech-test-banner" className="flex items-start gap-2 rounded-xl border border-dashed border-violet-500/50 bg-violet-500/5 p-3 text-sm text-violet-100">
          <TestMark detail={`${job.system.label} stands in for your real maintenance system`} className="mt-0.5 h-4 w-4" />
          <span>
            This work order is held in {job.system.label}, a stand-in for your real maintenance system. It is test data.
            {o.externalUrl && (
              <>
                {' '}
                <Link href={o.externalUrl} className="font-semibold underline">Open it in {job.system.label}</Link>
              </>
            )}
          </span>
        </p>
      )}

      {error && <p role="alert" className="rounded-xl border-2 border-red-500/60 bg-red-500/10 p-3 text-lg font-semibold text-red-200">{error}</p>}
      {said && !error && <p role="status" data-testid="tech-saved" className="rounded-xl border-2 border-green-500/50 bg-green-500/10 p-3 text-lg font-semibold text-green-200">✓ {said}</p>}

      {(needsLook || lookingAgain) && followUp && (
        <section
          data-testid="tech-needs-look"
          data-state={followUp.state}
          role={needsLook ? 'alert' : 'status'}
          className="rounded-xl border-2 border-amber-500/70 bg-amber-500/10 p-4 text-amber-100"
        >
          <h2 className="flex items-start gap-2 text-xl font-bold leading-snug text-amber-100">
            <svg className="mt-1 h-6 w-6 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3 2.5 20h19L12 3Z" />
              <path d="M12 10v4.5M12 17.5v.2" />
            </svg>
            Needs another look — readings still out of limits
          </h2>
          <p className="mt-2 text-base leading-relaxed">
            {needsLook
              ? `You completed this job ${formatDateTime(followUp.completedAt)}, but the readings have not returned inside limits.`
              : `Reopened ${followUp.reopenedAt ? formatDateTime(followUp.reopenedAt) : ''}${followUp.reopenedBy ? ` by ${followUp.reopenedBy}` : ''}: the readings were still out of limits after the first fix.`}
          </p>
          {followUp.reading && (
            <p data-testid="tech-needs-look-reading" className="mt-2 text-lg font-semibold text-white">
              {followUp.reading}
              <span className="block text-sm font-normal text-amber-100/80">as read {formatDateTime(followUp.at)} — the current values are under “Readings right now” below</span>
            </p>
          )}
          {needsLook && job.canUpdate && (
            <button type="button" data-testid="tech-reopen" disabled={wait} onClick={() => void act({ type: 'reopen' }, 'Job reopened. It is in progress again.')} className={`${primary} mt-4`}>
              Take another look — reopen this job
            </button>
          )}
        </section>
      )}

      {job.canUpdate && !finished && (
        <Block title="What do you want to do?" testId="tech-actions">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {o.status === 'requested' && (
              <button type="button" data-testid="tech-accept" disabled={wait} onClick={() => void act({ type: 'accept' }, 'Job accepted.')} className={primary}>Accept job</button>
            )}
            {(o.status === 'assigned' || o.status === 'requested') && (
              <button type="button" data-testid="tech-start" disabled={wait} onClick={() => void act({ type: 'start' }, 'Work started.')} className={o.status === 'assigned' ? primary : plain}>Start work</button>
            )}
            {o.status === 'on_hold' && (
              <button type="button" data-testid="tech-start" disabled={wait} onClick={() => void act({ type: 'start' }, 'Work resumed.')} className={primary}>Resume work</button>
            )}
            {(o.status === 'assigned' || o.status === 'in_progress') && (
              <button type="button" data-testid="tech-hold" disabled={wait} onClick={() => void act({ type: 'hold' }, 'Job put on hold.')} className={plain}>Put on hold</button>
            )}
            <button type="button" data-testid="tech-eta-open" aria-expanded={etaOpen} disabled={wait} onClick={() => { setEtaOpen((v) => !v); setEtaValue(localInputValue(o.eta ? Date.parse(o.eta) : Date.now() + 3_600_000)); }} className={plain}>
              {o.eta ? 'Change expected fix time' : 'Set expected fix time'}
            </button>
          </div>
          {etaOpen && (
            <div data-testid="tech-eta-form" className="mt-4 space-y-3 rounded-xl border border-gray-700 p-3">
              <p className="text-base font-semibold text-white">When do you expect it to be fixed?</p>
              <div className="grid grid-cols-2 gap-2">
                {[
                  ['In 30 minutes', 30],
                  ['In 1 hour', 60],
                  ['In 2 hours', 120],
                  ['In 4 hours', 240],
                ].map(([label, minutes]) => (
                  <button key={label} type="button" data-testid={`tech-eta-${minutes}`} disabled={wait} onClick={() => void setEta(Date.now() + Number(minutes) * 60_000)} className={`${plain} min-h-[52px] text-base`}>
                    {label}
                  </button>
                ))}
              </div>
              <label className="block text-base text-gray-300">
                Or pick a time
                <input type="datetime-local" data-testid="tech-eta-input" value={etaValue} onChange={(e) => setEtaValue(e.target.value)} className={`${input} mt-1`} />
              </label>
              <button type="button" data-testid="tech-eta-save" disabled={wait || !etaValue || Number.isNaN(new Date(etaValue).getTime())} onClick={() => void setEta(new Date(etaValue).getTime())} className={primary}>Save time</button>
            </div>
          )}
          {/* Completing is final, so it has a place of its own: never where "Start" or "Resume" was a moment ago. */}
          {o.status === 'in_progress' && (
            <div className="mt-4 border-t border-gray-700 pt-4">
              <button type="button" data-testid="tech-complete" disabled={wait} onClick={() => void act({ type: 'complete' }, 'Job completed. The system now checks that the readings return to normal.')} className={go}>Complete — it is fixed</button>
              <p className="mt-2 text-sm text-gray-400">Press this only when the work is done. The system then checks that the readings return to normal.</p>
            </div>
          )}
        </Block>
      )}

      {finished && !needsLook && (
        <p data-testid="tech-finished" className="rounded-xl border-2 border-green-500/50 bg-green-500/10 p-4 text-lg font-semibold text-green-200">
          {o.status === 'completed' ? `✓ Completed ${formatDateTime(o.completedAt ?? o.updatedAt)}. Thank you — the system checks the readings from here.` : 'This job was cancelled.'}
        </p>
      )}
      {!job.canUpdate && !finished && <p className="rounded-xl border border-gray-700 p-3 text-base text-gray-300">This job is assigned to someone else. You can read it but not change it.</p>}

      <Block title="What is wrong" testId="tech-what">
        {job.incident && job.incident.title !== o.title && <p className="text-lg font-semibold text-white">{job.incident.title}</p>}
        <p className="whitespace-pre-wrap text-base leading-relaxed text-gray-100">{o.description || 'No description was given.'}</p>
      </Block>

      <Block title="Where" testId="tech-where">
        <Location buildingId={o.buildingId} />
        {job.incident && (
          <>
            <p className="text-lg font-semibold text-white">{job.incident.where || 'See the description'}</p>
            <Link href={incidentSceneHref(job.incident.id)} data-testid="tech-view-3d" className={`${plain} mt-3`}>See it in the 3D view</Link>
          </>
        )}
      </Block>

      {job.incident && <Readings job={job.incident} />}

      {job.incident && job.incident.steps.length > 0 && (
        <Block title="Steps" testId="tech-steps">
          <ol className="list-decimal space-y-2 pl-6 text-base leading-relaxed text-gray-100">
            {job.incident.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </Block>
      )}

      <Block title="Notes" testId="tech-notes">
        {o.notes.length === 0 ? (
          <p className="text-base text-gray-400">No notes yet.</p>
        ) : (
          <ul className="space-y-3">
            {o.notes.map((n) => (
              <li key={n.id} data-testid="tech-note">
                <div className="text-sm text-gray-400">{n.author} · {formatDateTime(n.createdAt)}</div>
                <div className="whitespace-pre-wrap text-base text-gray-100">{n.body}</div>
              </li>
            ))}
          </ul>
        )}
        {job.canUpdate && !finished && (
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const body = note.trim();
              if (body) void act({ type: 'note', body }, 'Note added.').then((ok) => ok && setNote(''));
            }}
          >
            <label className="block text-base font-semibold text-gray-200">
              Add a note
              <textarea data-testid="tech-note-input" value={note} maxLength={2000} rows={3} onChange={(e) => setNote(e.target.value)} placeholder="What did you find? What did you do?" className={`${input} mt-1 py-3`} />
            </label>
            <button type="submit" data-testid="tech-note-submit" disabled={busy || !note.trim()} className={primary}>Add note</button>
          </form>
        )}
      </Block>

      {job.canUpdate && !finished && (
        <Block title="Time and photos" testId="tech-extras">
          <form
            data-testid="tech-hours-form"
            onSubmit={(e) => {
              e.preventDefault();
              const value = Number(hours);
              if (value > 0 && value <= 24) void act({ type: 'hours', hours: value }, 'Time logged.').then((ok) => ok && setHours(''));
            }}
          >
            {/* The label on a line of its own; then the number and a button as wide as its word. */}
            <label htmlFor="tech-hours" className="block text-base font-semibold text-gray-200">Hours worked</label>
            <div className="mt-1 flex items-stretch gap-3">
              <input id="tech-hours" type="number" inputMode="decimal" min="0.25" max="24" step="0.25" data-testid="tech-hours-input" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="e.g. 1.5" className={`${input} min-w-0 flex-1`} />
              <button type="submit" data-testid="tech-hours-submit" disabled={busy || !(Number(hours) > 0 && Number(hours) <= 24)} className={`${plainInline} min-w-[6rem] px-6`}>Log</button>
            </div>
          </form>
          <p className="mt-2 text-base text-gray-300">Logged so far: {o.labourHours != null ? `${o.labourHours} h` : 'nothing yet'}</p>

          {/* `relative`: keeps the visually hidden file input inside the button instead of far down the document. */}
          <label className={`${plain} relative mt-4 cursor-pointer`}>
            Attach a photo
            <input
              type="file"
              accept="image/*"
              data-testid="tech-photo-input"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                // Only the photo's details are sent — never the file itself.
                if (file) void act({ type: 'photo', name: file.name, contentType: file.type || 'application/octet-stream', sizeBytes: file.size }, 'Photo details recorded.');
              }}
            />
          </label>
          <p className="mt-2 text-sm text-gray-400">
            In this demo only the photo’s name, type and size are recorded. The picture itself is not uploaded or stored.
          </p>
          {o.attachments.length > 0 && (
            <ul data-testid="tech-photos" className="mt-2 space-y-1 text-base text-gray-200">
              {o.attachments.map((a) => (
                <li key={a.id}>{a.name}{a.sizeBytes != null ? ` · ${Math.max(1, Math.round(a.sizeBytes / 1024))} KB` : ''}</li>
              ))}
            </ul>
          )}
        </Block>
      )}
    </div>
  );
}

export default function TechJobPage() {
  return (
    <Suspense fallback={<p className="p-6 text-base text-gray-400">Loading…</p>}>
      <JobPage />
    </Suspense>
  );
}
