/**
 * Spec §3 "Healthy baseline — no false alarms".
 * With no scenario running, synthetic telemetry for every sensor of every
 * bundled building must produce zero alerts, at any time of day, across
 * 7 consecutive days — and the profiles must stay inside the stated bounds.
 */
import { describe, expect, it } from 'vitest';
import { createTelemetrySampler } from '@/data/telemetry';
import { SensorType } from '@/types';
import { cascade, DAY, DAY0, evaluate, HOUR, MIN, newmark, westlake } from './helpers';

const BUILDINGS = [westlake, newmark, cascade];

// Times of day chosen to sit on, just before and just after the profile
// transitions (opening hours, commute peaks, midnight), plus off-grid clocks.
const CLOCKS = [
  0, 3 * HOUR, 5 * HOUR + 40 * MIN, 6 * HOUR + 5 * MIN, 7 * HOUR + 12 * MIN + 31_000, 9 * HOUR + 30 * MIN,
  12 * HOUR, 14 * HOUR, 16 * HOUR + 50 * MIN, 17 * HOUR + 35 * MIN, 18 * HOUR + 30 * MIN,
  20 * HOUR + 15 * MIN, 22 * HOUR, 23 * HOUR + 55 * MIN,
];

describe('healthy baseline — no false alarms', () => {
  it('bundled buildings are the ones the spec names', () => {
    expect(westlake.id).toBe('2200-westlake');
    expect(cascade.id).toBe('cascade-commons');
    expect(westlake.floors.flatMap((f) => f.sensors)).toHaveLength(510);
    expect(newmark.id).toBe('newmark-tower');
    expect(newmark.floors.flatMap((f) => f.sensors)).toHaveLength(297);
  });

  for (const building of BUILDINGS) {
    describe(building.id, () => {
      for (let day = 0; day < 7; day++) {
        it(`day ${day + 1}: zero alerts at every time of day`, () => {
          for (const clock of CLOCKS) {
            const now = DAY0 + day * DAY + clock;
            const alerts = evaluate(building, now);
            expect(
              alerts.map((a) => `${a.id} (${a.severity})`),
              `alerts at ${new Date(now).toISOString()}`,
            ).toEqual([]);
          }
        });
      }

      it('profiles stay inside the limits of §3 for 7 days on the 5-minute grid', () => {
        const violations: string[] = [];
        const note = (id: string, ts: number, what: string) => {
          if (violations.length < 20) violations.push(`${id} @ ${new Date(ts).toISOString()}: ${what}`);
        };
        for (const floor of building.floors) {
          for (const sensor of floor.sensors) {
            const sample = createTelemetrySampler(sensor.id, sensor.type, sensor);
            const range = sensor.max - sensor.min;
            const centre = (sensor.max + sensor.min) / 2;
            for (let ts = DAY0 - 2 * DAY; ts <= DAY0 + 7 * DAY; ts += 5 * MIN) {
              const v = sample(ts);
              if (v === null || !Number.isFinite(v)) {
                note(sensor.id, ts, `no value (${v})`);
                continue;
              }
              switch (sensor.type) {
                case SensorType.ELECTRICAL:
                  if (v > 0.75 * sensor.max) note(sensor.id, ts, `${v} kW > 75 % of ${sensor.max}`);
                  if (v < 0.11 * sensor.max) note(sensor.id, ts, `${v} kW < 11 % of ${sensor.max}`);
                  break;
                case SensorType.FIRE:
                  if (v !== 0) note(sensor.id, ts, `fire point reads ${v}`);
                  break;
                case SensorType.GAS:
                  if (v >= 0.9 * sensor.max) note(sensor.id, ts, `${v} therms ≥ 90 % of ${sensor.max}`);
                  break;
                case SensorType.WATER:
                  if (v >= 0.75 * sensor.max) note(sensor.id, ts, `${v} GPM ≥ 75 % of ${sensor.max}`);
                  break;
                case SensorType.HVAC: {
                  const role = sensor.role ?? 'zone-temp';
                  if (role === 'zone-temp') {
                    if (v < 66 || v > 78) note(sensor.id, ts, `zone temp ${v} outside 66–78 °F`);
                  } else if (Math.abs(v - centre) > 0.06 * range + 1e-9) {
                    note(sensor.id, ts, `${role} ${v} more than 6 % of range from ${centre}`);
                  }
                  break;
                }
                default:
                  break;
              }
            }
          }
        }
        expect(violations).toEqual([]);
      });
    });
  }

  it('the spec example: a freezer ranged −12…2 °F sits at −5 °F ± 0.84 °F', () => {
    const sample = createTelemetrySampler('w22-wfm-f1-hvac-9', SensorType.HVAC, { min: -12, max: 2, role: 'cold-storage', alarm: { high: 5 } });
    for (let ts = DAY0; ts < DAY0 + DAY; ts += 5 * MIN) {
      expect(Math.abs((sample(ts) as number) + 5)).toBeLessThanOrEqual(0.84);
    }
  });

  it('is deterministic per (sensorId, timestamp)', () => {
    for (const floor of westlake.floors.slice(0, 8)) {
      for (const sensor of floor.sensors) {
        const a = createTelemetrySampler(sensor.id, sensor.type, sensor);
        const b = createTelemetrySampler(sensor.id, sensor.type, sensor);
        for (const ts of [DAY0, DAY0 + 17 * MIN + 3, DAY0 + 13 * HOUR]) {
          expect(a(ts)).toBe(b(ts));
          a(ts + 5 * MIN); // sampling order must not matter
          expect(a(ts)).toBe(b(ts));
        }
      }
    }
  });
});
