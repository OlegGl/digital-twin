/**
 * Where a point sits and what a fault on it touches, read from the building
 * configuration: floor, structure, how the space is used and how much floor
 * area one point of its kind watches. Pure.
 */
import type { BuildingConfig, SensorConfig } from '@/lib/buildingSchema';
import { floorUse } from '@/lib/model/plant';
import type { UseKind } from '@/lib/model/types';

/** How a space earns (or loses) money. Selects the downtime assumption `downtime.<use>`. */
export type SpaceUse = UseKind | 'event' | 'plant';

export const SPACE_USE_LABEL: Record<SpaceUse, string> = {
  hotel: 'hotel floor',
  event: 'event space',
  residential: 'homes',
  grocery: 'grocery sales floor',
  retail: 'retail',
  garage: 'parking',
  plant: 'plant room',
};

type Floor = BuildingConfig['floors'][number];
type Structure = NonNullable<BuildingConfig['structures']>[number];

export interface SensorSite {
  sensor: SensorConfig;
  floor: Floor;
  structure: Structure | null;
  use: SpaceUse;
  floorAreaSqFt: number;
  /** Points of the same system on the floor (at least 1). */
  peersOnFloor: number;
  /** Floor area one point of this system watches: the floor divided among its peers. */
  affectedSqFt: number;
  /** Floor area of the whole structure, and how most of it is used. */
  structureAreaSqFt: number;
  structureUse: SpaceUse;
}

const EVENT_SPACE = /ballroom|event|banquet|conference|meeting/i;

export function spaceUse(floor: Pick<Floor, 'type' | 'name'>, structure: Pick<Structure, 'facts' | 'kind'> | null | undefined, sensorName = ''): SpaceUse {
  if (floor.type !== 'parking' && floor.type !== 'mechanical' && EVENT_SPACE.test(`${floor.name} ${sensorName}`)) return 'event';
  return floorUse(floor, structure ?? undefined) ?? 'plant';
}

/** Floor area of each use in a structure (or of the whole building when it has no structures). */
export function structureAreas(building: BuildingConfig, structureId: string | null): Map<SpaceUse, number> {
  const structure = building.structures?.find((s) => s.id === structureId) ?? null;
  const areas = new Map<SpaceUse, number>();
  for (const floor of building.floors) {
    if (structureId !== null && (floor.structureId ?? null) !== structureId) continue;
    const use = floorUse(floor, structure ?? undefined) ?? 'plant';
    areas.set(use, (areas.get(use) ?? 0) + floor.sqft);
  }
  return areas;
}

/** The use that covers most of a structure's occupied floor area, and that area. */
export function dominantUse(building: BuildingConfig, structureId: string | null): { use: SpaceUse; areaSqFt: number } {
  let best: SpaceUse = 'plant';
  let bestArea = -1;
  let total = 0;
  for (const [use, area] of structureAreas(building, structureId)) {
    if (use === 'plant' || use === 'garage') continue;
    total += area;
    if (area > bestArea) {
      best = use;
      bestArea = area;
    }
  }
  if (bestArea < 0) {
    // Nothing but parking or plant: take the largest of those.
    for (const [use, area] of structureAreas(building, structureId)) {
      total += area;
      if (area > bestArea) {
        best = use;
        bestArea = area;
      }
    }
  }
  return { use: best, areaSqFt: total };
}

export function locateSensor(building: BuildingConfig | null | undefined, sensorId: string): SensorSite | null {
  if (!building) return null;
  for (const floor of building.floors) {
    const sensor = floor.sensors.find((s) => s.id === sensorId);
    if (!sensor) continue;
    const structure = building.structures?.find((s) => s.id === floor.structureId) ?? null;
    const peersOnFloor = Math.max(1, floor.sensors.filter((s) => s.type === sensor.type && (s.role ?? '') === (sensor.role ?? '')).length);
    const whole = dominantUse(building, floor.structureId ?? null);
    return {
      sensor,
      floor,
      structure,
      use: spaceUse(floor, structure, sensor.name),
      floorAreaSqFt: floor.sqft,
      peersOnFloor,
      affectedSqFt: floor.sqft / peersOnFloor,
      structureAreaSqFt: whole.areaSqFt,
      structureUse: whole.use,
    };
  }
  return null;
}
