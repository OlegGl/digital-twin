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
  const floor = config?.floors.find((f) => f.id === floorId);
  if (!floor) return `Floor ${floorId.replace(/^f/, '')}`;
  const structure = config?.structures?.find((s) => s.id === floor.structureId);
  return [structure?.name, floor.name].filter(Boolean).join(' · ');
}

export type SensorLiveStatus = 'normal' | 'warning' | 'alert';
