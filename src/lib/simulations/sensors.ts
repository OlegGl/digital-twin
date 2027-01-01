/**
 * What the monitoring rules would make of a sensor that is taken to read a
 * given value (or to be offline) for a while — WITHOUT raising anything.
 *
 * The real detection (`src/lib/monitoring/engine.ts`, pure) is run on a series
 * held in memory: the point's usual generated pattern with the forced reading
 * laid over it. The engine is given exactly the shape it sees in operation —
 * 48 hours on the 5-minute grid — evaluated 24 hours after the reading begins,
 * so every rule has had its time to fire (the slowest needs 6 hours) and each
 * time of day has been seen once. Nothing is stored: no alert, no registry
 * entry, no simulator run, no cookie.
 *
 * Limits, stated with every outcome:
 *  - the check covers the first 24 hours of the reading;
 *  - the usual pattern is the twin's generated telemetry, also for a point that is fed real readings;
 *  - only this point moves: the plant model and the other points do not react to it.
 */
import { createTelemetrySampler } from '@/data/telemetry';
import { SensorType } from '@/types';
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import { detectAlerts, indexBuilding, type BaselineHold } from '@/lib/monitoring/engine';
import { RULES, SEVERITY_RANK, baselineAt } from '@/lib/monitoring/rules';
import { DAY_STEPS, STEP_MS, WINDOW_MS, WINDOW_SAMPLES, type BuildingSeries } from '@/lib/monitoring/series';
import type { CatalogSensor, SensorAlarm, SensorItem, SensorOutcome } from './types';
import type { ItemSpan } from './window';

/** Hours after the start of a forced reading at which the rules are evaluated. */
export const SENSOR_CHECK_HOURS = 24;

type AlarmLimit = CatalogSensor['alarmLimits'][number];

/** The fixed levels at which the rules alarm on a point's value, and the rules that have no fixed level. */
export function alarmLimitsOf(sensor: SensorConfig): { limits: AlarmLimit[]; note: string | null } {
  const u = sensor.unit;
  const limit = (severity: AlarmLimit['severity'], direction: AlarmLimit['direction'], value: number, what: string): AlarmLimit =>
    ({ severity, direction, value: Math.round(value * 100) / 100, label: `${what} ${Math.round(value * 100) / 100} ${u}` });
  switch (sensor.type) {
    case SensorType.HVAC: {
      const role = sensor.role ?? 'zone-temp';
      if (role === 'zone-temp') {
        const high = sensor.alarm?.high ?? RULES.zoneTemp.defaultHigh;
        const low = sensor.alarm?.low ?? RULES.zoneTemp.defaultLow;
        return {
          limits: [
            limit('warning', 'above', high, 'Warning above'),
            limit('critical', 'above', high + RULES.zoneTemp.criticalBeyond, 'Critical from'),
            limit('warning', 'below', low, 'Warning below'),
            limit('critical', 'below', low - RULES.zoneTemp.criticalBeyond, 'Critical from'),
          ],
          note: 'The reading has to stay there for 30 minutes.',
        };
      }
      if (role === 'cold-storage' || role === 'chilled-water') {
        return {
          limits: [limit('critical', 'above', sensor.alarm?.high ?? sensor.max, 'Critical above')],
          note: 'A warning is raised earlier when the reading is rising towards that limit.',
        };
      }
      return { limits: [], note: null };
    }
    case SensorType.WATER:
      return {
        limits: sensor.max > 0 ? [limit('critical', 'above', RULES.waterLeak.burstFraction * sensor.max, 'Critical from')] : [],
        note: `A warning is raised when the flow stays ${RULES.waterLeak.aboveBaseline} ${u} above its usual level for the time of day for an hour.`,
      };
    case SensorType.ELECTRICAL:
      if (!(sensor.max > 0)) return { limits: [], note: null };
      return {
        limits: [
          limit('warning', 'above', RULES.overload.warnFraction * sensor.max, 'Warning from'),
          limit('critical', 'above', RULES.overload.criticalFraction * sensor.max, 'Critical from'),
        ],
        note: 'A critical alarm is also raised when it reads next to nothing at a time it usually carries load (power loss).',
      };
    case SensorType.FIRE:
      return { limits: [limit('critical', 'above', RULES.fire.alarmValue, 'Alarm at')], note: null };
    case SensorType.GAS:
      return {
        limits: sensor.max > 0 ? [limit('critical', 'above', RULES.gas.criticalFraction * sensor.max, 'Critical from')] : [],
        note: `A warning is raised when it stays ${RULES.gas.aboveBaseline} ${u} above its usual level for the time of day for 30 minutes.`,
      };
    case SensorType.ELEVATOR:
      return { limits: [], note: 'An alarm is raised when the reading stops changing, or sits at 0 at a time the car is usually in use.' };
    default:
      return { limits: [], note: null };
  }
}

