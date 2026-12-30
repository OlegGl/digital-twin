/**
 * Which other points and which equipment to show beside an alert. Pure.
 *
 * Fewer and right beats more: a neighbour that has nothing to do with the
 * fault sends the operator to the wrong place.
 *
 * Equipment: only from the sensor's own system and own structure — the nodes
 * on its floor that serve this kind of point, else the first piece of real
 * equipment up the pipe graph inside the structure. Fire points show the fire
 * pump, and only when they are sprinkler / standpipe points.
 *
 * Points: same floor first, ranked by relevance (same type and role, shared
 * distinctive name words such as "Ballroom", freezer ↔ low-temp rack); then
 * the same point on the floors directly above and below and the structure's
 * main meter / panel of that system. Never another structure.
 */
import { SensorType } from '@/types';
import type { BuildingConfig, FloorConfig, SensorConfig, StructureConfig, SystemNodeConfig } from '@/lib/buildingSchema';

export interface SensorLocation {
  sensor: SensorConfig;
  floor: FloorConfig;
  structure?: StructureConfig;
}

// Words that say nothing about what a point serves.
const GENERIC = new Set([
  'water', 'supply', 'return', 'panel', 'main', 'level', 'room', 'rooms', 'floor', 'line', 'load', 'flow', 'north', 'south',
  'east', 'west', 'zone', 'temp', 'detection', 'corridor', 'house', 'unit', 'domestic', 'cold', 'system', 'meter', 'service',
  'fire', 'smoke', 'elevator', 'lighting', 'door', 'doors', 'reader', 'lobby', 'homes', 'residences', 'guest', 'hotel', 'with',
  'from', 'and', 'the', 'walk', 'tenant', 'control', 'centre', 'center', 'output', 'pressure', 'switch', 'plant', 'riser', 'side',
]);

// Words that mean the same equipment family.
const FAMILIES: Array<[family: string, pattern: RegExp]> = [
  ['low-temp', /freez|frozen|low temp/i],
  ['medium-temp', /cooler|dairy|deli|medium temp/i],
  ['chilled-water', /chill|cooling tower|condenser water/i],
  ['heating-water', /boiler|heating hot water/i],
  ['kitchen', /kitchen|hood|bakery|oven|range/i],
  ['event', /ballroom|banquet|event|pre-function|meeting room/i],
  ['ev', /ev charging/i],
];

function words(name: string, structure?: StructureConfig): Set<string> {
  const skip = new Set((structure?.name ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean));
  const out = new Set<string>();
  for (const w of name.toLowerCase().split(/[^a-z]+/)) {
    if (w.length >= 4 && !GENERIC.has(w) && !skip.has(w)) out.add(w);
  }
  for (const [family, pattern] of FAMILIES) {
    if (pattern.test(name)) out.add(`#${family}`);
  }
  return out;
}

