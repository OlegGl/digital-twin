/**
 * Which other points and which equipment to show beside an alert. Pure.
 *
 * Fewer and right beats more: a neighbour that has nothing to do with the
 * fault sends the operator to the wrong place.
 *
 * Equipment: from the sensor's own system, starting in its own structure.
 * Water, gas and electrical points list what feeds them, in upstream order
 * toward the source — never a downstream end use. HVAC points list the
 * equipment on their floor that serves this kind of point. Sprinkler points
 * show the fire pump; CO / NO₂ detection shows the exhaust fans it controls.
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

/** How many pieces of upstream equipment to list. */
const MAX_UPSTREAM = 3;

/**
 * Piped / wired systems (water, gas, electrical): the node that feeds the
 * sensor, then the nodes upstream of it in order, toward the source. Never a
 * downstream end use: a gas or water "terminal" is the load the sensor sits
 * on, so the list starts one step up from it.
 */
function upstreamChain(
  system: { nodes: SystemNodeConfig[]; pipes: Array<{ fromNode: string; toNode: string }> },
  mine: SystemNodeConfig[],
  loc: SensorLocation,
  own: Set<string>,
  distance: (n: SystemNodeConfig) => number,
): string[] {
  const { sensor, floor, structure } = loc;
  const byId = new Map(system.nodes.map((n) => [n.id, n]));
  const parentOf = (n: SystemNodeConfig) => {
    const from = system.pipes.find((x) => x.toNode === n.id)?.fromNode;
    return from ? byId.get(from) : undefined;
  };

  const onFloor = mine
    .filter((n) => n.floor === floor.number)
    .map((n) => ({ n, common: shared(own, words(n.name, structure)) }));
  let start: SystemNodeConfig | undefined;
  if (sensor.type === SensorType.ELEVATOR) {
    // Nothing in the model is closer to a car than the switchboard that powers it.
    start = [...onFloor.map((x) => x.n), ...mine].find((n) => /switchboard|main distribution|switchgear/i.test(n.name));
    return start ? [start.id] : [];
  }
  // The fire pump is only upstream of fire points.
  const candidates = onFloor.filter((x) => /fire/i.test(sensor.name) || !/fire pump/i.test(x.n.name));
  if (candidates.length > 0) {
    const named = candidates.filter((x) => x.common > 0).sort((a, b) => b.common - a.common || distance(a.n) - distance(b.n));
    if (named.length > 0) {
      start = named[0].n;
    } else if (/\bmain\b|service|switchboard/i.test(sensor.name)) {
      // A main / service point: the node on the floor that everything else hangs off.
      const onFloorIds = new Set(candidates.map((x) => x.n.id));
      const roots = candidates.filter((x) => !onFloorIds.has(parentOf(x.n)?.id ?? ''));
      start = (roots.find((x) => x.n.nodeType === 'panel' || x.n.nodeType === 'equipment') ?? roots[0] ?? candidates[0]).n;
    } else {
      // No name to go by: the nearest distribution point on the floor rather than somebody else's end load.
      const feeders = candidates.filter((x) => x.n.nodeType === 'panel' || x.n.nodeType === 'equipment' || x.n.nodeType === 'junction');
      start = (feeders.length > 0 ? feeders : candidates).sort((a, b) => distance(a.n) - distance(b.n))[0].n;
    }
  } else if (onFloor.length > 0) {
    return [];
  } else {
    start = [...mine].sort((a, b) => Math.abs(a.floor - floor.number) - Math.abs(b.floor - floor.number) || a.floor - b.floor)[0];
    // A terminal on another floor is somebody else's load, not what feeds this one.
    if (start.nodeType === 'terminal') start = parentOf(start);
  }
  const endUse = sensor.type === SensorType.GAS || sensor.type === SensorType.WATER;
  for (let hop = 0; start && endUse && start.nodeType === 'terminal' && hop < 4; hop++) start = parentOf(start);

  const ids: string[] = [];
  const seen = new Set<string>();
  for (let node = start; node && ids.length < MAX_UPSTREAM && !seen.has(node.id); node = parentOf(node)) {
    seen.add(node.id);
    // Somebody else's end use on the way up (a kitchen tapped off the same line) is passed over.
    if (!(endUse && node.nodeType === 'terminal')) ids.push(node.id);
  }
  return ids;
}

/** Node types that are a piece of equipment an operator can go to (not a pipe run or an end load elsewhere). */
const ACTIONABLE = new Set(['source', 'equipment', 'panel', 'valve', 'meter']);

export function relatedNodes(building: BuildingConfig, loc: SensorLocation): string[] {
  const { sensor, floor, structure } = loc;
  const structureOfFloor = new Map(building.floors.map((f) => [f.number, f.structureId]));

  if (sensor.type === SensorType.FIRE) {
    // Sprinkler / standpipe points hang off the fire pump.
    if (/sprinkler|standpipe|fire pump/i.test(sensor.name)) {
      const pump = building.systems.flatMap((s) => s.nodes).find((n) => /fire pump/i.test(n.name));
      return pump ? [pump.id] : [];
    }
    // Gas detection (CO / NO₂) controls the ventilation of its space: the exhaust fans of its own structure.
    if (/\bCO\b|NO₂|NO2|gas detect/i.test(sensor.name)) {
      const fans = building.systems
        .filter((s) => s.type === SensorType.HVAC)
        .flatMap((s) => s.nodes)
        .filter((n) => /exhaust/i.test(n.name) && structureOfFloor.get(n.floor) === floor.structureId)
        .sort((a, b) => Number(ACTIONABLE.has(b.nodeType)) - Number(ACTIONABLE.has(a.nodeType)));
      return fans.length > 0 ? [fans[0].id] : [];
    }
    return [];
  }

  const systemType = SYSTEM_FOR[sensor.type];
  const system = systemType && building.systems.find((s) => s.type === systemType);
  if (!system) return [];

  // Start from the sensor's own structure.
  const mine = system.nodes.filter((n) => structureOfFloor.get(n.floor) === floor.structureId);
  if (mine.length === 0) return [];

  const own = words(sensor.name, structure);
  const serves = sensor.type === SensorType.HVAC ? SERVES[sensor.role ?? 'zone-temp'] ?? {} : {};
  const fits = (n: SystemNodeConfig) =>
    (!serves.include || serves.include.test(n.name)) && !(serves.exclude && serves.exclude.test(n.name));
  const p = sensor.position;
  const distance = (n: SystemNodeConfig) => (n.position.x - p.x) ** 2 + (n.position.y - p.y) ** 2 + (n.position.z - p.z) ** 2;

  if (sensor.type !== SensorType.HVAC) return upstreamChain(system, mine, loc, own, distance);

  // HVAC: the air-side or plant equipment that serves this kind of point. (The
  // HVAC graph mixes air and water circuits, so walking it upstream from an air
  // handler lists plant that has nothing to do with the room.)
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
