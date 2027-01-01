'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { UseAlerts } from '@/lib/monitoring/client';
import type { Alert } from '@/lib/monitoring/types';
import { SeverityIcon } from './AlertBits';
import { SEVERITY_META, SEVERITY_RANK, isActive, placeParts } from './format';
import { silencedChip, silencedFaults } from './Silenced';

const MAX_ROWS = 5;

/**
 * Compact list of open alerts over the 3D view. Choosing one selects its
 * sensor and moves the camera to it.
 */
export default function SceneAlertsOverlay({
  alerts,
  selectedSensorId,
  onSelect,
  compact = false,
}: {
  alerts: UseAlerts;
  selectedSensorId: string | null;
  onSelect: (alert: Alert) => void;
  /** Folded to its title row until opened (fault focus: one problem is on screen, the list waits). */
  compact?: boolean;
}) {
  const quiet = silencedFaults(alerts.data, alerts.open);
  // null = follow the screen size (open on desktop, collapsed on a phone).
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = [...alerts.open].sort(
    (a, b) => Number(!isActive(a)) - Number(!isActive(b)) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
  );
  const present = open.filter(isActive);
  const critical = present.some((a) => a.severity === 'critical');
  const calm = present.length === 0;

  // Below the breadcrumb, which owns the first row.
  const shell = 'absolute left-4 top-14 z-20 max-w-[calc(100vw-9.5rem)] rounded-lg border backdrop-blur-sm sm:w-72 sm:max-w-none';

  if (!alerts.data) {
    if (!alerts.error) return null;
    return (
      <div data-testid="scene-alerts" data-hud="alerts" data-state="unavailable" role="alert" className={`${shell} border-orange-500/50 bg-orange-950/80 px-3 py-2 text-xs text-orange-100`}>
        <div className="font-semibold">Monitoring data unavailable</div>
        <div className="text-orange-200/80">Alarm highlights are not shown.</div>
      </div>
    );
  }

  if (open.length === 0 && quiet.length > 0) {
    // No open alert, but a fault is live on a resolved one: never "no open alerts".
    return (
      <div data-testid="scene-alerts" data-hud="alerts" data-state="fault-present" className={`${shell} border-dashed border-amber-500/70 bg-[#111118]/95 p-2`}>
        <div className="flex items-center gap-2 px-1 text-xs font-semibold text-amber-100">
          <span className="text-amber-300"><SeverityIcon severity="warning" /></span>
          {silencedChip(quiet)}
        </div>
        <ul className="mt-1 space-y-1">
          {quiet.map((f) =>
            f.alert ? (
              <li key={f.sensorId}>
                <button
                  type="button"
                  data-testid="scene-alert-item"
                  data-sensor-id={f.sensorId}
                  onClick={() => onSelect(f.alert as Alert)}
                  className="w-full rounded-md px-2 py-1.5 text-left hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  <span className="block truncate text-xs font-medium text-white">{f.alert.sensorName}</span>
                  <span className="block text-[11px] leading-snug text-gray-300 line-clamp-2">
                    {placeParts(f.alert.structureName, f.alert.floorName).join(' · ')}
                  </span>
                </button>
              </li>
            ) : null,
          )}
        </ul>
      </div>
    );
  }

  if (open.length === 0) {
    return (
      <div data-testid="scene-alerts" data-hud="alerts" data-state="clear" className={`${shell} flex items-center gap-2 border-gray-800 bg-[#111118]/90 px-3 py-2 text-xs text-gray-300 sm:w-auto`}>
        <svg className="h-3.5 w-3.5 text-green-400" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path d="M2 6.5 4.8 9 10 3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        No open alerts
      </div>
    );
  }

  const listCls = expanded === null ? (compact ? 'hidden' : 'hidden sm:block') : expanded ? 'block' : 'hidden';

  return (
    <div
      data-testid="scene-alerts" data-hud="alerts"
      data-state="alerts"
      className={`${shell} ${calm ? 'border-sky-500/50' : critical ? 'border-red-500/60' : 'border-amber-500/60'} bg-[#111118]/95`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => (v === null ? compact || window.innerWidth < 640 : !v))}
        aria-expanded={expanded ?? undefined}
        className="flex min-h-[40px] w-full items-center gap-2 px-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
      >
        <span className={calm ? 'text-sky-300' : critical ? 'text-red-300' : 'text-amber-300'}>
          <SeverityIcon severity={calm ? 'info' : critical ? 'critical' : 'warning'} />
        </span>
        <span className="flex-1 text-xs font-semibold text-white">
          {calm
            ? `${open.length} awaiting sign-off`
            : `${present.length} fault${present.length === 1 ? '' : 's'} present${open.length > present.length ? ` · ${open.length - present.length} awaiting sign-off` : ''}`}
        </span>
        <svg className="h-3 w-3 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      <div className={listCls}>
        <ul className="space-y-1 px-2 pb-2">
          {open.slice(0, MAX_ROWS).map((a) => {
            const m = SEVERITY_META[a.severity];
            const current = a.sensorId === selectedSensorId;
            return (
              <li key={a.id}>
                <button
                  type="button"
                  data-testid="scene-alert-item"
                  data-sensor-id={a.sensorId}
                  data-severity={a.severity}
                  onClick={() => onSelect(a)}
                  aria-pressed={current}
                  title="Show this fault in the 3D view"
                  className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                    current ? 'border-blue-500/70 bg-blue-500/10' : 'border-transparent hover:bg-white/5'
                  }`}
                >
                  <span className={`mt-0.5 flex-shrink-0 ${m.text}`}>
                    <SeverityIcon severity={a.severity} className="h-3.5 w-3.5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-white">{a.sensorName}</span>
                    <span className="block text-[11px] leading-snug text-gray-300 line-clamp-2">
                      <span className={isActive(a) ? m.text : 'text-sky-300'}>
                        {isActive(a) ? m.label : 'Returned to normal'}
                      </span>{' '}
                      · {placeParts(a.structureName, a.floorName).join(' · ')}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {quiet.length > 0 && (
          <p className="border-t border-gray-800 px-3 py-1.5 text-[11px] text-amber-200">+ {silencedChip(quiet)}</p>
        )}
        <Link
          href="/alerts"
          className="block border-t border-gray-800 px-3 py-2 text-[11px] text-blue-400 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          {open.length > MAX_ROWS ? `+ ${open.length - MAX_ROWS} more — ` : ''}Open the alerts list →
        </Link>
      </div>
    </div>
  );
}
