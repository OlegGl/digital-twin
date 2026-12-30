/**
 * Pins that keep the tests honest: the §4 scenario table as literals (so a
 * change to scenarios.ts cannot silently change what the other tests expect),
 * the baseline definition checked on inputs built by hand, and the individual
 * thresholds of the two predictive rules.
 */
import { describe, expect, it } from 'vitest';
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import { detect, detectAlerts, type KnownEpisode } from '@/lib/monitoring/engine';
import { baselineAt } from '@/lib/monitoring/rules';
import { SCENARIOS, startScenario, stopScenario } from '@/lib/monitoring/scenarios';
import { buildSeries, DAY_STEPS, WINDOW_SAMPLES } from '@/lib/monitoring/series';
import type { Alert } from '@/lib/monitoring/types';
import { SensorType } from '@/types';
import { DAY0, evaluate, findSensor, HOUR, MIN, TIMES_OF_DAY, westlake } from './helpers';

describe('§4 scenario table (literal)', () => {
  const TABLE = [
    ['hvac-zone-overheat', 'w22-htl-f102-hvac-1', 'hvac-zone-temp', 'critical', 90],
    ['refrigeration-loss', 'w22-wfm-f1-hvac-9', 'refrigeration-loss', 'critical', 80],
    ['chiller-degradation', 'w22-htl-f119-hvac-1', 'chiller-degradation', 'warning', 480],
    ['water-leak', 'w22-res-f309-water-1', 'water-leak', 'warning', 90],
    ['electrical-overload', 'w22-rtl-f201-elec-1', 'electrical-overload', 'warning', 45],
    ['power-loss', 'w22-rtl-f301-elec-2', 'power-loss', 'critical', 20],
    ['sensor-offline', 'w22-gar-p2-fire-3', 'sensor-offline', 'warning', 30],
    ['fire-alarm', 'w22-res-f207-fire-2', 'fire-alarm', 'critical', 10],
    ['elevator-entrapment', 'w22-htl-f101-elev-2', 'elevator-fault', 'critical', 40],
    ['gas-leak', 'w22-htl-f101-gas-1', 'gas-leak', 'critical', 20],
  ] as const;

  it('scenarios.ts matches the spec table row for row', () => {
    expect(SCENARIOS.map((s) => [s.id, s.sensorId, s.faultType, s.expectedSeverity, s.backdateMinutes])).toEqual(TABLE.map((r) => [...r]));
    expect(SCENARIOS.every((s) => s.buildingId === '2200-westlake')).toBe(true);
  });

  it('the sensors are the ones the spec names', () => {
    const names: Record<string, string> = {
      'w22-htl-f102-hvac-1': 'Rainier Ballroom',
      'w22-wfm-f1-hvac-9': 'Walk-In Freezer',
      'w22-htl-f119-hvac-1': 'Chilled Water Supply',
      'w22-res-f309-water-1': 'Azur L9 Domestic Water',
      'w22-rtl-f201-elec-1': 'Arte Retail Panel',
      'w22-rtl-f301-elec-2': 'Azur House Panel',
      'w22-gar-p2-fire-3': 'P2 CO / NO₂ Detection Loop',
      'w22-res-f207-fire-2': 'Arte L7 Sprinkler Flow',
      'w22-htl-f101-elev-2': 'Hotel Elevator H2 Load',
      'w22-htl-f101-gas-1': 'La Loba Wood-Fire & Range Line',
    };
    for (const [id, name] of Object.entries(names)) expect(findSensor(westlake, id).sensor.name).toBe(name);
  });

  for (const [id, sensorId, faultType, severity, backdate] of TABLE) {
    it(`${id}: started now → ${faultType} (${severity}) on ${sensorId}, onset ${backdate} min ago`, () => {
      const now = DAY0 + 14 * HOUR;
      const sim = startScenario({}, id, now);
      expect(sim[id]!.startedAt).toBe(now - backdate * MIN);
      const alerts = evaluate(westlake, now, sim);
      expect(alerts.map((a) => [a.faultType, a.severity, a.sensorId])).toEqual([[faultType, severity, sensorId]]);
    });
  }
});

