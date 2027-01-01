/**
 * What the 3D view highlights for a simulation: one mark per piece of
 * equipment or sensor that an item is about (a lost utility marks where that
 * supply enters the building). Pure.
 */
import { UTILITY_LABEL } from '@/lib/simulations/describe';
import type { Position3, SimulationCatalog } from '@/lib/simulations/types';
import type { FocusBounds } from '@/components/scene/fault/focusStyle';
import type { DraftItem } from './draft';

export interface SceneMark {
  /** "node:<id>" or "sensor:<id>". */
  key: string;
  kind: 'node' | 'sensor';
  id: string;
  /** The items that put it there; the first is the one a click selects. */
  itemIds: string[];
  name: string;
  /** "out of service", "reads 90 °F", "not reporting", "gas supply lost". */
  detail: string;
  x: number;
  y: number;
  z: number;
}

export interface CatalogIndex {
  nodes: Map<string, SimulationCatalog['equipment'][number]['nodes'][number] & { systemType: string }>;
  sensors: Map<string, SimulationCatalog['sensors'][number]>;
}

export function catalogIndex(catalog: SimulationCatalog | null): CatalogIndex {
  const nodes: CatalogIndex['nodes'] = new Map();
  for (const group of catalog?.equipment ?? []) for (const node of group.nodes) nodes.set(node.id, { ...node, systemType: group.systemType });
  return { nodes, sensors: new Map((catalog?.sensors ?? []).map((s) => [s.id, s])) };
}

/** The marks of a draft's items, in the order of the items; one mark per place, however many items point at it. */
export function sceneMarks(items: DraftItem[], catalog: SimulationCatalog | null, index: CatalogIndex = catalogIndex(catalog)): SceneMark[] {
  const marks = new Map<string, SceneMark>();
  const add = (kind: 'node' | 'sensor', id: string, itemId: string, name: string, detail: string, p: Position3) => {
    const key = `${kind}:${id}`;
    const existing = marks.get(key);
    if (!existing) {
      marks.set(key, { key, kind, id, itemIds: [itemId], name, detail, x: p.x, y: p.y, z: p.z });
      return;
    }
    if (!existing.itemIds.includes(itemId)) existing.itemIds.push(itemId);
    if (!existing.detail.split(' · ').includes(detail)) existing.detail = `${existing.detail} · ${detail}`;
  };
  for (const item of items) {
    if (item.type === 'equipment') {
      const node = index.nodes.get(item.nodeId);
      if (node) add('node', node.id, item.id, node.name, 'out of service', node.position);
    } else if (item.type === 'sensor') {
      const sensor = index.sensors.get(item.sensorId);
      if (!sensor) continue;
      const detail = item.offline ? 'not reporting' : item.value === null ? 'reading to be set' : `reads ${item.value} ${sensor.unit}`.trim();
      add('sensor', sensor.id, item.id, sensor.name, detail, sensor.position);
    } else if (item.type === 'utility') {
      const utility = catalog?.utilities.find((u) => u.utility === item.utility);
      for (const source of utility?.sources ?? []) add('node', source.id, item.id, source.name, `${UTILITY_LABEL[item.utility].toLowerCase()} supply lost`, source.position);
    }
  }
  return [...marks.values()];
}

/** The marks an item put in the scene (none for weather and controls: they have no place). */
export const marksOfItem = (marks: SceneMark[], itemId: string): SceneMark[] => marks.filter((m) => m.itemIds.includes(itemId));

/** The sphere that holds the given points — what the camera frames — and how they lie. Null for no points. */
export function boundsOf(points: Array<{ x: number; y: number; z: number }>): FocusBounds | null {
  if (points.length === 0) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    [p.x, p.y, p.z].forEach((v, i) => {
      min[i] = Math.min(min[i], v);
      max[i] = Math.max(max[i], v);
    });
  }
  const centre: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.max(45, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2 + 14);
  // Principal horizontal direction (2 × 2 covariance of x, z): the camera looks across it.
  const mx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const mz = points.reduce((s, p) => s + p.z, 0) / points.length;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    szz += (p.z - mz) ** 2;
    sxz += (p.x - mx) * (p.z - mz);
  }
  const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const horizontal = Math.hypot(max[0] - min[0], max[2] - min[2]);
  const vertical = max[1] - min[1];
  return { centre, radius, axis: horizontal > 30 ? [Math.cos(angle), Math.sin(angle)] : null, tall: vertical > horizontal * 1.2 };
}
