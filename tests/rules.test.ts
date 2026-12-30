/**
 * Spec §3: the ten rules, their sustain times and thresholds, exercised on
 * hand-built series (healthy synthetic telemetry with a fault written in).
 */
import { describe, expect, it } from 'vitest';
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import { detectAlerts } from '@/lib/monitoring/engine';
import { baselineAt } from '@/lib/monitoring/rules';
import { buildSeries, DAY_STEPS, STEP_MS, WINDOW_SAMPLES, type BuildingSeries } from '@/lib/monitoring/series';
import type { Alert } from '@/lib/monitoring/types';
import { SensorType } from '@/types';
import { DAY0, HOUR } from './helpers';

const pos = { x: 0, y: 0, z: 0 };
const sensor = (id: string, type: SensorType, min: number, max: number, extra: Partial<SensorConfig> = {}): SensorConfig => ({
  id, name: id, type, position: pos, unit: 'u', min, max, status: 'normal', ...extra,
});

const SENSORS = {
  zone: sensor('t-zone', SensorType.HVAC, 60, 85, { role: 'zone-temp', alarm: { low: 62, high: 80 } }),
  zoneDefault: sensor('t-zone-default', SensorType.HVAC, 65, 78),
  cold: sensor('t-cold', SensorType.HVAC, -12, 2, { role: 'cold-storage', alarm: { high: 5 } }),
  cooler: sensor('t-cooler', SensorType.HVAC, 32, 42, { role: 'cold-storage', alarm: { high: 41 } }),
  chw: sensor('t-chw', SensorType.HVAC, 38, 50, { role: 'chilled-water', alarm: { high: 48 } }),
  process: sensor('t-process', SensorType.HVAC, 140, 180, { role: 'process-temp' }),
  water: sensor('t-water', SensorType.WATER, 0, 30),
  elec: sensor('t-elec', SensorType.ELECTRICAL, 0, 150),
  fire: sensor('t-fire', SensorType.FIRE, 0, 1),
  elev: sensor('t-elev', SensorType.ELEVATOR, 0, 100),
  gas: sensor('t-gas', SensorType.GAS, 0, 8),
  light: sensor('t-light', SensorType.LIGHTING, 0, 800),
};

const building: BuildingConfig = {
  id: 'test-building', name: 'Test', address: '', type: 'mixed-use',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  defaultView: { cameraPosition: [0, 0, 0], cameraTarget: [0, 0, 0] },
  floors: [{
    id: 'f1', number: 1, name: 'Level 1', type: 'commercial', height: 12,
    outline: [[0, 0], [1, 0], [1, 1]], sqft: 100, sensors: Object.values(SENSORS),
  }],
  systems: [],
};

// 12:00 UTC: commute and business hours are behind us in the last few hours of the window.
const NOW = DAY0 + 12 * HOUR;
const LAST = WINDOW_SAMPLES - 1;

/** Healthy series with `write(values, last)` applied to one sensor. */
function run(sensorId: string, write: (values: Float64Array, last: number, series: BuildingSeries) => void, now = NOW): Alert[] {
  const series = buildSeries(building, now);
  write(series.values.get(sensorId)!, LAST, series);
  return detectAlerts(building, series);
}

/** Set the last `count` samples (ending `endOffset` samples before the end). */
function tail(values: Float64Array, count: number, value: number | ((i: number) => number), endOffset = 0) {
  for (let i = LAST - endOffset - count + 1; i <= LAST - endOffset; i++) {
    values[i] = typeof value === 'function' ? value(i) : value;
  }
}

const timeOf = (series: { start: number }, i: number) => new Date(series.start + i * STEP_MS).toISOString();

describe('healthy test building', () => {
  it('raises nothing', () => {
    expect(detectAlerts(building, buildSeries(building, NOW))).toEqual([]);
  });
});

