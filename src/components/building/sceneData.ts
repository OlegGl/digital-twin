import { Sensor } from '@/types';
import { defaultBuilding } from '@/data/building';
import type { BuildingConfig } from '@/lib/buildingSchema';

/** The sensors the 3D scene draws: the selected building's, or the bundled default while it loads. */
export function sensorsFromConfig(config: BuildingConfig | null | undefined): Sensor[] {
  if (config) {
    return config.floors.flatMap((f) =>
      f.sensors.map((s) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        floorId: f.id,
        position: s.position,
        unit: s.unit,
        min: s.min,
        max: s.max,
        status: s.status,
      })),
    );
  }
  return defaultBuilding.floors.flatMap((f) => f.sensors);
}

/** "Structure · Floor" for a sensor, from the building configuration. */
export function sensorPlace(config: BuildingConfig | null | undefined, floorId: string): string {
  return sensorPlaceParts(config, floorId).join(' · ');
}

/** [structure, floor] without repeating a name that contains the other. */
export function sensorPlaceParts(config: BuildingConfig | null | undefined, floorId: string): string[] {
  const floor = config?.floors.find((f) => f.id === floorId);
  if (!floor) return [`Floor ${floorId.replace(/^f/, '')}`];
  const structure = config?.structures?.find((s) => s.id === floor.structureId)?.name;
  if (structure && floor.name.toLowerCase().includes(structure.toLowerCase())) return [floor.name];
  if (structure && structure.toLowerCase().includes(floor.name.toLowerCase())) return [structure];
  return [structure, floor.name].filter((x): x is string => !!x);
}

/** Shortest horizontal distance from a point to the edge of a floor outline. */
export function distanceToOutline(outline: [number, number][], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < outline.length; i++) {
    const [ax, az] = outline[i];
    const [bx, bz] = outline[(i + 1) % outline.length];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
    best = Math.min(best, Math.hypot(x - (ax + t * dx), z - (az + t * dz)));
  }
  return best;
}

export type SensorLiveStatus = 'normal' | 'warning' | 'alert';
