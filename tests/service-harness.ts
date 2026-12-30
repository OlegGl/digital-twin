import type { BuildingConfig } from '@/lib/buildingSchema';
import { MemoryStore } from '@/lib/monitoring/memoryStore';
import { buildSeries, STEP_MS, type RealBucket, type RealReadings } from '@/lib/monitoring/series';
import { createMonitoringService } from '@/lib/monitoring/serviceCore';
import type { Alert, AlertActionType, SimulationState } from '@/lib/monitoring/types';

/** The monitoring service on an in-memory store, with a clock the test controls. */
export function harness(building: BuildingConfig) {
  const state = {
    now: 0,
    /** Real readings served by the "database". */
    real: undefined as RealReadings | undefined,
    knownReal: new Set<string>(),
    /** A simulation applied to the telemetry regardless of the requester's cookie (a "real" fault on synthetic data). */
    hidden: {} as SimulationState,
    logged: [] as string[],
  };
  const store = new MemoryStore(() => state.now);
  const service = createMonitoringService({
    store,
    getBuilding: async (id) => (id === building.id ? building : null),
    loadSeries: async (b, now, simulation) => {
      for (const id of state.real?.keys() ?? []) state.knownReal.add(id);
      return buildSeries(b, now, { ...state.hidden, ...simulation }, state.real, state.knownReal);
    },
    cacheTtlMs: 0,
    log: (message) => state.logged.push(message),
  });
  return {
    state,
    store,
    service,
    async alerts(simulation: SimulationState, now: number) {
      state.now = now;
      const result = await service.getAlerts(building.id, simulation, now);
      if (!result) throw new Error('building not found');
      return result.response;
    },
    async open(simulation: SimulationState, now: number): Promise<Alert[]> {
      return (await this.alerts(simulation, now)).alerts.filter((a) => a.workflow !== 'resolved');
    },
    async act(simulation: SimulationState, now: number, alertId: string, action: AlertActionType, note?: string, actor = 'Dana') {
      state.now = now;
      return service.applyAction({ buildingId: building.id, alertId, action, actor, ...(note ? { note } : {}) }, simulation, now);
    },
  };
}

/** Turn raw readings into the 5-minute buckets the series provider delivers. */
export function bucketize(readings: Array<[time: number, value: number]>): RealBucket[] {
  const byBucket = new Map<number, RealBucket & { n: number; sum: number }>();
  for (const [time, value] of readings) {
    const bucket = Math.floor(time / STEP_MS) * STEP_MS;
    const b = byBucket.get(bucket);
    if (!b) byBucket.set(bucket, { time: bucket, avg: value, max: value, first: time, last: time, n: 1, sum: value });
    else {
      b.n++;
      b.sum += value;
      b.avg = b.sum / b.n;
      b.max = Math.max(b.max, value);
      b.first = Math.min(b.first, time);
      b.last = Math.max(b.last, time);
    }
  }
  return [...byBucket.values()].map(({ time, avg, max, first, last }) => ({ time, avg, max, first, last }));
}

/** Readings every `everyMs` from `from` to `to` (inclusive). */
export function cadence(from: number, to: number, everyMs: number, value: number | ((t: number) => number)): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let t = from; t <= to; t += everyMs) out.push([t, typeof value === 'function' ? value(t) : value]);
  return out;
}
