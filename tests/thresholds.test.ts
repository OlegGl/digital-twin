/**
 * Every fault whose rule has a limit carries a `threshold` (the UI draws it on
 * the chart). Chiller degradation is predictive (a `prediction`, and the high
 * limit it is heading for); sensor-offline has no limit.
 */
import { describe, expect, it } from 'vitest';
import { SCENARIOS, startScenario } from '@/lib/monitoring/scenarios';
import type { SimulationState } from '@/lib/monitoring/types';
import { DAY0, evaluate, floorOnly, HOUR, MIN, TIMES_OF_DAY, westlake } from './helpers';

describe('thresholds and predictions', () => {
  for (const [label, offset] of TIMES_OF_DAY) {
    const now = DAY0 + offset;
    it(`right after start at ${label}: a limit on every fault except sensor-offline`, () => {
      for (const scenario of SCENARIOS) {
        const [alert] = evaluate(floorOnly(westlake, scenario.sensorId), now, startScenario({}, scenario.id, now));
        if (scenario.id === 'sensor-offline') {
          expect(alert.threshold).toBeUndefined();
          expect(alert.prediction).toBeUndefined();
          continue;
        }
        expect(alert.threshold, scenario.id).toBeDefined();
        expect(Number.isFinite(alert.threshold!.value)).toBe(true);
        expect(['above', 'below']).toContain(alert.threshold!.direction);
        expect(alert.threshold!.label.length).toBeGreaterThan(3);
        if (scenario.id === 'chiller-degradation') expect(alert.prediction).toBeDefined();
      }
    });
  }

  const now = DAY0 + 14 * HOUR;
  const at = (id: (typeof SCENARIOS)[number]['id'], minutesAfterOnset: number) => {
    const scenario = SCENARIOS.find((s) => s.id === id)!;
    const sim: SimulationState = { [id]: { startedAt: now } };
    const alerts = evaluate(floorOnly(westlake, scenario.sensorId), now + minutesAfterOnset * MIN, sim);
    expect(alerts).toHaveLength(1);
    return alerts[0];
  };

  it('elevator stuck with load: the frozen load is the limit', () => {
    const alert = at('elevator-entrapment', 40);
    // Presented as "stuck" (there is no level to cross); the label says for how long, from the alert's own start.
    expect(alert.threshold).toEqual({ value: 42, direction: 'above', kind: 'stuck', label: 'No load change for 40 min — stuck at 42 %' });
    expect(alert.threshold!.label).not.toMatch(/above|below|limit/i);
  });

  it('fire, power loss, gas, water, overload and zone temperature carry their rule limit', () => {
    expect(at('fire-alarm', 10).threshold).toMatchObject({ value: 1, direction: 'above' });
    expect(at('power-loss', 20).threshold).toMatchObject({ value: 0.8, direction: 'below' }); // 2 % of 40 kW
    expect(at('gas-leak', 20).threshold).toMatchObject({ value: 7.6, direction: 'above' }); // 95 % of 8 therms
    expect(at('electrical-overload', 45).threshold).toMatchObject({ value: 120, direction: 'above' }); // 80 % of 150 kW
    expect(at('hvac-zone-overheat', 90).threshold).toMatchObject({ value: 80, direction: 'above' });
    const leak = at('water-leak', 90);
    expect(leak.threshold!.direction).toBe('above');
    expect(leak.threshold!.value).toBeLessThan(leak.currentValue!); // baseline + 3 GPM, flow is baseline + 6
    expect(leak.threshold!.value).toBeGreaterThan(leak.currentValue! - 6);
  });

  it('refrigeration loss: limit in the predicted stage (with a prediction) and once critical', () => {
    const early = at('refrigeration-loss', 30);
    expect(early.severity).toBe('warning');
    expect(early.threshold).toMatchObject({ value: 5, direction: 'above' });
    expect(early.prediction).toBeDefined();
    const late = at('refrigeration-loss', 80);
    expect(late.severity).toBe('critical');
    expect(late.threshold).toMatchObject({ value: 5, direction: 'above' });
  });

  it('chiller degradation: prediction while drifting, the high limit once critical', () => {
    const drifting = at('chiller-degradation', 480);
    expect(drifting.severity).toBe('warning');
    expect(drifting.prediction).toBeDefined();
    expect(drifting.prediction!.threshold).toBe(48);
    const breached = at('chiller-degradation', 13 * 60);
    expect(breached.severity).toBe('critical');
    expect(breached.threshold).toMatchObject({ value: 48, direction: 'above' });
  });
});
