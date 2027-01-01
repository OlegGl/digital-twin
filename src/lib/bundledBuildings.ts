/**
 * Demo buildings that ship with the app (public/buildings/*.json).
 *
 * The database is the source of truth. A bundled building is only served while
 * the database has no row with the same id, so a fresh deployment shows the
 * demos without a seed step, and saving an edited copy makes the database
 * version win from then on.
 */
import westlake from '../../public/buildings/2200-westlake.json';
import newmark from '../../public/buildings/newmark-tower.json';
import { BuildingConfigSchema, type BuildingConfig, type BuildingIndexEntry } from './buildingSchema';

let cache: Map<string, BuildingConfig> | null = null;

function load(): Map<string, BuildingConfig> {
  if (!cache) {
    cache = new Map();
    for (const raw of [westlake, newmark]) {
      const config = BuildingConfigSchema.parse(raw);
      cache.set(config.id, config);
    }
  }
  return cache;
}

export function getBundledBuilding(id: string): BuildingConfig | null {
  return load().get(id) ?? null;
}

export function listBundledBuildings(): BuildingIndexEntry[] {
  return Array.from(load().values()).map(({ id, name, address, type }) => ({ id, name, address, type }));
}

export function findBundledSensorType(sensorId: string): string | null {
  for (const config of load().values()) {
    for (const floor of config.floors) {
      const sensor = floor.sensors.find((s) => s.id === sensorId);
      if (sensor) return sensor.type;
    }
  }
  return null;
}

/** A bundled sensor's full configuration (type, range, role, alarm limits). */
export function findBundledSensor(sensorId: string): BuildingConfig['floors'][number]['sensors'][number] | null {
  for (const config of load().values()) {
    for (const floor of config.floors) {
      const sensor = floor.sensors.find((s) => s.id === sensorId);
      if (sensor) return sensor;
    }
  }
  return null;
}

/**
 * Demo buildings that no longer ship with the app. A database seeded by an
 * earlier version may still hold them; they are never listed or served.
 */
const RETIRED_BUILDING_IDS = new Set(['cascade-commons']);

export function isRetiredBuilding(id: string): boolean {
  return RETIRED_BUILDING_IDS.has(id);
}