describe('1. hvac-zone-temp', () => {
  it('above alarm.high: 25 min is not enough, 30 min (6 samples) is a warning', () => {
    expect(run('t-zone', (v) => tail(v, 5, 80.5))).toEqual([]);
    const [a] = run('t-zone', (v) => tail(v, 6, 80.5));
    expect(a.faultType).toBe('hvac-zone-temp');
    expect(a.severity).toBe('warning');
    expect(a.threshold).toMatchObject({ value: 80, direction: 'above' });
    expect(a.startedAt).toBe(new Date(NOW - 25 * 60_000).toISOString());
    expect(a.detectedAt).toBe(new Date(NOW).toISOString());
  });

  it('exactly at the limit is not above it', () => {
    expect(run('t-zone', (v) => tail(v, 12, 80))).toEqual([]);
  });

  it('below alarm.low sustained 30 min is a warning', () => {
    expect(run('t-zone', (v) => tail(v, 5, 61.5))).toEqual([]);
    const [a] = run('t-zone', (v) => tail(v, 6, 61.5));
    expect(a.severity).toBe('warning');
    expect(a.threshold).toMatchObject({ value: 62, direction: 'below' });
  });

  it('≥ 5 °F beyond the limit sustained 30 min is critical; 4.9 °F is not', () => {
    expect(run('t-zone', (v) => tail(v, 12, 84.9))[0].severity).toBe('warning');
    expect(run('t-zone', (v) => { tail(v, 12, 84); tail(v, 5, 85); })[0].severity).toBe('warning');
    expect(run('t-zone', (v) => { tail(v, 12, 84); tail(v, 6, 85); })[0].severity).toBe('critical');
    expect(run('t-zone', (v) => tail(v, 6, 57))[0].severity).toBe('critical');
  });

  it('defaults to 62 / 80 °F when the sensor has no role and no alarm limits', () => {
    expect(run('t-zone-default', (v) => tail(v, 6, 79.9))).toEqual([]);
    const [a] = run('t-zone-default', (v) => tail(v, 6, 80.1));
    expect(a.faultType).toBe('hvac-zone-temp');
    expect(a.threshold?.value).toBe(80);
    expect(run('t-zone-default', (v) => tail(v, 6, 61.9))[0].threshold?.value).toBe(62);
  });

  it('does not apply to process-temp points', () => {
    expect(run('t-process', (v) => tail(v, 24, 250))).toEqual([]);
  });
});

describe('2. refrigeration-loss', () => {
  it('above alarm.high: 10 min is not enough, 15 min (3 samples) is critical', () => {
    expect(run('t-cold', (v) => tail(v, 2, 6))).toEqual([]);
    const [a] = run('t-cold', (v) => tail(v, 3, 6));
    expect(a.faultType).toBe('refrigeration-loss');
    expect(a.severity).toBe('critical');
    expect(a.threshold).toMatchObject({ value: 5, direction: 'above' });
    expect(a.prediction).toBeUndefined();
  });

  it('predictive: ≥ 2 °F above baseline and trending to the limit within 2 h is a warning with a prediction', () => {
    // + 1 °F per 5 min from −5 °F: three samples up, limit 5 °F is ~ 35 min away.
    const [a] = run('t-cold', (v) => tail(v, 4, (i) => -5 + (i - (LAST - 3)) * 1));
    expect(a.severity).toBe('warning');
    expect(a.prediction).toBeDefined();
    expect(a.prediction!.threshold).toBe(5);
    const ahead = new Date(a.prediction!.breachAt).getTime() - NOW;
    expect(ahead).toBeGreaterThan(0);
    expect(ahead).toBeLessThanOrEqual(2 * HOUR);
  });

  it('predictive: a slow rise that would take longer than 2 h is not flagged', () => {
    // + 0.1 °F per 5 min (1.2 °F/h): from −2.6 °F the limit is > 6 h away.
    expect(run('t-cold', (v) => tail(v, 12, (i) => -2.6 + (i - LAST) * 0.1))).toEqual([]);
  });

  it('predictive: less than 2 °F above baseline is not flagged', () => {
    // A dairy cooler (limit 41 °F) rising ~ 4 °F/h: the limit is well under 2 h away,
    // so the only thing holding the rule back is the 2 °F-above-baseline condition.
    const rise = [1.0, 1.5, 1.9];
    const write = (v: Float64Array) => tail(v, 3, (i) => baselineAt(v, i) + rise[i - (LAST - 2)]);
    expect(run('t-cooler', write)).toEqual([]);
    rise[2] = 2;
    const [a] = run('t-cooler', write);
    expect(a.faultType).toBe('refrigeration-loss');
    expect(a.severity).toBe('warning');
  });
});

