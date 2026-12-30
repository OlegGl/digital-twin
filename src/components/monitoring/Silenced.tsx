'use client';

import Link from 'next/link';
import type { MouseEvent } from 'react';
import type { Alert, AlertsResponse } from '@/lib/monitoring/types';
import { SeverityIcon } from './AlertBits';
import { alertHref, alertLocation, formatClock, sensorHref } from './format';

/**
 * A fault that is still present although no open alert covers it: its alert was
 * resolved while the fault was active (it is re-raised automatically if the
 * fault persists). While any exists, nothing may claim "all normal".
 */
export interface SilencedFault {
  sensorId: string;
  /** The resolved alert of that sensor, when it is in the list. */
  alert: Alert | null;
}

export function silencedFaults(data: AlertsResponse | null | undefined, open: Alert[]): SilencedFault[] {
  if (!data) return [];
  const covered = new Set(open.filter((a) => a.condition === 'active').map((a) => a.sensorId));
  return Object.keys(data.sensorStatus ?? {})
    .filter((id) => !covered.has(id))
    .map((sensorId) => {
      const candidates = data.alerts.filter((a) => a.sensorId === sensorId && a.workflow === 'resolved');
      const alert = candidates.find((a) => a.condition === 'active') ?? candidates[0] ?? null;
      return { sensorId, alert };
    });
}

/** "re-raises 6:27 PM" for one fault, "re-raise automatically" for several. */
function reraiseText(faults: SilencedFault[]): string {
  const times = faults.map((f) => f.alert?.reraiseAt).filter((t): t is string => !!t);
  if (faults.length === 1 && times.length === 1) return `re-raises ${formatClock(times[0])}`;
  if (times.length > 0) return `next re-raise ${formatClock(times.sort()[0])}`;
  return 're-raised automatically if it persists';
}

/** "1 fault still present — alert resolved, re-raises 6:27 PM" */
export function silencedHeadline(faults: SilencedFault[]): string {
  const n = faults.length;
  return `${n} ${n === 1 ? 'fault' : 'faults'} still present — ${n === 1 ? 'alert' : 'alerts'} resolved, ${reraiseText(faults)}`;
}

/** "1 fault present (resolved — re-raises 6:27 PM)" */
export function silencedChip(faults: SilencedFault[]): string {
  const n = faults.length;
  return `${n} ${n === 1 ? 'fault' : 'faults'} present (resolved — ${reraiseText(faults)})`;
}

/** A row for one such fault, linking to its resolved alert (or to the sensor when the alert is not listed). */
export function SilencedFaultRow({
  fault,
  onSelect,
  className = '',
}: {
  fault: SilencedFault;
  /** When given, a plain click calls this instead of following the link. */
  onSelect?: (fault: SilencedFault) => void;
  className?: string;
}) {
  const a = fault.alert;
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onSelect || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onSelect(fault);
  };
  return (
    <Link
      href={a ? alertHref(a.id) : sensorHref(fault.sensorId)}
      onClick={handleClick}
      data-testid="silenced-fault"
      data-sensor-id={fault.sensorId}
      data-alert-id={a?.id}
      className={`flex items-start gap-3 rounded-lg border border-dashed border-amber-500/70 bg-amber-500/10 px-3 py-2.5 text-left transition-colors hover:bg-amber-500/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${className}`}
    >
      <span className="mt-0.5 flex-shrink-0 text-amber-300">
        <SeverityIcon severity={a?.severity ?? 'warning'} className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[10px] font-semibold uppercase tracking-wide text-amber-200">
          Fault still present · alert resolved
          {a?.reraiseAt ? ` · re-raises ${formatClock(a.reraiseAt)}` : ' · re-raised automatically if it persists'}
        </span>
        <span className="mt-0.5 block text-sm font-medium leading-snug text-white">{a ? a.title : fault.sensorId}</span>
        {a && <span className="mt-0.5 block truncate text-xs text-gray-300">{alertLocation(a)}</span>}
        <span className="mt-1 block text-xs font-medium text-blue-300">
          {a ? 'Open the resolved alert — reopen it or check the runbook →' : 'Show the point →'}
        </span>
      </span>
    </Link>
  );
}