export interface SensorItemSpan {
  item: SensorItem;
  span: ItemSpan;
}

const readingText = (item: SensorItem, unit: string) =>
  item.reading.kind === 'offline' ? 'not reporting' : `reading ${item.reading.value}${unit ? ` ${unit}` : ''}`;

/**
 * The outcome of each sensor item. `all` are every sensor item of the
 * simulation with its span, in list order: where two items force the same
 * point at the same time, the later one in the list wins.
 */
export function sensorOutcomes(building: BuildingConfig, all: SensorItemSpan[], clock: (ms: number) => string): SensorOutcome[] {
  const index = indexBuilding(building);
  return all.flatMap(({ item, span }): SensorOutcome[] => {
    const location = index.sensors.get(item.sensorId);
    if (!location) return [];
    const { sensor, floor, structure } = location;

    // The engine's own shape: 48 h on the 5-minute grid, ending 24 h after the reading begins.
    const end = Math.floor(span.from / STEP_MS) * STEP_MS + SENSOR_CHECK_HOURS * 3_600_000;
    const start = end - WINDOW_MS;
    const count = WINDOW_SAMPLES;
    const sample = createTelemetrySampler(sensor.id, sensor.type, sensor);
    const normal = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const v = sample(start + i * STEP_MS);
      normal[i] = v === null ? NaN : v;
    }
    const values = normal.slice();
    let firstForced = Infinity;
    for (const other of all) {
      if (other.item.sensorId !== item.sensorId) continue;
      for (let i = 0; i < count; i++) {
        const t = start + i * STEP_MS;
        if (t < other.span.from || t >= other.span.to) continue;
        values[i] = other.item.reading.kind === 'offline' ? NaN : other.item.reading.value;
        firstForced = Math.min(firstForced, t);
      }
    }

    // The point's usual daily pattern from before the reading: the forced samples must not become their own baseline.
    const pattern: Array<number | null> = new Array(DAY_STEPS).fill(null);
    const slotOf = (t: number) => (((Math.round(t / STEP_MS) % DAY_STEPS) + DAY_STEPS) % DAY_STEPS);
    for (let i = DAY_STEPS; i < 2 * DAY_STEPS; i++) {
      const b = baselineAt(normal, i);
      if (!Number.isNaN(b)) pattern[slotOf(start + i * STEP_MS)] = Math.round(b * 1000) / 1000;
    }
    const holds: BaselineHold[] = Number.isFinite(firstForced) ? [{ sensorId: sensor.id, from: firstForced, pattern }] : [];
    const series: BuildingSeries = {
      start, end, step: STEP_MS, count, values: new Map([[sensor.id, values]]), realSensorIds: new Set(),
    };

    const alarms: SensorAlarm[] = detectAlerts(building, series, [], holds)
      .filter((a) => a.sensorId === sensor.id)
      // Only what overlaps this item's own reading.
      .filter((a) => Date.parse(a.startedAt) < span.to && (a.clearedAt === undefined || Date.parse(a.clearedAt) > span.from))
      .sort((x, y) => SEVERITY_RANK[y.severity] - SEVERITY_RANK[x.severity] || Date.parse(x.detectedAt) - Date.parse(y.detectedAt))
      .map((a) => ({
        faultType: a.faultType,
        severity: a.severity,
        title: a.title,
        summary: a.summary,
        startedAt: a.startedAt,
        detectedAt: a.detectedAt,
        clearedAt: a.clearedAt ?? null,
        threshold: a.threshold ?? null,
        evidence: a.evidence,
      }));

    const what = `${sensor.name} ${readingText(item, sensor.unit)}`;
    const longer = span.to > end;
    const covers = longer
      ? ` Checked for the first ${SENSOR_CHECK_HOURS} hours of the reading; an alarm that is still there then stays for as long as the reading does.`
      : '';
    const { limits, note: ruleNote } = alarmLimitsOf(sensor);
    const noRule = item.reading.kind === 'value' && limits.length === 0 && ruleNote === null
      ? ' This kind of point has no alarm rule on its value: only a point that stops reporting is watched.'
      : '';
    const note = alarms.length === 0
      ? `${what}: the monitoring rules would raise no alarm.${noRule}${covers}`
      : `${what}: the monitoring rules would raise ${alarms.length === 1 ? 'an alarm' : `${alarms.length} alarms`} — ${alarms[0].severity}, from ${clock(Date.parse(alarms[0].detectedAt))}.${covers}`;

    return [{
      itemId: item.id,
      sensorId: sensor.id,
      sensorName: sensor.name,
      sensorType: sensor.type,
      unit: sensor.unit,
      floorId: floor.id,
      floorName: floor.name,
      structureId: structure?.id ?? null,
      structureName: structure?.name ?? null,
      reading: item.reading,
      from: span.from,
      to: span.to,
      checkedTo: Math.min(end, Math.max(span.to, span.from)),
      alarms,
      note,
    }];
  });
}