describe('3. chiller-degradation', () => {
  it('above alarm.high: 25 min is not enough, 30 min is critical', () => {
    expect(run('t-chw', (v) => tail(v, 5, 48.5))).toEqual([]);
    const [a] = run('t-chw', (v) => tail(v, 6, 48.5));
    expect(a.faultType).toBe('chiller-degradation');
    expect(a.severity).toBe('critical');
  });

  it('predictive: needs a 6 h trend of at least 0.2 °F/h', () => {
    const drift = (perHour: number) => (v: Float64Array) => {
      for (let i = LAST - 72; i <= LAST; i++) v[i] += (perHour * (i - (LAST - 72))) / 12;
    };
    // 0.15 °F/h for 6 h: + 0.9 °F — neither 1 °F above baseline nor steep enough.
    expect(run('t-chw', drift(0.15))).toEqual([]);
    // 0.3 °F/h for 6 h: + 1.8 °F, 46 °F now, limit in ~ 7 h.
    const [a] = run('t-chw', drift(0.3));
    expect(a.severity).toBe('warning');
    expect(a.prediction).toBeDefined();
    const ahead = (new Date(a.prediction!.breachAt).getTime() - NOW) / HOUR;
    expect(ahead).toBeGreaterThan(5);
    expect(ahead).toBeLessThan(9);
  });
});

describe('4. water-leak', () => {
  const above = (delta: number) => (v: Float64Array, count: number) => tail(v, count, (i) => baselineAt(v, i) + delta);

  it('baseline + 3 GPM: 55 min is not enough, 60 min (12 samples) is a warning', () => {
    expect(run('t-water', (v) => above(3)(v, 11))).toEqual([]);
    const [a] = run('t-water', (v) => above(3)(v, 12));
    expect(a.faultType).toBe('water-leak');
    expect(a.severity).toBe('warning');
    expect(a.threshold?.direction).toBe('above');
  });

  it('baseline + 2.9 GPM is not a leak', () => {
    expect(run('t-water', (v) => above(2.9)(v, 36))).toEqual([]);
  });

  it('≥ 90 % of rating: 5 min is not enough, 10 min is critical (burst)', () => {
    expect(run('t-water', (v) => tail(v, 1, 27))).toEqual([]);
    const [a] = run('t-water', (v) => tail(v, 2, 27));
    expect(a.severity).toBe('critical');
    expect(a.threshold).toMatchObject({ value: 27, direction: 'above' });
    expect(run('t-water', (v) => tail(v, 2, 26.9))).toEqual([]);
  });

  it('a leak that turns into a burst is the same alert, escalated', () => {
    const [warning] = run('t-water', (v) => above(4)(v, 14));
    const [burst] = run('t-water', (v) => { above(4)(v, 14); tail(v, 2, 28); });
    expect(warning.severity).toBe('warning');
    expect(burst.severity).toBe('critical');
    expect(burst.id).toBe(warning.id);
  });
});

describe('5. electrical-overload', () => {
  it('≥ 80 % of rating: 25 min is not enough, 30 min is a warning', () => {
    expect(run('t-elec', (v) => tail(v, 5, 120))).toEqual([]);
    const [a] = run('t-elec', (v) => tail(v, 6, 120));
    expect(a.faultType).toBe('electrical-overload');
    expect(a.severity).toBe('warning');
    expect(a.threshold).toMatchObject({ value: 120, direction: 'above' });
    expect(run('t-elec', (v) => tail(v, 24, 119.9))).toEqual([]);
  });

  it('≥ 95 % of rating: 5 min is not enough, 10 min is critical — same alert as the warning', () => {
    const [warning] = run('t-elec', (v) => { tail(v, 8, 125); tail(v, 1, 142.5); });
    expect(warning.severity).toBe('warning');
    const [critical] = run('t-elec', (v) => { tail(v, 8, 125); tail(v, 2, 142.5); });
    expect(critical.severity).toBe('critical');
    expect(critical.id).toBe(warning.id);
    expect(critical.threshold?.value).toBe(142.5);
  });

  it('95 % for 10 min is critical on its own, before 30 min have passed', () => {
    const [a] = run('t-elec', (v) => tail(v, 2, 145));
    expect(a.severity).toBe('critical');
  });
});

