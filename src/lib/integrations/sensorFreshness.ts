/**
 * How up to date each sensor's value is. Pure — shared by the monitoring
 * service (which fills `AlertsResponse.sensorFreshness`) and the UI.
 *
 * - A sensor on stored readings (fed by the building, or by generated device
 *   traffic): the time of its last reading and its usual interval, taken from
 *   the very series the alert engine evaluates. It is STALE from the moment
 *   the existing "sensor offline" rule would fire (15 min, or two of its own
 *   intervals when it reports less often) — one definition of "stopped
 *   reporting", not two.
 * - A generated (test) sensor: its samples sit on the 5-minute grid, so its
 *   "age" is the time since the last grid sample.
 * - A generated sensor that is NOT reporting (the simulated "sensor offline"
 *   fault): the time of the last sample it actually delivered, with the same
 *   thresholds as the offline rule for generated telemetry (three missed
 *   5-minute samples) — so the value reads LATE, then STALE at the moment the
 *   "sensor offline" alert is raised, instead of "updated a moment ago".
 */
import type { Freshness, FreshnessStatus, ValueOrigin } from '@/lib/platform';
import { LATE_AFTER_INTERVALS, STALE_AFTER_INTERVALS, ageSeconds, formatAge } from '@/lib/platform/freshness';
import type { BuildingSeries } from '@/lib/monitoring/series';

/** The evaluation grid (`STEP_MS`) and window (`WINDOW_MS`) of `src/lib/monitoring/series.ts` — repeated here so client code does not pull in the telemetry generator. */
const STEP_MS = 5 * 60_000;
const WINDOW_HOURS = 48;
const gridFloor = (t: number) => Math.floor(t / STEP_MS) * STEP_MS;
/** `RULES.offline.warnGapSteps` (src/lib/monitoring/rules.ts): a generated sensor is offline at its third missed sample — 15 min after its last one. */
const GENERATED_OFFLINE_STEPS = 3;

export interface SensorFreshnessEntry {
  /** Time of the last stored reading (ISO); null when there is none in the last 48 h. */
  lastSampleAt: string | null;
  /** The sensor's usual interval between readings, in seconds. */
  expectedCadenceSeconds: number;
  /** Silence after which the sensor counts as not reporting (the "sensor offline" rule's own threshold), in seconds. */
  staleAfterSeconds: number;
  /** True for a sensor on generated telemetry that is not delivering samples (a simulated offline sensor): test data. */
  generated?: boolean;
}

/**
 * Per sensor: last reading and cadence — for every sensor on stored readings,
 * and for a generated sensor that has stopped delivering samples. A generated
 * sensor that is reporting has no entry (its age is its last grid sample).
 */
export function sensorFreshnessOf(series: BuildingSeries, now: number): Record<string, SensorFreshnessEntry> {
  const out: Record<string, SensorFreshnessEntry> = {};
  if (series.reporting) {
    // The gap of the newest grid sample is measured to the end of its bucket, capped at "now".
    const measuredAt = Math.min(series.start + series.count * series.step, now);
    for (const [id, r] of series.reporting) {
      const gap = r.gapMs[series.count - 1];
      out[id] = {
        lastSampleAt: Number.isFinite(gap) ? new Date(measuredAt - gap).toISOString() : null,
        expectedCadenceSeconds: Math.round(r.cadenceMs / 1000),
        staleAfterSeconds: Math.round(r.offlineAfterMs / 1000),
      };
    }
  }
  // Generated sensors with no sample now: what the engine's offline rule looks at (`NaN` = a missed sample).
  const last = series.count - 1;
  for (const [id, values] of series.values) {
    if (series.reporting?.has(id)) continue;
    const live = series.live?.values.get(id);
    // Reporting right now (the live reading, or — on the grid instant itself — the newest grid sample).
    if (live !== undefined ? !Number.isNaN(live) : !Number.isNaN(values[last])) continue;
    let i = last;
    while (i >= 0 && Number.isNaN(values[i])) i--;
    out[id] = {
      lastSampleAt: i >= 0 ? new Date(series.start + i * series.step).toISOString() : null,
      expectedCadenceSeconds: series.step / 1000,
      staleAfterSeconds: (GENERATED_OFFLINE_STEPS * series.step) / 1000,
      generated: true,
    };
  }
  return out;
}

