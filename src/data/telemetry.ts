/**
 * Synthetic telemetry.
 *
 * Every value is a pure function of (sensorId, timestamp, sensor meta), so the
 * charts, the detection engine and the tests all see the same world. The
 * healthy profiles follow docs/MONITORING_SCENARIOS.md §3 ("Healthy baseline —
 * no false alarms"); the simulation overlay injects the fault behaviour of §4
 * between a scenario run's `startedAt` and `endedAt`.
 *
 * Profiles depend only on the time of day (UTC), which makes them exactly
 * 24 h-periodic apart from the noise term. That matters: several rules compare
 * a sample with the same sensor's value 24 h earlier.
 */
import { SensorType, TelemetryPoint, SENSOR_UNITS } from '@/types';
import { ALL_SCENARIOS } from '@/lib/monitoring/scenarios';
import type { FaultBehaviour, ScenarioRun, SimulationState } from '@/lib/monitoring/types';

/** The parts of a sensor's configuration that shape its telemetry. */
export interface SensorMeta {
  /** The point's name: tells a kitchen gas line from a boiler plant. */
  name?: string;
  min?: number;
  max?: number;
  role?: 'zone-temp' | 'cold-storage' | 'chilled-water' | 'process-temp';
  alarm?: { low?: number; high?: number };
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const GRID_MS = 300_000;

// ─── Deterministic noise ─────────────────────────────────────────────────────

/** Continue the legacy string hash (`h * 31 + charCode`) from a given state. */
function hashFrom(state: number, str: string): number {
  let h = state;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  }
  return h;
}