describe('6. power-loss', () => {
  it('≤ 2 % of rating: 5 min is not enough, 10 min is critical', () => {
    expect(run('t-elec', (v) => tail(v, 1, 0))).toEqual([]);
    const [a] = run('t-elec', (v) => tail(v, 2, 3));
    expect(a.faultType).toBe('power-loss');
    expect(a.severity).toBe('critical');
    expect(a.threshold?.direction).toBe('below');
    expect(run('t-elec', (v) => tail(v, 12, 3.1))).toEqual([]);
  });

  it('only when the baseline is ≥ 10 % of rating', () => {
    // Yesterday at this time the panel was idle at 9 % of rating: 0 kW today is not a power loss.
    expect(run('t-elec', (v) => {
      for (let i = LAST - DAY_STEPS - 12; i <= LAST - DAY_STEPS + 6; i++) v[i] = 13.5;
      tail(v, 4, 0);
    })).toEqual([]);
  });
});

describe('7. sensor-offline', () => {
  it('no sample for 10 min is not enough; 15 min is a warning', () => {
    expect(run('t-light', (v) => tail(v, 2, NaN))).toEqual([]);
    const [a] = run('t-light', (v) => tail(v, 3, NaN));
    expect(a.faultType).toBe('sensor-offline');
    expect(a.severity).toBe('warning');
    expect(a.condition).toBe('active');
    expect(a.currentValue).toBeNull();
    expect(a.threshold).toBeUndefined();
  });

  it('applies to every sensor type', () => {
    for (const s of Object.values(SENSORS)) {
      expect(run(s.id, (v) => tail(v, 3, NaN)).map((a) => `${a.faultType} ${a.sensorId}`)).toEqual([`sensor-offline ${s.id}`]);
    }
  });

  it('stays a warning on a non-fire sensor however long; a FIRE sensor is critical at 60 min', () => {
    expect(run('t-light', (v) => tail(v, 100, NaN))[0].severity).toBe('warning');
    expect(run('t-fire', (v) => tail(v, 11, NaN))[0].severity).toBe('warning');
    const [a] = run('t-fire', (v) => tail(v, 12, NaN));
    expect(a.severity).toBe('critical');
    expect(a.faultType).toBe('sensor-offline');
  });

  it('clears when samples return', () => {
    const [a] = run('t-water', (v) => tail(v, 6, NaN, 4));
    expect(a.condition).toBe('cleared');
    expect(a.clearedAt).toBe(new Date(NOW - 15 * 60_000).toISOString());
    expect(typeof a.currentValue).toBe('number');
  });

  it('no other rule fires on missing data', () => {
    // Out-of-range samples interrupted by gaps never add up to a sustained fault.
    const alerts = run('t-zone', (v) => { tail(v, 9, 82); tail(v, 3, NaN, 3); });
    expect(alerts.map((a) => a.faultType)).toEqual(['sensor-offline']);
    // A panel that stops reporting is offline, not a power loss.
    expect(run('t-elec', (v) => tail(v, 30, NaN)).map((a) => a.faultType)).toEqual(['sensor-offline']);
    expect(run('t-elev', (v) => tail(v, 30, NaN)).map((a) => a.faultType)).toEqual(['sensor-offline']);
  });
});

describe('8. fire-alarm', () => {
  it('any sample ≥ 1 is critical with no delay', () => {
    const [a] = run('t-fire', (v) => tail(v, 1, 1));
    expect(a.faultType).toBe('fire-alarm');
    expect(a.severity).toBe('critical');
    expect(a.detectedAt).toBe(a.startedAt);
    expect(a.detectedAt).toBe(new Date(NOW).toISOString());
  });

  it('a single past sample is reported as a cleared alarm that still needs to be seen', () => {
    const [a] = run('t-fire', (v) => tail(v, 1, 1, 10));
    expect(a.condition).toBe('cleared');
    expect(a.severity).toBe('critical');
    expect(a.clearedAt).toBe(new Date(NOW - 45 * 60_000).toISOString());
  });
});

