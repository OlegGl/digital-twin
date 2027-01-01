/**
 * Every location an organisation manages, at a glance.
 *
 * The rest of the app looks at one building at a time — the one chosen in the
 * top bar. A portfolio is what stops a fault at one location from going unseen
 * while another is on screen.
 */
import type { Severity } from '@/lib/monitoring/types';

export type LocationStatus = 'normal' | 'warning' | 'critical' | 'unknown';

export interface LocationSummary {
  buildingId: string;
  name: string;
  address: string;
  /** Worst open severity; 'unknown' when the location could not be evaluated — never read as "all clear". */
  status: LocationStatus;
  /** Open alerts (not yet resolved), in all and by severity. */
  open: number;
  critical: number;
  warning: number;
  unacknowledged: number;
  sensorsTotal: number;
  sensorsOffline: number;
  /** The most severe open alert, newest first — what to say about this location in one line. */
  top: { id: string; title: string; severity: Severity; structureName: string | null } | null;
  /** Why the location could not be evaluated, when it could not. */
  error?: string;
}

export interface PortfolioResponse {
  generatedAt: string;
  locations: LocationSummary[];
  totals: { locations: number; open: number; critical: number; warning: number; unknown: number };
}

/** What a link points at, when it does not say which building. */
export interface LocateResponse {
  buildingId: string | null;
}
