/**
 * Finding a piece of equipment or a sensor by typing: the alternative to
 * clicking it in the 3D view (78 pieces of equipment, 510 sensors). Pure.
 */
import { SENSOR_LABELS, type SensorType } from '@/types';
import type { SimulationCatalog } from '@/lib/simulations/types';

export interface SearchEntry {
  kind: 'equipment' | 'sensor';
  id: string;
  name: string;
  /** "HVAC · Aria Tower · Roof" */
  detail: string;
  systemType: string;
  /** Lower-case text the words of a query are looked for in. */
  text: string;
}

export const systemLabel = (type: string): string => SENSOR_LABELS[type as SensorType] ?? type;

/** "Aria Tower · Roof", without saying a name twice when one contains the other. */
export function placeLabel(structureName: string | null, floorName: string | null): string {
  if (!structureName) return floorName ?? '';
  if (!floorName) return structureName;
  const structure = structureName.split(' — ')[0];
  if (floorName.toLowerCase().includes(structure.toLowerCase())) return floorName;
  return `${structure} · ${floorName}`;
}

export function searchIndex(catalog: SimulationCatalog): SearchEntry[] {
  const entries: SearchEntry[] = [];
  for (const group of catalog.equipment) {
    for (const node of group.nodes) {
      const system = systemLabel(group.systemType);
      const detail = [system, placeLabel(node.structureName, node.floorName)].filter(Boolean).join(' · ');
      entries.push({ kind: 'equipment', id: node.id, name: node.name, detail, systemType: group.systemType, text: `${node.name} ${detail} ${node.kind} ${node.id} equipment`.toLowerCase() });
    }
  }
  for (const sensor of catalog.sensors) {
    const detail = [systemLabel(sensor.type), placeLabel(sensor.structureName, sensor.floorName)].filter(Boolean).join(' · ');
    entries.push({ kind: 'sensor', id: sensor.id, name: sensor.name, detail, systemType: sensor.type, text: `${sensor.name} ${detail} ${sensor.unit} ${sensor.id} sensor`.toLowerCase() });
  }
  return entries;
}

/**
 * Entries that hold every word of the query, best first: a name that starts
 * with the query, then a name that holds all its words, then the rest;
 * equipment before sensors, then by name. `total` counts all that match.
 */
export function searchCatalog(index: SearchEntry[], query: string, limit = 12): { hits: SearchEntry[]; total: number } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { hits: [], total: 0 };
  const whole = words.join(' ');
  const rank = (e: SearchEntry) => {
    const name = e.name.toLowerCase();
    if (name.startsWith(whole)) return 0;
    if (words.every((w) => name.includes(w))) return 1;
    return 2;
  };
  const matches = index
    .filter((e) => words.every((w) => e.text.includes(w)))
    .map((e) => ({ e, r: rank(e) }))
    .sort((a, b) => a.r - b.r || (a.e.kind === b.e.kind ? 0 : a.e.kind === 'equipment' ? -1 : 1) || a.e.name.localeCompare(b.e.name));
  return { hits: matches.slice(0, limit).map((m) => m.e), total: matches.length };
}
