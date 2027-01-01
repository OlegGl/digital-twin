/** One line per location, from what the alert service already answers. Pure. */
import type { BuildingIndexEntry } from '@/lib/buildingSchema';
import type { AlertsResponse } from '@/lib/monitoring/types';
import type { LocationStatus, LocationSummary, PortfolioResponse } from './types';

const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 } as const;

export function summariseLocation(building: BuildingIndexEntry, alerts: AlertsResponse | null, error?: string): LocationSummary {
  const base = { buildingId: building.id, name: building.name, address: building.address };
  if (!alerts) {
    return {
      ...base, status: 'unknown', open: 0, critical: 0, warning: 0, unacknowledged: 0, sensorsTotal: 0, sensorsOffline: 0, top: null,
      error: error ?? 'This location could not be evaluated',
    };
  }
  const s = alerts.summary;
  const open = alerts.alerts.filter((a) => a.workflow !== 'resolved');
  const top = [...open].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.detectedAt.localeCompare(a.detectedAt),
  )[0];
  const status: LocationStatus = s.critical > 0 ? 'critical' : s.warning > 0 || s.open > 0 ? 'warning' : 'normal';
  return {
    ...base,
    status,
    open: s.open,
    critical: s.critical,
    warning: s.warning,
    unacknowledged: s.unacknowledged,
    sensorsTotal: s.sensorsTotal,
    sensorsOffline: s.sensorsOffline,
    top: top ? { id: top.id, title: top.title, severity: top.severity, structureName: top.structureName ?? null } : null,
  };
}

const STATUS_RANK: Record<LocationStatus, number> = { critical: 0, unknown: 1, warning: 2, normal: 3 };

/** Locations that need attention first, then by name. */
export function buildPortfolio(locations: LocationSummary[], now: number): PortfolioResponse {
  const sorted = [...locations].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.name.localeCompare(b.name));
  return {
    generatedAt: new Date(now).toISOString(),
    locations: sorted,
    totals: {
      locations: sorted.length,
      open: sorted.reduce((n, l) => n + l.open, 0),
      critical: sorted.reduce((n, l) => n + l.critical, 0),
      warning: sorted.reduce((n, l) => n + l.warning, 0),
      unknown: sorted.filter((l) => l.status === 'unknown').length,
    },
  };
}

/** The locations other than `buildingId` that have something open or could not be evaluated. */
export function otherLocationsNeedingAttention(portfolio: PortfolioResponse | null, buildingId: string | null): LocationSummary[] {
  return (portfolio?.locations ?? []).filter((l) => l.buildingId !== buildingId && (l.open > 0 || l.status === 'unknown'));
}

/** "2 critical", "1 warning", "3 open" — the count that matters most, in words. */
export function openLabel(l: Pick<LocationSummary, 'open' | 'critical' | 'warning' | 'status'>): string {
  if (l.status === 'unknown') return 'status unknown';
  if (l.open === 0) return 'no open alerts';
  if (l.critical > 0) return l.critical === l.open ? `${l.critical} critical` : `${l.open} open, ${l.critical} critical`;
  return `${l.open} open`;
}

/** The sensor an alert id was raised on: `<fault>:<sensorId>:<onset>`. Null for anything else. */
export function sensorOfAlertId(alertId: string): string | null {
  const first = alertId.indexOf(':');
  if (first <= 0) return null;
  // The onset is an ISO time and has colons of its own; the sensor id has none.
  const second = alertId.indexOf(':', first + 1);
  const sensor = second < 0 ? alertId.slice(first + 1) : alertId.slice(first + 1, second);
  return sensor || null;
}
