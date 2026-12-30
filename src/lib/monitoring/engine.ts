/**
 * Fault detection — the ten rules of docs/MONITORING_SCENARIOS.md §3.
 *
 * Pure: the only inputs are the building configuration and its sample grid
 * (see `series.ts`). No database, no clock. The result is one `Alert` per
 * fault episode with `workflow: 'new'` and no actions; operator history is
 * merged in by `assemble.ts`.
 */
import { SensorType } from '@/types';
import type { BuildingConfig, FloorConfig, SensorConfig, StructureConfig } from '@/lib/buildingSchema';
import { DAY_STEPS, type BuildingSeries, type RealReporting } from './series';
import { EPS, RULES, SEVERITY_RANK, baselineAt, memoBaseline, memoize, trendPerHour } from './rules';
import type { Alert, FaultType, Severity } from './types';
import { describeAlert } from './content';

// ─── Episodes ────────────────────────────────────────────────────────────────

export interface Episode {
  /** First sample that met the lowest stage of the rule. */
  startIdx: number;
  /** Sample at which the rule first fired. */
  detectIdx: number;
  /** First sample after the episode; null while the fault is still present. */
  clearIdx: number | null;
  /** Last sample that belonged to the episode. */
  lastIdx: number;
  severity: Severity;
  /** Stage key → index at which that stage first fired. */
  fired: Record<string, number>;
  /** Offline only: the silence reaches back to the start of the window (its true start is unknown). */
  leading?: boolean;
}

interface Stage {
  key: string;
  severity: Severity;
  /** Consecutive samples that must meet `cond` before the stage fires. */
  sustain: number;
  cond: (i: number) => boolean;
  /** Replaces the consecutive-sample count when the stage has its own notion of "sustained". */
  firedAt?: (i: number) => boolean;
}

/**
 * Walk a sensor's grid samples and cut them into episodes.
 * An episode is a maximal run of samples meeting any stage; it becomes an
 * alert only if some stage fired during it. Missing samples never fire a rule:
 * they end a run that has not fired, and are skipped (the episode is held
 * open, nothing counts) once it has.
 *
 * `values` may carry one extra element after the `count` grid samples: the
 * live reading at "now". It is only ever asked one question — does it still
 * meet the rule? — so it can end the episode that is in progress, and nothing else.
 */
function findEpisodes(values: Float64Array, stages: Stage[], count: number): Episode[] {
  const episodes: Episode[] = [];
  const counts = new Array<number>(stages.length).fill(0);
  let current: Episode | null = null;
  let firedAny = false;

  for (let i = 0; i < count; i++) {
    if (Number.isNaN(values[i])) {
      counts.fill(0);
      if (current && !firedAny) current = null;
      continue;
    }
    let member = false;
    for (let s = 0; s < stages.length; s++) {
      if (stages[s].cond(i)) {
        counts[s] += 1;
        member = true;
      } else {
        counts[s] = 0;
      }
    }
    if (!member) {
      if (current && firedAny) {
        current.clearIdx = i;
        episodes.push(current);
      }
      current = null;
      firedAny = false;
      continue;
    }
    if (!current) {
      current = { startIdx: i, detectIdx: -1, clearIdx: null, lastIdx: i, severity: 'info', fired: {} };
      firedAny = false;
    }
    current.lastIdx = i;
    for (let s = 0; s < stages.length; s++) {
      const stage = stages[s];
      if (stage.key in current.fired) continue;
      const fires = stage.firedAt ? stage.firedAt(i) : counts[s] >= stage.sustain;
      if (!fires) continue;
      current.fired[stage.key] = i;
      if (!firedAny) {
        firedAny = true;
        current.detectIdx = i;
        current.severity = stage.severity;
      } else if (SEVERITY_RANK[stage.severity] > SEVERITY_RANK[current.severity]) {
        current.severity = stage.severity;
      }
    }
  }
  if (current && firedAny) {
    // Still in progress on the grid: the live reading may show it is over.
    if (values.length > count && !Number.isNaN(values[count]) && !stages.some((stage) => stage.cond(count))) {
      current.clearIdx = count;
    }
    episodes.push(current);
  }
  return episodes;
}

// ─── Rules ───────────────────────────────────────────────────────────────────

interface RuleSpec {
  faultType: FaultType;
  stages: Stage[];
}

function rating(sensor: SensorConfig): number {
  return sensor.max;
}

