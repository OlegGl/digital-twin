/**
 * Keeping generated device traffic labelled as test data in the twin.
 * SERVER ONLY.
 *
 * A sensor fed by a point that received generated (simulated) traffic reads
 * from `sensor_readings` like any other fed sensor — so the monitoring engine
 * treats it the same (it can go offline, its alerts can be acknowledged) — but
 * its values are NOT real. `/api/alerts` therefore moves those sensors out of
 * `realSensorIds` (the list the green plug is drawn from) into
 * `testSensorIds`, and every existing origin mark shows the violet flask.
 * Sensors fed by genuine deliveries are not affected.
 */
import type { AlertsResponse } from '@/lib/monitoring/types';
import type { IntegrationStore } from './store';

const TTL_MS = 10_000;
const cache = new Map<string, { at: number; ids: string[] }>();

type Lookup = Pick<IntegrationStore, 'generatedSensorIds'>;

async function defaultLookup(): Promise<Lookup | null> {
  if (!process.env.DATABASE_URL) return null;
  return (await import('./pgStore')).pgIntegrationStore;
}

/** Sensors of a building fed by generated traffic. A failed lookup keeps the last known answer. */
export async function generatedSensorIds(buildingId: string, lookup?: Lookup | null, now: number = Date.now()): Promise<string[]> {
  const hit = cache.get(buildingId);
  if (hit && now - hit.at < TTL_MS) return hit.ids;
  try {
    const store = lookup === undefined ? await defaultLookup() : lookup;
    const ids = store ? await store.generatedSensorIds(buildingId) : [];
    cache.set(buildingId, { at: now, ids });
    return ids;
  } catch (err) {
    console.warn('integrations: could not look up generated sensors:', err instanceof Error ? err.message : err);
    return hit?.ids ?? [];
  }
}

/** Forget what is cached (after a mapping change, so the mark follows at once). */
export function forgetGeneratedSensors(buildingId?: string | null): void {
  if (buildingId) cache.delete(buildingId);
  else cache.clear();
}

/** Pure: moves `generated` sensors from `realSensorIds` to `testSensorIds`. Returns the same object when there are none. */
export function markTestSensors<T extends Pick<AlertsResponse, 'realSensorIds' | 'testSensorIds'>>(response: T, generated: readonly string[]): T {
  if (generated.length === 0 || !response.realSensorIds) return response;
  const test = new Set(generated);
  const fed = response.realSensorIds.filter((id) => test.has(id));
  if (fed.length === 0) return response;
  return { ...response, realSensorIds: response.realSensorIds.filter((id) => !test.has(id)), testSensorIds: fed };
}

/** `/api/alerts`: label sensors fed by generated traffic as test data. Never throws. */
export async function withTestOrigin<T extends Pick<AlertsResponse, 'buildingId' | 'realSensorIds' | 'testSensorIds'>>(response: T): Promise<T> {
  if (!response.realSensorIds || response.realSensorIds.length === 0) return response;
  return markTestSensors(response, await generatedSensorIds(response.buildingId));
}
