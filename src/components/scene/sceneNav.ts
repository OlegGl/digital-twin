/**
 * Navigation model of the 3D view: Site › Structure › Floor › Point.
 *
 * The view always has one "focus": the whole site, one structure, or one floor
 * of a structure. The focus decides what is drawn in full, what is ghosted and
 * which points are listed — so the scene never shows everything at once.
 */
import type { BuildingConfig, FloorConfig, StructureConfig } from '@/lib/buildingSchema';
import type { Alert, AlertsResponse } from '@/lib/monitoring/types';
import { groupState, silencedSensorIds, type GroupState } from '@/components/monitoring/HealthOverview';

export interface SceneFloor {
  floor: FloorConfig;
  /** World height of the floor's underside. */
  base: number;
  /** Short label for steppers: "L7", "P1", "Roof". */
  short: string;
}

export interface SceneStructure {
  structure: StructureConfig;
  /** Short name for markers and breadcrumbs: "Aria Tower". */
  shortName: string;
  /** Floors bottom to top. */
  floors: SceneFloor[];
  sensorIds: Set<string>;
  /** Where the world marker floats. */
  marker: [number, number, number];
  /** Centre of the structure's volume and the radius that contains it. */
  centre: [number, number, number];
  radius: number;
  /** Any part below the ground plane (the ground is hidden while it is focused). */
  belowGrade: boolean;
}

export interface SceneIndex {
  structures: SceneStructure[];
  byId: Map<string, SceneStructure>;
  /** sensor id → { structureId, floorId } */
  placeOf: Map<string, { structureId: string | null; floorId: string }>;
}

/** Explicit `elevation`, else floors stacked by number (same rule as the model). */
function floorBases(config: BuildingConfig): Map<string, number> {
  const bases = new Map<string, number>();
  let stack = 0;
  for (const floor of [...config.floors].sort((a, b) => a.number - b.number)) {
    if (typeof floor.elevation === 'number') bases.set(floor.id, floor.elevation);
    else {
      bases.set(floor.id, stack);
      stack += floor.height;
    }
  }
  return bases;
}

function shortFloorLabel(floor: FloorConfig, index: number): string {
  const name = floor.name;
  const level = /\bL(\d+)\b/.exec(name);
  if (level) return `L${level[1]}`;
  const garage = /\bP(\d+)\b/.exec(name);
  if (garage) return `P${garage[1]}`;
  if (/roof/i.test(name)) return 'Roof';
  if (/lobby/i.test(name)) return 'Lobby';
  if (/plaza/i.test(name)) return 'Plaza';
  if (/street/i.test(name)) return 'Street';
  return `L${index + 1}`;
}

export function buildSceneIndex(config: BuildingConfig | null | undefined): SceneIndex {
  const index: SceneIndex = { structures: [], byId: new Map(), placeOf: new Map() };
  if (!config) return index;
  const bases = floorBases(config);
  for (const floor of config.floors) {
    for (const s of floor.sensors) index.placeOf.set(s.id, { structureId: floor.structureId ?? null, floorId: floor.id });
  }
  for (const structure of config.structures ?? []) {
    const own = config.floors
      .filter((f) => f.structureId === structure.id)
      .map((floor) => ({ floor, base: bases.get(floor.id) ?? 0 }))
      .sort((a, b) => a.base - b.base);
    if (own.length === 0) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let low = Infinity, high = -Infinity;
    const sensorIds = new Set<string>();
    for (const { floor, base } of own) {
      for (const [x, z] of floor.outline) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      low = Math.min(low, base);
      high = Math.max(high, base + floor.height);
      for (const s of floor.sensors) sensorIds.add(s.id);
    }
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const radius = Math.hypot(maxX - minX, high - low, maxZ - minZ) / 2;
    const entry: SceneStructure = {
      structure,
      shortName: structure.name.split(' — ')[0],
      floors: own.map((f, i) => ({ ...f, short: shortFloorLabel(f.floor, i) })),
      sensorIds,
      marker: structure.label ? [structure.label.x, structure.label.y, structure.label.z] : [cx, Math.max(high, 0) + 14, cz],
      centre: [cx, (low + high) / 2, cz],
      radius,
      belowGrade: low < 0,
    };
    index.structures.push(entry);
    index.byId.set(structure.id, entry);
  }
  return index;
}

/** Health of one group of points, by the same convention as the dashboard tiles. */
export function groupHealth(data: AlertsResponse | null | undefined, open: Alert[], sensorIds: ReadonlySet<string>): GroupState {
  const own = open.filter((a) => sensorIds.has(a.sensorId));
  const silenced = silencedSensorIds(data?.sensorStatus, open).filter((id) => sensorIds.has(id)).length;
  return groupState(own, !!data, undefined, silenced);
}

/** What the marker and the window show at a glance. */
export type HealthTone = 'ok' | 'warning' | 'critical' | 'calm' | 'unknown';

export function healthTone(g: GroupState): HealthTone {
  if (g.status === 'unknown') return 'unknown';
  if (g.open === 0) return g.silenced > 0 ? 'warning' : 'ok';
  if (g.calm) return 'calm';
  return g.status === 'critical' ? 'critical' : g.status === 'warning' ? 'warning' : 'ok';
}

export const TONE_HEX: Record<HealthTone, string> = {
  ok: '#4ade80',
  warning: '#f59e0b',
  critical: '#ef4444',
  calm: '#7dd3fc',
  unknown: '#6b7280',
};

// ── URL state ────────────────────────────────────────────────────────────────

export interface SceneSelection {
  structureId: string | null;
  floorId: string | null;
  sensorId: string | null;
}

/** Keep the address shareable without a navigation (Next syncs useSearchParams). */
export function writeSelection(sel: SceneSelection): void {
  const url = new URL(window.location.href);
  const set = (key: string, value: string | null) => {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  };
  set('structure', sel.structureId);
  set('floor', sel.structureId ? sel.floorId : null);
  set('sensor', sel.sensorId);
  const next = `${url.pathname}${url.search}`;
  if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, '', next);
}