/**
 * The rules that apply to a sensor (sensor-offline is handled separately).
 * `values` holds `count` grid samples, optionally followed by the live reading.
 */
function rulesFor(
  sensor: SensorConfig,
  values: Float64Array,
  stepMs: number,
  count: number,
  base: (i: number) => number,
): RuleSpec[] {
  const v = values;
  const R = RULES;
  // Trends are taken from the grid only; the live reading contributes its level.
  const trend = (i: number, steps: number) => trendPerHour(v, Math.min(i, count - 1), steps, stepMs);

  switch (sensor.type) {
    case SensorType.HVAC: {
      const role = sensor.role ?? 'zone-temp';
      if (role === 'zone-temp') {
        const high = sensor.alarm?.high ?? R.zoneTemp.defaultHigh;
        const low = sensor.alarm?.low ?? R.zoneTemp.defaultLow;
        return [{
          faultType: 'hvac-zone-temp',
          stages: [
            { key: 'warning', severity: 'warning', sustain: R.zoneTemp.sustain, cond: (i) => v[i] > high || v[i] < low },
            {
              key: 'critical', severity: 'critical', sustain: R.zoneTemp.criticalSustain,
              cond: (i) => v[i] >= high + R.zoneTemp.criticalBeyond - EPS || v[i] <= low - R.zoneTemp.criticalBeyond + EPS,
            },
          ],
        }];
      }
      if (role === 'cold-storage') {
        const high = sensor.alarm?.high ?? sensor.max;
        return [{
          faultType: 'refrigeration-loss',
          stages: [
            {
              key: 'predicted', severity: 'warning', sustain: 1,
              cond: (i) => {
                if (v[i] > high) return false;
                const b = base(i);
                if (Number.isNaN(b) || v[i] < b + R.refrigeration.aboveBaseline - EPS) return false;
                const slope = trend(i, R.refrigeration.trendSamples);
                return slope > 0 && (high - v[i]) / slope <= R.refrigeration.horizonHours + EPS;
              },
            },
            { key: 'critical', severity: 'critical', sustain: R.refrigeration.criticalSustain, cond: (i) => v[i] > high },
          ],
        }];
      }
      if (role === 'chilled-water') {
        const high = sensor.alarm?.high ?? sensor.max;
        return [{
          faultType: 'chiller-degradation',
          stages: [
            {
              key: 'predicted', severity: 'warning', sustain: 1,
              cond: (i) => {
                if (v[i] > high) return false;
                const b = base(i);
                if (Number.isNaN(b) || v[i] < b + R.chiller.aboveBaseline - EPS) return false;
                const slope = trend(i, R.chiller.trendSamples);
                return slope >= R.chiller.minSlopePerHour - EPS && (high - v[i]) / slope <= R.chiller.horizonHours + EPS;
              },
            },
            { key: 'critical', severity: 'critical', sustain: R.chiller.criticalSustain, cond: (i) => v[i] > high },
          ],
        }];
      }
      return [];
    }

    case SensorType.WATER: {
      const burst = R.waterLeak.burstFraction * rating(sensor);
      return [{
        faultType: 'water-leak',
        stages: [
          {
            key: 'warning', severity: 'warning', sustain: R.waterLeak.sustain,
            cond: (i) => {
              const b = base(i);
              return !Number.isNaN(b) && v[i] >= b + R.waterLeak.aboveBaseline - EPS;
            },
          },
          { key: 'critical', severity: 'critical', sustain: R.waterLeak.burstSustain, cond: (i) => rating(sensor) > 0 && v[i] >= burst - EPS },
        ],
      }];
    }

    case SensorType.ELECTRICAL: {
      const max = rating(sensor);
      if (!(max > 0)) return [];
      return [
        {
          faultType: 'electrical-overload',
          stages: [
            { key: 'warning', severity: 'warning', sustain: R.overload.warnSustain, cond: (i) => v[i] >= R.overload.warnFraction * max - EPS },
            { key: 'critical', severity: 'critical', sustain: R.overload.criticalSustain, cond: (i) => v[i] >= R.overload.criticalFraction * max - EPS },
          ],
        },
        {
          faultType: 'power-loss',
          stages: [{
            key: 'critical', severity: 'critical', sustain: R.powerLoss.sustain,
            cond: (i) => {
              if (v[i] > R.powerLoss.deadFraction * max + EPS) return false;
              const b = base(i);
              return !Number.isNaN(b) && b >= R.powerLoss.baselineFraction * max - EPS;
            },
          }],
        },
      ];
    }

    case SensorType.FIRE:
      return [{
        faultType: 'fire-alarm',
        stages: [{ key: 'critical', severity: 'critical', sustain: 1, cond: (i) => v[i] >= R.fire.alarmValue }],
      }];

    case SensorType.ELEVATOR: {
      // Length of the run of identical values ending at i.
      const same = new Uint16Array(v.length);
      for (let i = 0; i < v.length; i++) {
        same[i] = i > 0 && !Number.isNaN(v[i]) && v[i] === v[i - 1] ? same[i - 1] + 1 : 1;
      }
      return [{
        faultType: 'elevator-fault',
        stages: [
          {
            key: 'frozen', severity: 'critical', sustain: R.elevator.frozenSustain,
            cond: (i) => v[i] !== 0 && (same[i] >= 2 || (i + 1 < count && v[i + 1] === v[i])),
            firedAt: (i) => v[i] !== 0 && same[i] >= R.elevator.frozenSustain,
          },
          {
            key: 'out-of-service', severity: 'warning', sustain: R.elevator.zeroSustain,
            cond: (i) => {
              if (v[i] !== 0) return false;
              const b = base(i);
              return !Number.isNaN(b) && b >= R.elevator.zeroBaseline - EPS;
            },
          },
        ],
      }];
    }

    case SensorType.GAS: {
      const max = rating(sensor);
      return [{
        faultType: 'gas-leak',
        stages: [
          { key: 'critical', severity: 'critical', sustain: R.gas.criticalSustain, cond: (i) => max > 0 && v[i] >= R.gas.criticalFraction * max - EPS },
          {
            key: 'warning', severity: 'warning', sustain: R.gas.warnSustain,
            cond: (i) => {
              const b = base(i);
              return !Number.isNaN(b) && v[i] >= b + R.gas.aboveBaseline - EPS;
            },
          },
        ],
      }];
    }

    default:
      return [];
  }
}