function shared(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

const roleOf = (s: SensorConfig) => (s.type === SensorType.HVAC ? s.role ?? 'zone-temp' : undefined);
const MAIN_POINT = /^(?!.*tenant).*(\bmain\b|\bmeter\b|service|switchboard|control panel)/i;
const plain = (name: string) => name.replace(/\d+/g, '#');
/** Types whose points can be worth a look for a fault on another system, when their names say so. */
const CROSS_TYPES = new Set<SensorType>([SensorType.HVAC, SensorType.ELECTRICAL, SensorType.WATER, SensorType.GAS]);
/** A gas line and the suppression / detection around it belong together. */
const CROSS_TYPES_GAS = new Set<SensorType>([...CROSS_TYPES, SensorType.FIRE]);
const MAX_RELATED = 4;

export function relatedSensors(building: BuildingConfig, loc: SensorLocation): string[] {
  const { sensor, floor, structure } = loc;
  const own = words(sensor.name, structure);
  const role = roleOf(sensor);
  const crossTypes = sensor.type === SensorType.GAS ? CROSS_TYPES_GAS : CROSS_TYPES;

  // Same floor, scored. A point of the same type but a different role (a zone
  // next to a freezer) or of another system only counts when the names connect them.
  const scored: Array<{ id: string; score: number }> = [];
  for (const other of floor.sensors) {
    if (other.id === sensor.id) continue;
    const common = shared(own, words(other.name, structure));
    let score = 0;
    if (other.type === sensor.type && roleOf(other) === role) score = 4 + common;
    else if (common > 0 && (other.type === sensor.type || crossTypes.has(other.type))) score = 1 + common;
    if (score > 0) scored.push({ id: other.id, score });
  }
  // When some points of the same kind are tied to this one by name (the other
  // freezer on the rack, the rooms off the ballroom), the rest of that kind are left out.
  const tied = scored.some((x) => x.score > 4);
  const kept = scored.filter((x) => !(tied && x.score === 4));
  kept.sort((a, b) => b.score - a.score);
  const ids = kept.slice(0, MAX_RELATED).map((x) => x.id);

  // Room left: the same point one floor up and down, and the structure's main point of this system.
  if (ids.length < MAX_RELATED) {
    const sameStructure = building.floors.filter((f) => f.id !== floor.id && f.structureId === floor.structureId);
    const adjacent = sameStructure
      .filter((f) => Math.abs(f.number - floor.number) === 1)
      .sort((a, b) => a.number - b.number);
    for (const f of adjacent) {
      // On residential and guest floors the twin has the same name apart from the level number.
      const twin = f.sensors.find((s) => s.type === sensor.type && roleOf(s) === role && plain(s.name) === plain(sensor.name));
      if (twin && ids.length < MAX_RELATED) ids.push(twin.id);
    }
    if (ids.length < MAX_RELATED && !MAIN_POINT.test(sensor.name)) {
      const mains = [floor, ...sameStructure]
        .flatMap((f) => f.sensors)
        .filter((s) => s.id !== sensor.id && s.type === sensor.type && roleOf(s) === role && MAIN_POINT.test(s.name) && !ids.includes(s.id));
      if (mains.length > 0) ids.push(mains[0].id);
    }
  }
  return ids;
}

/** Which MEP system a sensor of a given type hangs off (FIRE is handled separately). */
const SYSTEM_FOR: Partial<Record<SensorType, SensorType>> = {
  [SensorType.HVAC]: SensorType.HVAC,
  [SensorType.ELECTRICAL]: SensorType.ELECTRICAL,
  [SensorType.WATER]: SensorType.WATER,
  [SensorType.GAS]: SensorType.GAS,
  [SensorType.ELEVATOR]: SensorType.ELECTRICAL,
  [SensorType.SECURITY]: SensorType.ELECTRICAL,
  [SensorType.LIGHTING]: SensorType.ELECTRICAL,
};

/** HVAC equipment that serves each kind of point. */
const SERVES: Record<string, { include?: RegExp; exclude?: RegExp }> = {
  'cold-storage': { include: /refriger|rack|condens|compress|freez|cooler/i },
  'chilled-water': { include: /chill|cooling tower|condenser/i },
  'process-temp': {},
  'zone-temp': { exclude: /refriger|\brack|condens|boiler|chiller|cooling tower/i },
};

/** Node types that are a piece of equipment an operator can go to (not a pipe run or an end load elsewhere). */
const ACTIONABLE = new Set(['source', 'equipment', 'panel', 'valve', 'meter']);

export function relatedNodes(building: BuildingConfig, loc: SensorLocation): string[] {
  const { sensor, floor, structure } = loc;

  if (sensor.type === SensorType.FIRE) {
    if (!/sprinkler|standpipe|fire pump/i.test(sensor.name)) return [];
    const pump = building.systems.flatMap((s) => s.nodes).find((n) => /fire pump/i.test(n.name));
    return pump ? [pump.id] : [];
  }

  const systemType = SYSTEM_FOR[sensor.type];
  const system = systemType && building.systems.find((s) => s.type === systemType);
  if (!system) return [];

  // Only nodes in the sensor's own structure.
  const structureOfFloor = new Map(building.floors.map((f) => [f.number, f.structureId]));
  const mine = system.nodes.filter((n) => structureOfFloor.get(n.floor) === floor.structureId);
  if (mine.length === 0) return [];

  const own = words(sensor.name, structure);
  const serves = sensor.type === SensorType.HVAC ? SERVES[sensor.role ?? 'zone-temp'] ?? {} : {};
  const fits = (n: SystemNodeConfig) =>
    (!serves.include || serves.include.test(n.name)) && !(serves.exclude && serves.exclude.test(n.name));
  const p = sensor.position;
  const distance = (n: SystemNodeConfig) => (n.position.x - p.x) ** 2 + (n.position.y - p.y) ** 2 + (n.position.z - p.z) ** 2;

  const sameFloor = mine
    .filter((n) => n.floor === floor.number && fits(n))
    .map((n) => ({ n, common: shared(own, words(n.name, structure)) }))
    .sort((a, b) => b.common - a.common || distance(a.n) - distance(b.n));
  if (sameFloor.length > 0) {
    // When a name match exists (AHU-2 Rainier Ballroom for the ballroom) it is the answer; otherwise the nearest two.
    const named = sameFloor.filter((x) => x.common > 0);
    return (named.length > 0 ? named : sameFloor).slice(0, 2).map((x) => x.n.id);
  }
  if (mine.some((n) => n.floor === floor.number)) return []; // equipment on the floor, none of it for this point

  // Nothing on the floor: start at the nearest node of the structure and walk
  // up the pipe graph to the first piece of equipment, staying inside the structure.
  const inStructure = new Set(mine.map((n) => n.id));
  const byId = new Map(mine.map((n) => [n.id, n]));
  const nearest = [...mine].sort(
    (a, b) => Math.abs(a.floor - floor.number) - Math.abs(b.floor - floor.number) || a.floor - b.floor,
  )[0];
  let frontier: SystemNodeConfig[] = [nearest];
  const seen = new Set<string>([nearest.id]);
  for (let hop = 0; frontier.length > 0 && hop < 6; hop++) {
    const hit = frontier.find((n) => ACTIONABLE.has(n.nodeType) && fits(n));
    if (hit) return [hit.id];
    const next: SystemNodeConfig[] = [];
    for (const n of frontier) {
      for (const pipe of system.pipes) {
        if (pipe.toNode !== n.id || seen.has(pipe.fromNode) || !inStructure.has(pipe.fromNode)) continue;
        seen.add(pipe.fromNode);
        next.push(byId.get(pipe.fromNode)!);
      }
    }
    frontier = next;
  }
  return [];
}