describe('baseline: median of the samples from 24 h earlier ± 30 min', () => {
  const I = 500; // the sample whose baseline is asked for
  const C = I - 288; // 24 h earlier on the 5-minute grid
  const blank = () => new Float64Array(WINDOW_SAMPLES).fill(1000); // anything outside the window must not matter

  it('24 h is 288 five-minute samples', () => {
    expect(DAY_STEPS).toBe(288);
  });

  it('is the median, not the mean', () => {
    const v = blank();
    const window = [1, 1, 1, 1, 1, 1, 2, 3, 3, 3, 3, 3, 90]; // mean 8.7, median 2
    window.forEach((x, k) => { v[C - 6 + k] = x; });
    expect(baselineAt(v, I)).toBe(2);
  });

  it('uses exactly ± 30 min (13 samples): samples 35 min away are ignored, samples 30 min away count', () => {
    const v = blank();
    for (let k = -6; k <= 6; k++) v[C + k] = 10;
    v[C - 7] = -500;
    v[C + 7] = -500;
    expect(baselineAt(v, I)).toBe(10);
    // Seven of thirteen decide the median: with −6…0 low it is low, with only −5…0 low it is not.
    const edge = blank();
    for (let k = -6; k <= 6; k++) edge[C + k] = k <= 0 ? 4 : 20;
    expect(baselineAt(edge, I)).toBe(4);
    edge[C - 6] = 20;
    expect(baselineAt(edge, I)).toBe(20);
    // …and the same at the far edge.
    const far = blank();
    for (let k = -6; k <= 6; k++) far[C + k] = k >= 0 ? 4 : 20;
    expect(baselineAt(far, I)).toBe(4);
    far[C + 6] = 20;
    expect(baselineAt(far, I)).toBe(20);
  });

  it('is taken 24 h earlier — not from the sample itself, 23 h or 48 h earlier', () => {
    const v = new Float64Array(WINDOW_SAMPLES);
    for (let i = 0; i < v.length; i++) v[i] = i; // every sample is its own index
    expect(baselineAt(v, I)).toBe(C);
    expect(baselineAt(v, I + 1)).toBe(C + 1);
    expect(baselineAt(v, 576)).toBe(288);
  });

  it('ignores missing samples and needs at least three', () => {
    const v = blank();
    for (let k = -6; k <= 6; k++) v[C + k] = NaN;
    expect(baselineAt(v, I)).toBeNaN();
    v[C] = 5;
    v[C + 1] = 7;
    expect(baselineAt(v, I)).toBeNaN();
    v[C - 4] = 6;
    expect(baselineAt(v, I)).toBe(6);
    v[C + 5] = 9; // even count → mean of the middle two
    expect(baselineAt(v, I)).toBe(6.5);
  });

  it('at the start of the window uses the samples that exist', () => {
    const v = blank();
    for (let k = 0; k <= 8; k++) v[k] = k; // samples 0…8; baseline of sample 290 looks at −4…8 → 0…8
    expect(baselineAt(v, 290)).toBe(4);
  });

  it('never uses samples that belong to a fault episode', () => {
    const v = blank();
    for (let k = -6; k <= 6; k++) v[C + k] = k < 0 ? 5 : 50; // the fault began at C
    const fault = new Uint8Array(v.length);
    for (let k = C; k < v.length; k++) fault[k] = 1;
    expect(baselineAt(v, I)).toBe(50);
    expect(baselineAt(v, I, fault)).toBe(5);
    expect(baselineAt(v, I + 6, fault)).toBeNaN(); // nothing but fault samples 24 h earlier
  });
});

// ─── Predictive rules, one threshold at a time ───────────────────────────────