/**
 * Sensor-offline episodes of a synthetic sensor: runs of missing grid samples.
 * The gap is counted from the last good sample (three missing samples = 15 min).
 * A run that reaches back to the start of the window is flagged `leading`.
 * A live reading after the grid ends the run that is still in progress.
 */
function offlineEpisodes(sensor: SensorConfig, values: Float64Array, count: number): Episode[] {
  const episodes: Episode[] = [];
  const n = count;
  const liveBack = values.length > count && !Number.isNaN(values[count]);
  let i = 0;
  while (i < n) {
    if (!Number.isNaN(values[i])) {
      i++;
      continue;
    }
    let end = i;
    while (end + 1 < n && Number.isNaN(values[end + 1])) end++;
    const warnIdx = i + RULES.offline.warnGapSteps - 1;
    if (warnIdx <= end) {
      const fired: Record<string, number> = { warning: warnIdx };
      let severity: Severity = 'warning';
      const criticalIdx = i + RULES.offline.fireCriticalGapSteps - 1;
      if (sensor.type === SensorType.FIRE && criticalIdx <= end) {
        fired.critical = criticalIdx;
        severity = 'critical';
      }
      episodes.push({
        startIdx: i,
        detectIdx: warnIdx,
        clearIdx: end + 1 < n ? end + 1 : liveBack ? n : null,
        lastIdx: end,
        severity,
        fired,
        ...(i === 0 ? { leading: true } : {}),
      });
    }
    i = end + 1;
  }
  return episodes;
}

/**
 * Sensor-offline episodes of a sensor on real readings: the silence is
 * measured from the timestamp of the last reading to the end of each bucket
 * ("now" for the bucket still open).
 */
function realOfflineEpisodes(sensor: SensorConfig, reporting: RealReporting, count: number): Episode[] {
  const episodes: Episode[] = [];
  const { gapMs, offlineAfterMs } = reporting;
  const criticalAfter = Math.max(RULES.offline.fireCriticalGapSteps * 300_000, offlineAfterMs);
  let i = 0;
  while (i < count) {
    if (gapMs[i] < offlineAfterMs) {
      i++;
      continue;
    }
    let end = i;
    while (end + 1 < count && gapMs[end + 1] >= offlineAfterMs) end++;
    const fired: Record<string, number> = { warning: i };
    let severity: Severity = 'warning';
    if (sensor.type === SensorType.FIRE) {
      for (let k = i; k <= end; k++) {
        if (gapMs[k] >= criticalAfter) {
          fired.critical = k;
          severity = 'critical';
          break;
        }
      }
    }
    episodes.push({
      startIdx: i,
      detectIdx: i,
      clearIdx: end + 1 < count ? end + 1 : null,
      lastIdx: end,
      severity,
      fired,
      ...(gapMs[i] === Infinity ? { leading: true } : {}),
    });
    i = end + 1;
  }
  return episodes;
}