export interface FreshnessInput extends Pick<Freshness, 'observedAt' | 'expectedCadenceSeconds'> {
  /** Overrides the default "stale after 3 intervals". */
  staleAfterSeconds?: number | null;
  origin?: ValueOrigin;
  /** Said instead of "no data yet" when nothing has been observed (e.g. "no reading in the last 48 h"). */
  missingLabel?: string;
  /** True when the absence of a value is itself stale (a sensor known to report that has no reading). */
  staleWhenMissing?: boolean;
}

/** What the alerts response tells about one sensor's freshness. */
export interface SensorFreshnessSource {
  generatedAt: string;
  sensorFreshness?: Record<string, SensorFreshnessEntry>;
  testSensorIds?: string[];
}

export const NO_READING_LABEL = `no reading in the last ${WINDOW_HOURS} h`;

export function sensorFreshnessInput(data: SensorFreshnessSource, sensorId: string): FreshnessInput {
  const stored = data.sensorFreshness?.[sensorId];
  if (stored) {
    return {
      observedAt: stored.lastSampleAt,
      expectedCadenceSeconds: stored.expectedCadenceSeconds,
      staleAfterSeconds: stored.staleAfterSeconds,
      origin: stored.generated || data.testSensorIds?.includes(sensorId) ? 'generated' : 'real',
      missingLabel: NO_READING_LABEL,
      staleWhenMissing: true,
    };
  }
  const generated = Date.parse(data.generatedAt);
  return {
    observedAt: Number.isFinite(generated) ? new Date(gridFloor(generated)).toISOString() : null,
    expectedCadenceSeconds: STEP_MS / 1000,
    origin: 'generated',
  };
}

export interface FreshnessPresentation {
  status: FreshnessStatus;
  ageSeconds: number | null;
  /** The full text: "updated 3 min ago", "Late — updated 12 min ago", "STALE — last update 2 h ago". */
  text: string;
  /** For tight rows: "3 min ago", "Late · 12 min ago", "STALE · 2 h ago". */
  short: string;
}

/**
 * fresh — up to 1.5 expected intervals old: quiet text;
 * late  — older than that: flagged;
 * stale — older than `staleAfterSeconds` (default 3 intervals): prominent.
 */
export function presentFreshness(input: FreshnessInput, now: number, verb: string = 'updated'): FreshnessPresentation {
  const age = ageSeconds(input.observedAt, now);
  const cadence = input.expectedCadenceSeconds;
  if (age === null) {
    const label = input.missingLabel ?? 'no data yet';
    return input.staleWhenMissing
      ? { status: 'stale', ageSeconds: null, text: `STALE — ${label}`, short: 'STALE · no data' }
      : { status: 'unknown', ageSeconds: null, text: label, short: label };
  }
  const ago = formatAge(input.observedAt, now);
  if (cadence == null || !Number.isFinite(cadence) || cadence <= 0) {
    return { status: 'unknown', ageSeconds: age, text: `${verb} ${ago}`, short: ago };
  }
  // With an explicit threshold (the offline rule's: "no sample for ≥ 15 min") the boundary itself is stale;
  // the default follows `freshnessStatus` (late up to and including 3 intervals).
  const explicit = input.staleAfterSeconds != null && input.staleAfterSeconds > 0;
  const staleAfter = explicit ? (input.staleAfterSeconds as number) : cadence * STALE_AFTER_INTERVALS;
  const lateAfter = Math.min(cadence * LATE_AFTER_INTERVALS, staleAfter);
  if (explicit ? age >= staleAfter : age > staleAfter) {
    return { status: 'stale', ageSeconds: age, text: `STALE — last ${verb === 'updated' ? 'update' : verb} ${ago}`, short: `STALE · ${ago}` };
  }
  if (age > lateAfter) return { status: 'late', ageSeconds: age, text: `Late — ${verb} ${ago}`, short: `Late · ${ago}` };
  return { status: 'fresh', ageSeconds: age, text: `${verb} ${ago}`, short: ago };
}
