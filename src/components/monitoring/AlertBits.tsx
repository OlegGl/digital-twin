'use client';

import Link from 'next/link';
import type { MouseEvent } from 'react';
import FaultFocusLink from '@/components/scene/fault/FaultFocusLink';
import type { Alert, AlertCondition, AlertWorkflow, Severity } from '@/lib/monitoring/types';
import {
  SEVERITY_META,
  alertHref,
  alertLocation,
  formatAgo,
  formatClock,
  formatUntil,
  formatValue,
} from './format';

/** Severity is always a shape + a word, never colour alone. */
export function SeverityIcon({ severity, className = 'w-4 h-4' }: { severity: Severity; className?: string }) {
  if (severity === 'critical') {
    return (
      <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path d="M6.2 1.5h7.6L18.5 6.2v7.6l-4.7 4.7H6.2L1.5 13.8V6.2L6.2 1.5zM9 5.5v6h2v-6H9zm0 7.5v2h2v-2H9z" />
      </svg>
    );
  }
  if (severity === 'warning') {
    return (
      <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path d="M10 1.8 19 17.5H1L10 1.8zM9 7.5v5h2v-5H9zm0 6.3v2h2v-2H9z" />
      </svg>
    );
  }
  return (
    <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M10 1.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17zM9 9v6h2V9H9zm0-4v2h2V5H9z" />
    </svg>
  );
}

export function SeverityBadge({
  severity,
  testId,
  size = 'sm',
}: {
  severity: Severity;
  testId?: string;
  size?: 'sm' | 'md';
}) {
  const m = SEVERITY_META[severity];
  return (
    <span
      data-testid={testId}
      data-severity={severity}
      className={`inline-flex items-center gap-1 rounded border font-semibold uppercase tracking-wide ${m.text} ${m.bg} ${m.border} ${
        size === 'md' ? 'px-2 py-1 text-xs' : 'px-1.5 py-0.5 text-[10px]'
      }`}
    >
      <SeverityIcon severity={severity} className={size === 'md' ? 'w-4 h-4' : 'w-3 h-3'} />
      {m.label}
    </span>
  );
}

export function ConditionChip({ condition }: { condition: AlertCondition }) {
  return condition === 'active' ? (
    <span className="inline-flex items-center gap-1 rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-medium text-gray-200">
      <span className="h-1.5 w-1.5 rounded-full bg-red-400 animate-pulse" aria-hidden="true" />
      Active
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded bg-green-500/10 px-1.5 py-0.5 text-[10px] font-medium text-green-300">
      <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path d="M2 6.5 4.8 9 10 3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      Returned to normal
    </span>
  );
}

const WORKFLOW_LABEL: Record<AlertWorkflow, string> = {
  new: 'Unacknowledged',
  acknowledged: 'Acknowledged',
  resolved: 'Resolved',
};