// ─── Building index ──────────────────────────────────────────────────────────

export interface SensorLocation {
  sensor: SensorConfig;
  floor: FloorConfig;
  structure?: StructureConfig;
}

interface BuildingIndex {
  sensors: Map<string, SensorLocation>;
}

const indexCache = new WeakMap<BuildingConfig, BuildingIndex>();

export function indexBuilding(building: BuildingConfig): BuildingIndex {
  let index = indexCache.get(building);
  if (!index) {
    const structures = new Map((building.structures ?? []).map((s) => [s.id, s]));
    const sensors = new Map<string, SensorLocation>();
    for (const floor of building.floors) {
      const structure = floor.structureId ? structures.get(floor.structureId) : undefined;
      for (const sensor of floor.sensors) sensors.set(sensor.id, { sensor, floor, structure });
    }
    index = { sensors };
    indexCache.set(building, index);
  }
  return index;
}

/** A handful of other points worth checking: same floor first, then the same system on neighbouring floors. */
function relatedSensors(building: BuildingConfig, loc: SensorLocation): string[] {
  const { sensor, floor } = loc;
  const ids: string[] = [];
  const add = (id: string) => {
    if (id !== sensor.id && !ids.includes(id)) ids.push(id);
  };
  floor.sensors.filter((s) => s.type === sensor.type).slice(0, 4).forEach((s) => add(s.id));
  const neighbours = building.floors
    .filter((f) => f.id !== floor.id && f.structureId === floor.structureId)
    .sort((a, b) => Math.abs(a.number - floor.number) - Math.abs(b.number - floor.number))
    .slice(0, 2);
  for (const f of neighbours) {
    const match = f.sensors.find((s) => s.type === sensor.type && s.role === sensor.role) ?? f.sensors.find((s) => s.type === sensor.type);
    if (match && ids.length < 5) add(match.id);
  }
  for (const s of floor.sensors) {
    if (ids.length >= 6) break;
    if (s.type !== sensor.type && (s.type === SensorType.ELECTRICAL || s.type === SensorType.HVAC || s.type === SensorType.WATER)) add(s.id);
  }
  return ids.slice(0, 6);
}

/** Which MEP system feeds a sensor of a given type. */
const SYSTEM_FOR: Record<SensorType, SensorType> = {
  [SensorType.HVAC]: SensorType.HVAC,
  [SensorType.ELECTRICAL]: SensorType.ELECTRICAL,
  [SensorType.WATER]: SensorType.WATER,
  [SensorType.GAS]: SensorType.GAS,
  [SensorType.FIRE]: SensorType.WATER, // sprinkler / standpipe water supply
  [SensorType.ELEVATOR]: SensorType.ELECTRICAL,
  [SensorType.SECURITY]: SensorType.ELECTRICAL,
  [SensorType.LIGHTING]: SensorType.ELECTRICAL,
};

/** MEP nodes of the sensor's system on the same floor (else the nearest one), followed upstream to the source. */
function relatedNodes(building: BuildingConfig, loc: SensorLocation): string[] {
  const system = building.systems.find((s) => s.type === SYSTEM_FOR[loc.sensor.type]);
  if (!system || system.nodes.length === 0) return [];
  const p = loc.sensor.position;
  const distance = (n: (typeof system.nodes)[number]) =>
    (n.position.x - p.x) ** 2 + (n.position.y - p.y) ** 2 + (n.position.z - p.z) ** 2;
  const sameFloor = system.nodes.filter((n) => n.floor === loc.floor.number).sort((a, b) => distance(a) - distance(b));
  const seeds = sameFloor.length > 0 ? sameFloor.slice(0, 2) : [...system.nodes].sort((a, b) => distance(a) - distance(b)).slice(0, 1);
  const ids = seeds.map((n) => n.id);
  let cursor = ids[0];
  for (let hop = 0; hop < 3 && ids.length < 5; hop++) {
    const pipe = system.pipes.find((x) => x.toNode === cursor);
    if (!pipe) break;
    cursor = pipe.fromNode;
    if (!ids.includes(cursor)) ids.push(cursor);
  }
  return ids;
}

