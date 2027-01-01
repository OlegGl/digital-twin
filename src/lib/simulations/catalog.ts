/**
 * What a simulation can include for a building: its equipment by system, its
 * sensors with their alarm limits, the utilities, the controls with their
 * ranges and the design weather — everything the editor needs, with positions
 * so the 3D view can highlight what is picked. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { buildPlant } from '@/lib/model/plant';
import { DESIGN_WEATHER, DESIGN_WEATHER_INFO } from '@/lib/whatif/changes';
import { modelEquipment } from '@/lib/whatif/dependencies';
import { controlDefs } from './controls';
import { UTILITY_LABEL } from './describe';
import { alarmLimitsOf } from './sensors';
import {
  MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH, MAX_RUNS_KEPT, MAX_SIMULATION_ITEMS, MAX_WINDOW_DAYS, MAX_WINDOW_HOURS, MAX_WINDOW_MONTHS, UTILITIES,
  type SimulationCatalog,
} from './types';
import { UTILITY_MODEL_EFFECT, UTILITY_SYSTEM, utilitySources } from './utilities';

export function simulationCatalog(building: BuildingConfig): SimulationCatalog {
  const structures = new Map((building.structures ?? []).map((s) => [s.id, s.name]));
  const floorByNumber = new Map(building.floors.map((f) => [f.number, f]));
  return {
    buildingId: building.id,
    equipment: building.systems.map((system) => ({
      systemType: system.type,
      nodes: system.nodes.map((node) => {
        const floor = floorByNumber.get(node.floor);
        const structureId = floor?.structureId ?? null;
        const equipment = modelEquipment(node);
        return {
          id: node.id,
          name: node.name,
          kind: node.nodeType,
          description: node.description,
          floorNumber: node.floor,
          floorId: floor?.id ?? null,
          floorName: floor?.name ?? null,
          structureId,
          structureName: structureId ? structures.get(structureId) ?? null : null,
          units: equipment?.units ?? null,
          modelKind: equipment?.kind ?? null,
          position: node.position,
        };
      }),
    })),
    sensors: building.floors.flatMap((floor) =>
      floor.sensors.map((sensor) => {
        const { limits, note } = alarmLimitsOf(sensor);
        const structureId = floor.structureId ?? null;
        return {
          id: sensor.id,
          name: sensor.name,
          type: sensor.type,
          role: sensor.role ?? null,
          unit: sensor.unit,
          min: sensor.min,
          max: sensor.max,
          floorId: floor.id,
          floorName: floor.name,
          structureId,
          structureName: structureId ? structures.get(structureId) ?? null : null,
          alarmLimits: limits,
          alarmNote: note,
          position: sensor.position,
        };
      }),
    ),
    utilities: UTILITIES.map((utility) => ({
      utility,
      label: UTILITY_LABEL[utility],
      systemType: UTILITY_SYSTEM[utility],
      sources: utilitySources(building, utility).map((n) => ({ id: n.id, name: n.name, position: n.position })),
      modelEffect: UTILITY_MODEL_EFFECT[utility],
    })),
    controls: controlDefs(buildPlant(building).values),
    designWeather: DESIGN_WEATHER.map((id) => ({ id, ...DESIGN_WEATHER_INFO[id] })),
    limits: {
      maxItems: MAX_SIMULATION_ITEMS, maxWindowDays: MAX_WINDOW_DAYS, maxWindowHours: MAX_WINDOW_HOURS, maxWindowMonths: MAX_WINDOW_MONTHS,
      maxRunsKept: MAX_RUNS_KEPT, nameLength: MAX_NAME_LENGTH, descriptionLength: MAX_DESCRIPTION_LENGTH,
    },
  };
}