export function WorkflowChip({ workflow }: { workflow: AlertWorkflow }) {
  const cls =
    workflow === 'new'
      ? 'border-blue-400/50 text-blue-300'
      : workflow === 'acknowledged'
        ? 'border-gray-600 text-gray-300'
        : 'border-gray-700 text-gray-500';
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${cls}`}>
      {WORKFLOW_LABEL[workflow]}
    </span>
  );
}

/** "86.2 °F · High limit 80 °F" — the reading against what it is judged by. */
export function valueVsLimit(alert: Alert, now = 0): string {
  const parts = [alert.currentValue === null ? 'No data' : formatValue(alert.currentValue, alert.unit)];
  const t = alert.threshold;
  if (t) {
    parts.push(
      t.kind === 'baseline' && typeof t.expected === 'number'
        ? `expected ${formatValue(t.expected, alert.unit)}`
        : t.label,
    );
  }
  // The countdown always comes from the breach time — never from pre-formatted text.
  if (alert.prediction && alert.condition === 'active') {
    parts.push(`${formatValue(alert.prediction.threshold, alert.unit)} ${formatUntil(alert.prediction.breachAt, now)}`);
  }
  return parts.join(' · ');
}

interface RowProps {
  alert: Alert;
  now: number;
  selected?: boolean;
  /** When given, a plain click calls this instead of following the link. */
  onSelect?: (alert: Alert) => void;
  compact?: boolean;
}

/**
 * One alert in a list. Used on /alerts and on the dashboard with the same
 * data attributes, so tests and operators read both lists the same way.
 */
export function AlertRow({ alert, now, selected = false, onSelect, compact = false }: RowProps) {
  const m = SEVERITY_META[alert.severity];
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onSelect || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onSelect(alert);
  };
  const resolved = alert.workflow === 'resolved';

  return (
    // The wrapper only anchors the "view in 3D" corner link: a link cannot sit inside the row's own link.
    <div className="relative">
    <Link
      href={alertHref(alert.id)}
      onClick={handleClick}
      data-testid="alert-row"
      data-alert-id={alert.id}
      data-fault-type={alert.faultType}
      data-severity={alert.severity}
      data-workflow={alert.workflow}
      data-condition={alert.condition}
      data-sensor-id={alert.sensorId}
      aria-current={selected ? 'true' : undefined}
      className={`group relative flex gap-3 rounded-lg border py-2.5 pl-4 pr-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
        selected
          ? 'border-blue-500/70 bg-blue-500/10'
          : 'border-gray-800 bg-[#111118] hover:border-gray-600 hover:bg-[#16161f]'
      } ${resolved ? 'opacity-75' : ''}`}
      data-reraise-at={alert.reraiseAt ?? undefined}
    >
      <span className={`absolute inset-y-0 left-0 w-1 rounded-l-lg ${m.bar}`} aria-hidden="true" />
      <span className={`mt-0.5 flex-shrink-0 ${m.text}`}>
        <SeverityIcon severity={alert.severity} className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={`text-[10px] font-semibold uppercase tracking-wide ${m.text}`}>{m.label}</span>
          <ConditionChip condition={alert.condition} />
          <WorkflowChip workflow={alert.workflow} />
          {resolved && alert.reraiseAt && alert.condition === 'active' && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
              Re-raises {formatClock(alert.reraiseAt)}
            </span>
          )}
        </span>
        <span className="mt-1 block text-sm font-medium leading-snug text-white">{alert.title}</span>
        <span className="mt-0.5 block truncate text-xs text-gray-400" title={alertLocation(alert)}>{alertLocation(alert)}</span>
        <span className="mt-0.5 block truncate text-xs text-gray-500" title={alert.summary}>{alert.summary}</span>
        <span className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 pr-7 text-xs ${compact ? 'mt-1' : 'mt-1'}`}>
          <span className="font-medium tabular-nums text-gray-200">{valueVsLimit(alert, now)}</span>
          <span className="text-gray-500" title={new Date(alert.startedAt).toLocaleString()}>
            Started {formatAgo(alert.startedAt, now) || formatClock(alert.startedAt)}
          </span>
        </span>
      </span>
      <svg
        className="mt-1 h-4 w-4 flex-shrink-0 text-gray-600 group-hover:text-gray-400"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
      </svg>
    </Link>
    {!resolved && <FaultFocusLink subject={{ kind: 'alert', id: alert.id }} variant="corner" testId="alert-row-3d" />}
    </div>
  );
}

/** Shown instead of an all-clear whenever /api/alerts cannot be read. */
export function MonitoringUnavailable({
  error,
  onRetry,
  stale = false,
  updatedAt,
}: {
  error: string;
  onRetry: () => void;
  stale?: boolean;
  updatedAt?: number | null;
}) {
  return (
    <div
      data-testid="monitoring-unavailable"
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-orange-500/50 bg-orange-500/10 px-4 py-3 text-sm text-orange-100"
    >
      <svg className="h-5 w-5 flex-shrink-0 text-orange-300" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path d="M10 1.8 19 17.5H1L10 1.8zM9 7.5v5h2v-5H9zm0 6.3v2h2v-2H9z" />
      </svg>
      <div className="min-w-0 flex-1">
        <div className="font-semibold">Monitoring data unavailable</div>
        <div className="text-xs text-orange-200/80">
          {stale && updatedAt
            ? `Showing the last data received at ${formatClock(updatedAt)} — it may be out of date. `
            : 'Alert status is unknown — do not read this as all-clear. '}
          ({error})
        </div>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-[36px] rounded border border-orange-400/60 px-3 text-xs font-medium text-orange-100 hover:bg-orange-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
      >
        Retry now
      </button>
    </div>
  );
}