describe('9. elevator-fault', () => {
  it('load frozen at a non-zero value: 25 min is not enough, 30 min is critical', () => {
    expect(run('t-elev', (v) => tail(v, 5, 42))).toEqual([]);
    const [a] = run('t-elev', (v) => tail(v, 6, 42));
    expect(a.faultType).toBe('elevator-fault');
    expect(a.severity).toBe('critical');
    expect(a.startedAt).toBe(new Date(NOW - 25 * 60_000).toISOString());
  });

  it('load 0 while the baseline is ≥ 15 %: 15 min is not enough, 20 min is a warning (out of service)', () => {
    // 12:00 UTC is mid-day: yesterday's load at this time was about 30 %.
    expect(run('t-elev', (v) => tail(v, 3, 0))).toEqual([]);
    const [a] = run('t-elev', (v) => tail(v, 4, 0));
    expect(a.severity).toBe('warning');
    expect(a.faultType).toBe('elevator-fault');
  });

  it('load 0 at night (baseline < 15 %) is an idle car, not a fault', () => {
    const night = DAY0 + 3 * HOUR;
    expect(run('t-elev', (v) => tail(v, 24, 0), night)).toEqual([]);
  });
});

describe('10. gas-leak', () => {
  it('≥ 95 % of rating: 5 min is not enough, 10 min is critical', () => {
    expect(run('t-gas', (v) => tail(v, 1, 7.6))).toEqual([]);
    const [a] = run('t-gas', (v) => tail(v, 2, 7.6));
    expect(a.faultType).toBe('gas-leak');
    expect(a.severity).toBe('critical');
    expect(a.threshold).toMatchObject({ value: 7.6, direction: 'above' });
  });

  it('baseline + 2 therms: 25 min is not enough, 30 min is a warning', () => {
    const above = (v: Float64Array, count: number, delta: number) => tail(v, count, (i) => Math.min(7.5, baselineAt(v, i) + delta));
    const night = DAY0 + 3 * HOUR; // low baseline, so + 2 stays below 95 % of rating
    expect(run('t-gas', (v) => above(v, 5, 2), night)).toEqual([]);
    const [a] = run('t-gas', (v) => above(v, 6, 2), night);
    expect(a.severity).toBe('warning');
    expect(run('t-gas', (v) => above(v, 24, 1.9), night)).toEqual([]);
  });
});

describe('episodes and ids', () => {
  it('id is faultType:sensorId:startedAt', () => {
    const [a] = run('t-elec', (v) => tail(v, 6, 125));
    expect(a.id).toBe(`electrical-overload:t-elec:${a.startedAt}`);
  });

  it('two separate episodes are two alerts; the earlier one is cleared', () => {
    const alerts = run('t-elec', (v) => { tail(v, 8, 125, 30); tail(v, 7, 126); });
    expect(alerts).toHaveLength(2);
    expect(alerts.map((a) => a.condition).sort()).toEqual(['active', 'cleared']);
    expect(new Set(alerts.map((a) => a.id)).size).toBe(2);
  });

  it('clearedAt is the first sample after the episode', () => {
    const series = buildSeries(building, NOW);
    const [a] = run('t-elec', (v) => tail(v, 8, 125, 30));
    expect(a.condition).toBe('cleared');
    expect(a.clearedAt).toBe(timeOf(series, LAST - 29));
    expect(a.startedAt).toBe(timeOf(series, LAST - 37));
  });

  it('only the last 24 h are scanned: an episode that ended earlier is not reported', () => {
    expect(run('t-elec', (v) => tail(v, 8, 125, DAY_STEPS + 6))).toEqual([]);
    expect(run('t-elec', (v) => tail(v, 8, 125, DAY_STEPS - 12))).toHaveLength(1);
  });

  it('an episode that began before the scan window keeps its true start', () => {
    const [a] = run('t-elec', (v) => tail(v, DAY_STEPS + 40, 125));
    expect(a.startedAt).toBe(new Date(NOW - (DAY_STEPS + 39) * STEP_MS).toISOString());
  });
});