// ─── Detection ───────────────────────────────────────────────────────────────

/**
 * A fault episode that was recorded when it was first detected (alert
 * registry). Passed in as plain data so the engine stays pure.
 */
export interface KnownEpisode {
  id: string;
  sensorId: string;
  faultType: FaultType;
  /** Epoch ms. */
  startedAt: number;
  detectedAt: number;
  /** Set once the fault has cleared. */
  clearedAt?: number;
  severity: Severity;
  /**
   * The sensor's normal daily pattern from the 24 h before the episode: one
   * value per 5-minute slot of the day (slot 0 = 00:00 UTC), null where unknown.
   */
  baseline?: Array<number | null>;
}

/**
 * A time span whose samples are known to be a fault (so they are never used as
 * baseline), with the sensor's normal daily pattern from before it. From `from`
 * until 24 h after `to` the pattern is the baseline. See `holds.ts`.
 */
export interface BaselineHold {
  sensorId: string;
  /** Epoch ms. */
  from: number;
  to?: number;
  /** One value per 5-minute slot of the day (slot 0 = 00:00 UTC), null where unknown. */
  pattern: Array<number | null>;
}

export interface DetectionContext {
  building: BuildingConfig;
  series: BuildingSeries;
  location: SensorLocation;
  /** Grid samples, followed by the live reading when the series has one. */
  values: Float64Array;
  episode: Episode;
  faultType: FaultType;
  /** Timestamp (epoch ms) of sample i (i = series.count is the live reading). */
  timeOf: (i: number) => number;
  baseline: (i: number) => number;
  /** Latest sample, null when the last three samples are missing. */
  currentValue: number | null;
  /** When the episode started / was first detected (epoch ms) — may be before the window for a recorded episode. */
  startedAt: number;
  detectedAt: number;
}

export interface DetectionResult {
  alerts: Alert[];
  /** Alert id → pre-episode daily baseline pattern, for sensors whose rules use a baseline (see `KnownEpisode.baseline`). */
  baselines: Map<string, Array<number | null>>;
}

/** After an episode, the recorded baseline stays in force this long (24 h + the ± 30 min window). */
const FROZEN_AFTER_MS = 24 * 3_600_000 + RULES.baselineHalfWindowSteps * 300_000;

const USES_BASELINE = (sensor: SensorConfig) =>
  sensor.type === SensorType.WATER || sensor.type === SensorType.ELECTRICAL || sensor.type === SensorType.GAS ||
  sensor.type === SensorType.ELEVATOR || (sensor.type === SensorType.HVAC && (sensor.role === 'cold-storage' || sensor.role === 'chilled-water'));

/**
 * Detect fault episodes.
 *
 * Without `known` episodes: every episode that touches the last 24 h of the
 * window; the earlier 24 h provide the baseline and let an episode's start be
 * traced back.
 *
 * With `known` (recorded) episodes:
 *  - an episode in the window that continues a recorded one keeps its id,
 *    `startedAt` and `detectedAt`, however long it has lasted;
 *  - samples of recorded episodes are never used as baseline, and from the
 *    start of an episode until 24 h after it the baseline is the recorded
 *    pre-episode pattern;
 *  - a sensor silent for the whole window continues its recorded offline episode.
 */