/** First output of mulberry32 for a seed — uniform in [0, 1). */
function mulberryFirst(seed: number): number {
  const s = ((seed | 0) + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Commercial load profile: the legacy demo's ground-floor grocer (`s1-…`) and the
// retail, grocery, hotel and garage zones of the bundled buildings
// (`w22-<zone>-…` 2200 Westlake, `nmk-<zone>-…` Newmark Tower).
export function isCommercialSensor(sensorId: string): boolean {
  return sensorId.startsWith('s1-') || /^(w22|nmk)-(wfm|rtl|htl|gar)-/.test(sensorId);
}

// ─── Profile helpers ─────────────────────────────────────────────────────────

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (x: number) => {
  const c = clamp01(x);
  return c * c * (3 - 2 * c);
};
/** 0 → 1 over [start, start + ramp], 1 until end − ramp, back to 0 at `end` (hours of day). */
const plateau = (h: number, start: number, end: number, ramp: number) =>
  Math.min(smoothstep((h - start) / ramp), smoothstep((end - h) / ramp));
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Rating used when a caller has no sensor configuration at hand. */
function defaultRating(type: SensorType, commercial: boolean): number {
  switch (type) {
    case SensorType.ELECTRICAL: return commercial ? 400 : 40;
    case SensorType.WATER: return 20;
    case SensorType.GAS: return 8;
    case SensorType.LIGHTING: return 800;
    default: return 100;
  }
}

// ─── Sampler ─────────────────────────────────────────────────────────────────

/** Value of one sensor at any timestamp; `null` means "no sample" (sensor offline). */
export type TelemetrySampler = (ts: number) => number | null;

/**
 * Healthy (fault-free) value of a sensor at `ts`.
 * Deterministic per (sensorId, ts).
 */
function createHealthySampler(
  sensorId: string,
  sensorType: SensorType,
  meta?: SensorMeta,
  /** Replaces the per-sample noise draw (uniform in [0, 1)) with one fixed value — see `createExpectedSampler`. */
  fixedNoise?: number,
): (ts: number) => number {
  const prefix = hashFrom(0, `${sensorId}-`);
  const noiseAt =
    fixedNoise === undefined
      ? (ts: number) => mulberryFirst(Math.abs(hashFrom(prefix, String(ts))))
      : () => fixedNoise;
  const commercial = isCommercialSensor(sensorId);
  const min = meta?.min ?? 0;
  const rating = meta?.max !== undefined && meta.max > 0 ? meta.max : defaultRating(sensorType, commercial);
  const hourOf = (ts: number) => (((ts % DAY_MS) + DAY_MS) % DAY_MS) / HOUR_MS;

  switch (sensorType) {
    case SensorType.HVAC: {
      const role = meta?.role ?? 'zone-temp';
      if (role === 'zone-temp' || meta?.max === undefined || meta?.min === undefined) {
        // Comfort profile: cooler at night (68 °F), warmer mid-afternoon (76 °F), ± 1.5 °F.
        return (ts) => {
          const hour = Math.floor(hourOf(ts));
          const base = 72 + 4 * Math.sin(((hour - 6) / 24) * Math.PI * 2);
          return round1(base + (noiseAt(ts) - 0.5) * 3);
        };
      }
      // Controlled point (cold storage, chilled water, process loop): holds its
      // set-point — the centre of the range — within ± 6 % of the range. The
      // wander is a slow, smooth daily pattern; chilled water carries no sample
      // noise at all so that a slow drift stands out cleanly against it.
      const range = meta.max - meta.min;
      const centre = (meta.max + meta.min) / 2;
      const cap = role === 'chilled-water' ? 0.25 : role === 'cold-storage' ? 0.8 : Infinity;
      const amp = Math.min(0.06 * range, cap);
      const seed = Math.abs(hashFrom(0, sensorId));
      const phase1 = mulberryFirst(seed) * Math.PI * 2;
      const phase2 = mulberryFirst(seed ^ 0x5bd1e995) * Math.PI * 2;
      const noiseShare = role === 'chilled-water' ? 0 : 0.15;
      return (ts) => {
        const w = (hourOf(ts) / 24) * Math.PI * 2;
        const slow = 0.55 * Math.sin(w + phase1) + 0.3 * Math.sin(2 * w + phase2);
        const noise = noiseShare ? noiseShare * (2 * noiseAt(ts) - 1) : 0;
        return round2(centre + amp * (slow + noise));
      };
    }
    case SensorType.ELECTRICAL: {
      // Load as a fraction of the panel rating: 14 %…71 %, never above 75 % or below 11 %.
      return (ts) => {
        const h = hourOf(ts);
        const fraction = commercial
          ? 0.2 + plateau(h, 5.5, 24, 0.75) * (0.25 + 0.22 * Math.sin(Math.PI * clamp01((h - 6) / 17)))
          : 0.18 + plateau(h, 16.5, 23, 0.75) * (0.22 + 0.25 * Math.sin(Math.PI * clamp01((h - 17) / 5.5)));
        return round1(rating * (fraction + (noiseAt(ts) - 0.5) * 0.08));
      };
    }
    case SensorType.WATER: {
      // Flow as a fraction of the rating, peaking near 50 %; noise is capped at
      // ± 0.8 GPM so normal use never looks like a leak against yesterday.
      const noiseAmp = Math.min(0.05 * rating, 0.8);
      return (ts) => {
        const h = hourOf(ts);
        const fraction = commercial
          ? 0.05 + 0.4 * plateau(h, 5.5, 24, 0.75)
          : 0.07 + 0.38 * plateau(h, 5.5, 9, 0.75) + 0.44 * plateau(h, 16.5, 21, 0.75);
        return round1(Math.max(0, rating * fraction + (2 * noiseAt(ts) - 1) * noiseAmp));
      };
    }
    case SensorType.FIRE:
      // Normal state. Alarms only come from real readings or a simulated fault.
      return () => 0;
    case SensorType.ELEVATOR: {
      // Car load (%): commute peaks, moderate midday, near-empty overnight.
      return (ts) => {
        const h = hourOf(ts);
        const base = 4 + 26 * plateau(h, 6.5, 20, 0.5) + 40 * plateau(h, 6.5, 10, 0.5) + 35 * plateau(h, 16.5, 20, 0.5);
        const v = Math.max(0, Math.min(100, base + (noiseAt(ts) - 0.5) * 20));
        // A moving car never reports the same non-zero load twice running:
        // consecutive 5-minute samples land on alternating tenths.
        let tenths = Math.round(v * 10);
        if (tenths > 0 && (tenths & 1) !== (Math.floor(ts / GRID_MS) & 1)) tenths += 1;
        return tenths / 10;
      };
    }
    case SensorType.SECURITY: {
      // Access events clustered at commute hours and shift changes
      return (ts) => {
        const hour = Math.floor(hourOf(ts));
        const morning = hour >= 7 && hour <= 9;
        const evening = hour >= 17 && hour <= 19;
        const shift = hour === 6 || hour === 14 || hour === 22;
        const base = morning ? 15 : evening ? 12 : shift ? 8 : 2;
        return Math.round(Math.max(0, base + (noiseAt(ts) - 0.5) * 6));
      };
    }
    case SensorType.LIGHTING: {
      // Track daylight + occupancy: bright by day (up to 80 % of range), dim at night.
      const scale = rating / 800;
      return (ts) => {
        const hour = Math.floor(hourOf(ts));
        const daytime = hour >= 7 && hour <= 19;
        const base = daytime ? 400 + 200 * Math.sin(((hour - 7) / 12) * Math.PI) : 20;
        return Math.round(Math.max(0, base + (noiseAt(ts) - 0.5) * 80) * scale);
      };
    }
    case SensorType.GAS: {
      // Gas follows what burns it, in local time (the demo buildings are in
      // Seattle: Pacific Standard Time, UTC − 8). Noise is capped at ± 0.5.
      const noiseAmp = Math.min(0.06 * rating, 0.5);
      const localHour = (ts: number) => (hourOf(ts) + 16) % 24;
      if (/boiler|hot water|make-?up air|\bmau\b|fireplace|heater|furnace/i.test(meta?.name ?? '')) {
        // Heating plant: follows the cold — highest before dawn, lowest late afternoon.
        return (ts) => {
          const fraction = 0.32 + 0.22 * Math.cos(((localHour(ts) - 6) / 24) * Math.PI * 2);
          return round2(Math.max(0, rating * fraction + (2 * noiseAt(ts) - 1) * noiseAmp));
        };
      }
      // Kitchen / bakery line: prep from early morning, a lunch service peak,
      // a larger dinner service peak, pilot load overnight.
      return (ts) => {
        const h = localHour(ts);
        const fraction = 0.06 + 0.26 * plateau(h, 5, 23.5, 1) + 0.2 * plateau(h, 10.5, 14.5, 1) + 0.3 * plateau(h, 16.5, 22, 1.25);
        return round2(Math.max(0, rating * fraction + (2 * noiseAt(ts) - 1) * noiseAmp));
      };
    }
    default:
      return (ts) => min + noiseAt(ts) * (rating - min);
  }
}

/** What a sensor is expected to read when nothing is wrong, and how far normal variation takes it. */
export interface ExpectedSampler {
  /** The healthy profile without its sample noise (and without any simulated fault). */
  expected: (ts: number) => number;
  /** Lowest / highest value the healthy profile can produce at `ts` (noise at its extremes). */
  low: (ts: number) => number;
  high: (ts: number) => number;
}

/**
 * The fault-free behaviour of a generated sensor: the same profile
 * `createTelemetrySampler` draws from, with the noise term held at its centre
 * (`expected`) and at its two extremes (`low`, `high`). Because the three are
 * produced by the very code that generates the readings, a healthy reading can
 * never fall outside [low, high], whatever the sensor type or time of day.
 */
export function createExpectedSampler(sensorId: string, sensorType: SensorType, meta?: SensorMeta): ExpectedSampler {
  const centre = createHealthySampler(sensorId, sensorType, meta, 0.5);
  const a = createHealthySampler(sensorId, sensorType, meta, 0);
  const b = createHealthySampler(sensorId, sensorType, meta, 1);
  return {
    expected: centre,
    low: (ts) => Math.min(a(ts), b(ts), centre(ts)),
    high: (ts) => Math.max(a(ts), b(ts), centre(ts)),
  };
}

/** One fault behaviour at `ts` (already known to be inside the run). */
function injectFault(
  behaviour: FaultBehaviour,
  run: ScenarioRun,
  ts: number,
  healthy: (ts: number) => number,
  noise: (ts: number) => number,
  meta: SensorMeta | undefined,
  rating: number,
): number | null {
  const hours = (ts - run.startedAt) / HOUR_MS;
  switch (behaviour) {
    case 'hvac-zone-overheat':
      // Supply air lost: 76 °F + 3 °F per 10 min, capped at 90 °F.
      return round1(Math.min(90, 76 + 18 * hours));
    case 'refrigeration-loss':
      // Compressor rack trip: + 15 °F per hour from the value at the trip, capped at 40 °F.
      return round2(Math.min(40, healthy(run.startedAt) + 15 * hours));
    case 'chiller-degradation':
      // Fouled condenser: supply temperature drifts up 0.35 °F per hour.
      return round2(Math.min((meta?.max ?? 50) + 10, healthy(ts) + 0.35 * hours));
    case 'water-leak':
      return round1(healthy(ts) + 6);
    case 'electrical-overload':
      // Held at 91 % of rating (± 1 %).
      return round1(rating * (0.91 + (noise(ts) - 0.5) * 0.02));
    case 'power-loss':
      return 0;
    case 'sensor-offline':
      return null;
    case 'fire-alarm':
      return 1;
    case 'elevator-entrapment':
      return 42;
    case 'gas-leak':
      return round2(healthy(ts) + 8);
  }
}

/**
 * Sampler for one sensor: healthy profile plus, when `simulation` has a run for
 * a scenario on this sensor, the injected fault for `startedAt ≤ ts < endedAt`.
 */
export function createTelemetrySampler(
  sensorId: string,
  sensorType: SensorType,
  meta?: SensorMeta,
  simulation?: SimulationState,
): TelemetrySampler {
  const healthy = createHealthySampler(sensorId, sensorType, meta);
  if (!simulation) return healthy;

  const runs: Array<{ behaviour: FaultBehaviour; run: ScenarioRun }> = [];
  for (const scenario of ALL_SCENARIOS) {
    const run = simulation[scenario.id];
    if (run && scenario.sensorId === sensorId) runs.push({ behaviour: scenario.behaviour, run });
  }
  if (runs.length === 0) return healthy;

  const prefix = hashFrom(0, `${sensorId}-`);
  const noise = (ts: number) => mulberryFirst(Math.abs(hashFrom(prefix, String(ts))));
  const rating =
    meta?.max !== undefined && meta.max > 0 ? meta.max : defaultRating(sensorType, isCommercialSensor(sensorId));

  return (ts) => {
    for (const { behaviour, run } of runs) {
      if (ts >= run.startedAt && (run.endedAt === undefined || ts < run.endedAt)) {
        return injectFault(behaviour, run, ts, healthy, noise, meta, rating);
      }
    }
    return healthy(ts);
  };
}

/**
 * Synthetic telemetry for one sensor between `from` and `to` (inclusive).
 * A simulated offline sensor yields no points for the offline interval.
 */
export function generateTelemetry(
  sensorId: string,
  sensorType: SensorType,
  from: string,
  to: string,
  intervalMinutes: number = 15,
  meta?: SensorMeta,
  simulation?: SimulationState,
): TelemetryPoint[] {
  const fromTs = new Date(from).getTime();
  const toTs = new Date(to).getTime();
  const points: TelemetryPoint[] = [];
  const unit = SENSOR_UNITS[sensorType];
  const intervalMs = Math.max(1, intervalMinutes) * 60 * 1000;
  const sample = createTelemetrySampler(sensorId, sensorType, meta, simulation);

  for (let ts = fromTs; ts <= toTs; ts += intervalMs) {
    const value = sample(ts);
    if (value === null) continue;
    points.push({ timestamp: new Date(ts).toISOString(), value, unit });
  }

  return points;
}

/** A telemetry point that stands for a whole interval. */
export interface TelemetryBucket extends TelemetryPoint {
  /** Lowest, highest and mean sample of the interval. */
  min: number;
  max: number;
  avg: number;
}

/**
 * Synthetic telemetry for long ranges: one point per `intervalMinutes`, each
 * representing the whole interval rather than the instant at its start, so a
 * short excursion (a 45-minute overload on a 30-day chart) survives the
 * downsampling. `value` is the highest sample of the interval; `min`, `max`
 * and `avg` let a chart draw the full band (a dip — a power loss — shows in
 * `min`). An interval with no samples at all (sensor offline) yields no point.
 */
export function generateTelemetryBuckets(
  sensorId: string,
  sensorType: SensorType,
  from: string,
  to: string,
  intervalMinutes: number,
  meta?: SensorMeta,
  simulation?: SimulationState,
): TelemetryBucket[] {
  const fromTs = new Date(from).getTime();
  const toTs = new Date(to).getTime();
  const unit = SENSOR_UNITS[sensorType];
  const intervalMs = Math.max(1, intervalMinutes) * 60_000;
  // Every 5-minute sample of the interval counts — the grid the detection engine
  // uses — so nothing an alert was raised on can fall between two samples.
  // (The route caps the range at a year: at most ~105 000 samples per request.)
  const subMs = Math.min(GRID_MS, intervalMs);
  const sample = createTelemetrySampler(sensorId, sensorType, meta, simulation);
  const points: TelemetryBucket[] = [];

  for (let ts = fromTs; ts <= toTs; ts += intervalMs) {
    let min = Infinity, max = -Infinity, sum = 0, n = 0;
    for (let t = ts; t < ts + intervalMs && t <= toTs; t += subMs) {
      const v = sample(t);
      if (v === null) continue;
      n++;
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (n === 0) continue;
    const avg = sum / n;
    points.push({ timestamp: new Date(ts).toISOString(), value: max, unit, min, max, avg: Math.round(avg * 100) / 100 });
  }
  return points;
}
