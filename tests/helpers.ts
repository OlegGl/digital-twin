import fs from 'node:fs';
import path from 'node:path';
import { BuildingConfigSchema, type BuildingConfig } from '@/lib/buildingSchema';
import { detectAlerts } from '@/lib/monitoring/engine';
import { buildSeries } from '@/lib/monitoring/series';
import type { Alert, SimulationState } from '@/lib/monitoring/types';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export function loadBuilding(file: string, dir = path.join(__dirname, '..', 'public', 'buildings')): BuildingConfig {
  const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  return BuildingConfigSchema.parse(raw);
}

export const westlake = loadBuilding('2200-westlake.json');
export const newmark = loadBuilding('newmark-tower.json');
// No longer shipped with the app; kept as a fixture so the engine is still checked on a second building.
export const cascade = loadBuilding('cascade-commons.json', path.join(__dirname, 'fixtures'));

/** Evaluate a building at a fixed clock: synthetic telemetry + simulation → alerts. */
export function evaluate(building: BuildingConfig, now: number, simulation: SimulationState = {}): Alert[] {
  return detectAlerts(building, buildSeries(building, now, simulation));
}

export function findSensor(building: BuildingConfig, sensorId: string) {
  for (const floor of building.floors) {
    const sensor = floor.sensors.find((s) => s.id === sensorId);
    if (sensor) return { sensor, floor };
  }
  throw new Error(`sensor ${sensorId} not in ${building.id}`);
}

/** The building reduced to the floor that holds one sensor — fast to evaluate many times. */
export function floorOnly(building: BuildingConfig, sensorId: string): BuildingConfig {
  const { floor } = findSensor(building, sensorId);
  return { ...building, floors: [floor] };
}

/** Fixed clock: a Wednesday. Scenario starts are tried at several times of day. */
export const DAY0 = Date.UTC(2026, 2, 11); // 2026-03-11T00:00:00Z
export const TIMES_OF_DAY: Array<[label: string, offsetMs: number]> = [
  ['03:00', 3 * HOUR],
  ['09:30', 9.5 * HOUR],
  ['14:00', 14 * HOUR],
  ['18:30', 18.5 * HOUR],
  ['22:00', 22 * HOUR],
];