export function detect(
  building: BuildingConfig,
  series: BuildingSeries,
  known: KnownEpisode[] = [],
  holds: BaselineHold[] = [],
): DetectionResult {
  const alerts: Alert[] = [];
  const baselines = new Map<string, Array<number | null>>();
  const index = indexBuilding(building);
  const scanStart = series.count - 1 - DAY_STEPS;
  const count = series.count;
  const live = series.live;
  const step = series.step;
  // Sample `count` is the live reading, when there is one.
  const timeOf = (i: number) => (i >= count && live ? live.time : series.start + i * step);
  const slotOf = (t: number) => (((Math.round(t / step) % DAY_STEPS) + DAY_STEPS) % DAY_STEPS);

  const knownBySensor = new Map<string, KnownEpisode[]>();
  for (const k of known) {
    const list = knownBySensor.get(k.sensorId);
    if (list) list.push(k);
    else knownBySensor.set(k.sensorId, [k]);
  }

  for (const location of index.sensors.values()) {
    const { sensor, floor, structure } = location;
    const grid = series.values.get(sensor.id);
    if (!grid) continue;
    const liveValue = live?.values.get(sensor.id);
    let values = grid;
    if (liveValue !== undefined) {
      values = new Float64Array(count + 1);
      values.set(grid);
      values[count] = liveValue;
    }
    const recorded = (knownBySensor.get(sensor.id) ?? []).slice().sort((a, b) => a.startedAt - b.startedAt);
    const reporting = series.reporting?.get(sensor.id);

    // Samples that belong to a fault episode are never used as baseline.
    const exclude = new Uint8Array(values.length);
    let excluded = false;
    const excludeSpan = (fromIdx: number, toIdx: number) => {
      for (let i = Math.max(0, fromIdx); i <= Math.min(values.length - 1, toIdx); i++) {
        exclude[i] = 1;
        excluded = true;
      }
    };
    // Spans with a known pre-fault pattern: declared holds first, then recorded episodes.
    const frozen: Array<{ from: number; to?: number; pattern: Array<number | null> }> = [];
    for (const h of holds) {
      if (h.sensorId === sensor.id) frozen.push(h);
    }
    for (const r of recorded) {
      if (r.baseline) frozen.push({ from: r.startedAt, ...(r.clearedAt !== undefined ? { to: r.clearedAt } : {}), pattern: r.baseline });
    }
    for (const span of [...frozen, ...recorded.map((r) => ({ from: r.startedAt, to: r.clearedAt }))]) {
      const from = Math.ceil((span.from - series.start) / step);
      const to = span.to === undefined ? values.length - 1 : Math.ceil((span.to - series.start) / step) - 1;
      excludeSpan(from, to);
    }
    const makeBaseline = () => {
      const plain = memoBaseline(values, excluded ? exclude : undefined);
      if (frozen.length === 0) return plain;
      // Also asked for samples past the end of the window (breach projection).
      return memoize(values.length, (i) => {
        const t = i === count && live ? live.time : series.start + i * step;
        for (const span of frozen) {
          if (t >= span.from && (span.to === undefined || t <= span.to + FROZEN_AFTER_MS)) {
            const v = span.pattern[slotOf(t)];
            return v === null || v === undefined ? NaN : v;
          }
        }
        return plain(i);
      });
    };

    const evaluate = (baseline: (i: number) => number) => {
      const found: Array<{ faultType: FaultType; episode: Episode }> = [];
      const offline = reporting ? realOfflineEpisodes(sensor, reporting, count) : offlineEpisodes(sensor, values, count);
      for (const episode of offline) found.push({ faultType: 'sensor-offline', episode });
      for (const rule of rulesFor(sensor, values, step, count, baseline)) {
        for (const episode of findEpisodes(values, rule.stages, count)) found.push({ faultType: rule.faultType, episode });
      }
      return found;
    };

    let baseline = makeBaseline();
    let found = evaluate(baseline);
    if (found.length === 0) continue;

    // Episodes found in this window are excluded from the baseline as well; if
    // that changes what the baseline rules can see, evaluate once more.
    if (USES_BASELINE(sensor)) {
      const before = exclude.slice();
      for (const { faultType, episode } of found) {
        if (faultType === 'sensor-offline') continue;
        excludeSpan(episode.startIdx, episode.clearIdx === null ? values.length - 1 : episode.clearIdx - 1);
      }
      let changed = false;
      for (let i = 0; i < count - DAY_STEPS + RULES.baselineHalfWindowSteps + 1 && !changed; i++) changed = exclude[i] !== before[i];
      if (changed) {
        baseline = makeBaseline();
        found = evaluate(baseline);
      }
    }
    if (found.length === 0) continue;

    let currentValue: number | null = null;
    if (liveValue !== undefined && !Number.isNaN(liveValue)) {
      currentValue = liveValue;
    } else if (!reporting || reporting.gapMs[count - 1] < reporting.offlineAfterMs) {
      for (let i = count - 1; i >= count - 3 && i >= 0; i--) {
        if (!Number.isNaN(grid[i])) {
          currentValue = grid[i];
          break;
        }
      }
    }

    // Attach episodes to recorded ones. While a fault stays present, later
    // evaluations belong to the recorded alert for that sensor and fault type:
    // the earliest episode that overlaps the record's time span continues it.
    // (The start an episode shows inside the window can differ from the recorded
    // one — it is cut off at the window start, and trend rules need a few hours
    // of samples before they can see it again — which is why the record, not
    // the window, defines the identity.)
    const taken = new Set<KnownEpisode>();
    for (const { faultType, episode } of found) {
      let record: KnownEpisode | undefined;
      const episodeStart = timeOf(episode.startIdx);
      const episodeEnd = episode.clearIdx === null ? Infinity : timeOf(episode.clearIdx);
      for (const r of recorded) {
        if (r.faultType !== faultType || taken.has(r)) continue;
        if (episodeEnd > r.startedAt && episodeStart < (r.clearedAt ?? Infinity)) {
          record = r;
          break;
        }
      }
      if (record) taken.add(record);

      if (!record) {
        // Unrecorded: only the last 24 h are scanned; an unexplained silence at
        // the start of the window is an alert only when it spans the whole window.
        if (episode.lastIdx < scanStart) continue;
        if (episode.leading && !(episode.startIdx === 0 && episode.lastIdx >= count - 1)) continue;
      }

      const startMs = record ? record.startedAt : timeOf(episode.startIdx);
      const detectMs = record ? record.detectedAt : timeOf(episode.detectIdx);
      const severity: Severity =
        record && SEVERITY_RANK[record.severity] > SEVERITY_RANK[episode.severity] ? record.severity : episode.severity;
      const graded: Episode = severity === episode.severity ? episode : { ...episode, severity };
      const startedAt = new Date(startMs).toISOString();
      const id = record ? record.id : `${faultType}:${sensor.id}:${startedAt}`;
      // Normal value of a sample: its baseline, or — where that would be the fault itself — the day before.
      const base = baseline;
      const normal = (k: number) => {
        const b = base(k);
        return Number.isNaN(b) ? baselineAt(values, k - DAY_STEPS, excluded ? exclude : undefined) : b;
      };
      const text = describeAlert({
        building, series, location, values, episode: graded, faultType, timeOf, baseline: normal, currentValue,
        startedAt: startMs, detectedAt: detectMs,
      });

      if (!record && USES_BASELINE(sensor)) {
        // The normal daily pattern from the 24 h before the episode, to be recorded with it.
        const pattern: Array<number | null> = new Array(DAY_STEPS).fill(null);
        const startIdx = episode.startIdx;
        const pre = new Uint8Array(values.length);
        for (let i = 0; i < values.length; i++) pre[i] = exclude[i] || i >= startIdx ? 1 : 0;
        for (let i = startIdx; i < startIdx + DAY_STEPS; i++) {
          const b = baselineAt(values, i, pre);
          if (!Number.isNaN(b)) pattern[slotOf(series.start + i * step)] = Math.round(b * 1000) / 1000;
        }
        baselines.set(id, pattern);
      }

      alerts.push({
        id,
        buildingId: building.id,
        faultType,
        severity,
        condition: episode.clearIdx === null ? 'active' : 'cleared',
        workflow: 'new',
        title: text.title,
        summary: text.summary,
        sensorId: sensor.id,
        sensorName: sensor.name,
        sensorType: sensor.type,
        unit: sensor.unit,
        floorId: floor.id,
        floorName: floor.name,
        ...(structure ? { structureId: structure.id, structureName: structure.name } : {}),
        startedAt,
        detectedAt: new Date(detectMs).toISOString(),
        ...(episode.clearIdx !== null ? { clearedAt: new Date(timeOf(episode.clearIdx)).toISOString() } : {}),
        currentValue,
        ...(text.threshold ? { threshold: text.threshold } : {}),
        ...(text.prediction ? { prediction: text.prediction } : {}),
        evidence: text.evidence,
        impact: text.impact,
        runbook: text.runbook,
        relatedSensorIds: relatedSensors(building, location),
        relatedNodeIds: relatedNodes(building, location),
        actions: [],
      });
    }
  }
  return { alerts, baselines };
}

/** The alerts of `detect` (see there). */
export function detectAlerts(
  building: BuildingConfig,
  series: BuildingSeries,
  known: KnownEpisode[] = [],
  holds: BaselineHold[] = [],
): Alert[] {
  return detect(building, series, known, holds).alerts;
}