const pos = { x: 0, y: 0, z: 0 };
function oneSensor(sensor: Partial<SensorConfig> & Pick<SensorConfig, 'id' | 'min' | 'max'>): BuildingConfig {
  return {
    id: 'pin', name: 'Pin', address: '', type: 'commercial', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    defaultView: { cameraPosition: [0, 0, 0], cameraTarget: [0, 0, 0] },
    floors: [{
      id: 'f', number: 1, name: 'L1', type: 'mechanical', height: 12, outline: [[0, 0], [1, 0], [1, 1]], sqft: 1,
      sensors: [{ name: sensor.id, type: SensorType.HVAC, position: pos, unit: '°F', status: 'normal', ...sensor }],
    }],
    systems: [],
  };
}
const NOW = DAY0 + 12 * HOUR;
const LAST = WINDOW_SAMPLES - 1;

/** A point that sat at `flat` for two days, then follows `ramp(k)` over its last `n` samples (k = 0 … n − 1). */
function ramped(building: BuildingConfig, flat: number, n: number, ramp: (k: number) => number, known: KnownEpisode[] = []): Alert[] {
  const series = buildSeries(building, NOW);
  const v = series.values.get(building.floors[0].sensors[0].id)!;
  v.fill(flat);
  for (let k = 0; k < n; k++) v[LAST - (n - 1) + k] = ramp(k);
  return detectAlerts(building, series, known);
}

describe('chiller-degradation — each condition of the predictive rule on its own', () => {
  const chw = (high: number) => oneSensor({ id: 'chw', min: 38, max: 50, role: 'chilled-water', alarm: { high } });
  // 73 samples = 6 h. Baseline 44 °F. `rate` °F/h from 44 + lift.
  const drift = (rate: number, lift = 0) => (k: number) => 44 + lift + (rate * k) / 12;

  it('fires at 0.2 °F/h, + 1.2 °F above baseline, limit 14 h away', () => {
    const [a] = ramped(chw(48), 44, 73, drift(0.2));
    expect(a.faultType).toBe('chiller-degradation');
    expect(a.severity).toBe('warning');
    expect(a.prediction).toBeDefined();
  });

  it('trend: 0.19 °F/h is not enough (everything else satisfied)', () => {
    expect(ramped(chw(48), 44, 73, drift(0.19))).toEqual([]); // now 45.14 °F: + 1.14 above baseline, limit 15 h away
    expect(ramped(chw(48), 44, 73, drift(0.2))).toHaveLength(1);
  });

  it('level: 0.99 °F above baseline is not enough; 1.0 °F is', () => {
    expect(ramped(chw(48), 44, 73, drift(0.2, -0.21))).toEqual([]); // now 44.99 °F
    expect(ramped(chw(48), 44, 73, drift(0.2, -0.2))).toHaveLength(1); // now 45.00 °F
  });

  it('horizon: the limit must be reached within 24 h at the 6 h trend', () => {
    // Now 45.2 °F rising 0.2 °F/h: a 50 °F limit is exactly 24 h away, 50.1 °F is 24.5 h away.
    expect(ramped(chw(50), 44, 73, drift(0.2))).toHaveLength(1);
    expect(ramped(chw(50.1), 44, 73, drift(0.2))).toEqual([]);
  });

  it('above the limit for 30 min is critical regardless of trend', () => {
    expect(ramped(chw(48), 44, 5, () => 48.1)).toEqual([]);
    expect(ramped(chw(48), 44, 6, () => 48.1).map((a) => a.severity)).toEqual(['critical']);
  });
});

describe('refrigeration-loss — the 2 h horizon of the predictive rule', () => {
  const freezer = oneSensor({ id: 'frz', min: -12, max: 2, role: 'cold-storage', alarm: { high: 5 } });
  // 7 samples = 30 min. Baseline −5 °F.
  const warm = (rate: number, lift: number) => (k: number) => -5 + lift + (rate * k) / 12;

  it('4 °F/h from −4.5 °F: now −2.5 °F, limit 1.9 h away → warning with prediction', () => {
    const [a] = ramped(freezer, -5, 7, warm(4, 0.5));
    expect(a.faultType).toBe('refrigeration-loss');
    expect(a.severity).toBe('warning');
    const ahead = (new Date(a.prediction!.breachAt).getTime() - NOW) / HOUR;
    expect(ahead).toBeGreaterThan(0);
    expect(ahead).toBeLessThanOrEqual(2);
  });

  it('3.7 °F/h from −4.5 °F: now −2.65 °F (≥ 2 °F above baseline) but the limit is 2.07 h away → nothing', () => {
    expect(ramped(freezer, -5, 7, warm(3.7, 0.5))).toEqual([]);
  });

  it('exactly 2 h away counts', () => {
    // 3.75 °F/h, now −2.5 °F: (5 − (−2.5)) / 3.75 = 2.0 h
    expect(ramped(freezer, -5, 7, warm(3.75, 0.625))).toHaveLength(1);
  });
});

