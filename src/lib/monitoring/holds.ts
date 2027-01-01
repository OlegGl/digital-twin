/**
 * Baseline holds for simulated faults. Pure.
 *
 * A fault must not become its own baseline (spec §2). For a recorded episode
 * the registry keeps the pre-episode pattern. For a scenario run the same
 * pattern can always be reconstructed — the telemetry before the fault is
 * deterministic — so a run is handled correctly even when the server first
 * sees it days after it began (a restored session, a hand-written cookie).
 */
import { createTelemetrySampler } from '@/data/telemetry';
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { BaselineHold } from './engine';
import { RULES } from './rules';
import { ALL_SCENARIOS } from './scenarios';
import { DAY_STEPS, STEP_MS } from './series';
import type { SimulationState } from './types';

/** One hold per scenario run on a sensor of this building that is not on real readings. */
export function simulationHolds(
  building: BuildingConfig,
  simulation: SimulationState,
  realSensorIds: ReadonlySet<string> = new Set(),
): BaselineHold[] {
  const holds: BaselineHold[] = [];
  for (const scenario of ALL_SCENARIOS) {
    const run = simulation[scenario.id];
    if (!run || scenario.buildingId !== building.id || realSensorIds.has(scenario.sensorId)) continue;
    let sensor;
    for (const floor of building.floors) {
      sensor = floor.sensors.find((s) => s.id === scenario.sensorId);
      if (sensor) break;
    }
    if (!sensor) continue;
    const healthy = createTelemetrySampler(sensor.id, sensor.type, sensor);
    const first = Math.ceil(run.startedAt / STEP_MS) * STEP_MS; // first faulty grid sample
    const pattern: Array<number | null> = new Array(DAY_STEPS).fill(null);
    for (let k = 1; k <= DAY_STEPS; k++) {
      const t = first - k * STEP_MS;
      const window: number[] = [];
      for (let j = -RULES.baselineHalfWindowSteps; j <= RULES.baselineHalfWindowSteps; j++) {
        const v = healthy(t + j * STEP_MS);
        if (v !== null) window.push(v);
      }
      window.sort((a, b) => a - b);
      const slot = (((Math.round(t / STEP_MS) % DAY_STEPS) + DAY_STEPS) % DAY_STEPS);
      pattern[slot] = window.length % 2 ? window[window.length >> 1] : (window[(window.length >> 1) - 1] + window[window.length >> 1]) / 2;
    }
    holds.push({ sensorId: sensor.id, from: run.startedAt, ...(run.endedAt !== undefined ? { to: run.endedAt } : {}), pattern });
  }
  return holds;
}
