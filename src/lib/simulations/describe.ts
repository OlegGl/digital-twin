/**
 * A simulation's items in words, for lists and chips. Pure; needs the building
 * only for the names of the equipment and sensors an item points at.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { DESIGN_WEATHER_INFO } from '@/lib/whatif/changes';
import { controlLabel } from './controls';
import type { ItemChip, SimulationItem, Utility } from './types';
import { whenLabel } from './window';

export const UTILITY_LABEL: Record<Utility, string> = { electricity: 'Electricity', gas: 'Gas', water: 'Water' };

const signed = (v: number) => `${v > 0 ? '+' : '−'}${Math.abs(v)}`;

export interface NameIndex {
  nodes: Map<string, string>;
  sensors: Map<string, { name: string; unit: string }>;
}

export function nameIndex(building: Pick<BuildingConfig, 'systems' | 'floors'> | null): NameIndex {
  const nodes = new Map<string, string>();
  const sensors = new Map<string, { name: string; unit: string }>();
  for (const system of building?.systems ?? []) for (const node of system.nodes) nodes.set(node.id, node.name);
  for (const floor of building?.floors ?? []) for (const sensor of floor.sensors) sensors.set(sensor.id, { name: sensor.name, unit: sensor.unit });
  return { nodes, sensors };
}

/** One short label for an item: "Cold snap: 20–32 °F", "Out of service: … (1 unit)", "Gas supply lost", "… reads 86 °F". */
export function itemLabel(item: SimulationItem, names: NameIndex): string {
  switch (item.type) {
    case 'weather': {
      const shift = item.offsetF ? `Outdoor ${signed(item.offsetF)} °F` : '';
      if (!item.design) return shift || 'Weather unchanged';
      const info = DESIGN_WEATHER_INFO[item.design];
      return `${info.label}: ${info.lowF}–${info.highF} °F${shift ? `, ${signed(item.offsetF!)} °F` : ''}`;
    }
    case 'equipment':
      return `Out of service: ${names.nodes.get(item.nodeId) ?? item.nodeId}${item.units ? ` (${item.units} unit${item.units === 1 ? '' : 's'})` : ''}`;
    case 'utility':
      return `${UTILITY_LABEL[item.utility]} supply lost`;
    case 'sensor': {
      const sensor = names.sensors.get(item.sensorId);
      const name = sensor?.name ?? item.sensorId;
      return item.reading.kind === 'offline' ? `${name} not reporting` : `${name} reads ${item.reading.value}${sensor?.unit ? ` ${sensor.unit}` : ''}`;
    }
    case 'control':
      return controlLabel(item.control, item.value);
  }
}

export function itemChips(items: SimulationItem[], names: NameIndex): ItemChip[] {
  return items.map((item) => ({
    itemId: item.id,
    type: item.type,
    label: itemLabel(item, names),
    when: whenLabel(item.when),
    ...(item.type === 'equipment' ? { nodeId: item.nodeId } : {}),
    ...(item.type === 'sensor' ? { sensorId: item.sensorId } : {}),
  }));
}