describe('the day after a fault (engine, with the recorded episode passed in)', () => {
  const panel = oneSensor({ id: 'panel', min: 0, max: 100, type: SensorType.ELECTRICAL, unit: 'kW' });

  it('a repeat power loss the next day is detected: yesterday\'s outage is not today\'s baseline', () => {
    // Day 1: 2 h outage, seen while it happened (that is when it is recorded).
    const day1 = buildSeries(panel, NOW - 24 * HOUR);
    const v1 = day1.values.get('panel')!;
    for (let i = LAST - 23; i <= LAST; i++) v1[i] = 0;
    const first = detect(panel, day1);
    expect(first.alerts.map((a) => `${a.faultType} ${a.condition}`)).toEqual(['power-loss active']);
    const recorded: KnownEpisode = {
      id: first.alerts[0].id, sensorId: 'panel', faultType: 'power-loss', severity: 'critical',
      startedAt: new Date(first.alerts[0].startedAt).getTime(), detectedAt: new Date(first.alerts[0].detectedAt).getTime(),
      clearedAt: NOW - 24 * HOUR + 5 * MIN, baseline: first.baselines.get(first.alerts[0].id),
    };
    expect(recorded.baseline).toHaveLength(288);

    // Day 2, same time: the panel is dead again for the last 30 min.
    const build = (withOutageToday: boolean) => {
      const day2 = buildSeries(panel, NOW);
      const v2 = day2.values.get('panel')!;
      for (let i = LAST - 288 - 23; i <= LAST - 288; i++) v2[i] = 0; // yesterday's outage, still in the window
      if (withOutageToday) for (let i = LAST - 5; i <= LAST; i++) v2[i] = 0;
      return day2;
    };
    const again = detectAlerts(panel, build(true), [recorded]);
    expect(again.map((a) => `${a.faultType} ${a.condition}`).sort()).toEqual(['power-loss active', 'power-loss cleared']);
    const today = again.find((a) => a.condition === 'active')!;
    expect(today.id).not.toBe(recorded.id);
    expect(today.startedAt).toBe(new Date(NOW - 25 * MIN).toISOString());
    expect(again.find((a) => a.condition === 'cleared')!.id).toBe(recorded.id);
    // A healthy day 2 raises nothing new.
    expect(detectAlerts(panel, build(false), [recorded]).map((a) => `${a.id} ${a.condition}`)).toEqual([`${recorded.id} cleared`]);
  });
});

describe('alert texts carry durations, never clock times', () => {
  it('no hh:mm and no "UTC" in title, summary, evidence or impact — active and cleared', () => {
    for (const [, offset] of TIMES_OF_DAY) {
      const now = DAY0 + offset;
      for (const scenario of SCENARIOS) {
        const sim = startScenario({}, scenario.id, now);
        const stopped = stopScenario(sim, scenario.id, now + 7 * MIN);
        for (const alerts of [evaluate(westlake, now, sim), evaluate(westlake, now + 20 * MIN, stopped), evaluate(westlake, now + 3 * HOUR, sim)]) {
          for (const a of alerts) {
            const text = [a.title, a.summary, a.impact, ...a.evidence].join(' | ');
            expect(text, `${scenario.id}: ${text}`).not.toMatch(/\b\d{1,2}:\d{2}\b/);
            expect(text).not.toMatch(/UTC|GMT/);
            expect(a.evidence.join(' ')).toMatch(/\d/);
          }
        }
      }
    }
  });
});
