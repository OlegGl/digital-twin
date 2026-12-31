/**
 * What depends on a piece of equipment, read from the twin's drawing: the
 * `systems[].nodes` and `pipes` of the building configuration, each pipe taken
 * as "fromNode feeds toNode".
 *
 * The drawing is demo-level. It shows one line per connection, does not say
 * whether two feeds into a node are the same service, and does not connect the
 * systems with each other (no gas line to a boiler, no feeder to a pump). So
 * every answer here is "per the twin's drawing", never a statement about the
 * real building's single-line diagrams.
 */
import type { BuildingConfig, SystemNodeConfig } from '@/lib/buildingSchema';
import type { WhatIfChanges } from './changes';

export class UnknownNodeError extends Error {
  constructor(readonly nodeId: string) {
    super(`No equipment with id "${nodeId}" in this building`);
    this.name = 'UnknownNodeError';
  }
}

export const DRAWING_BASIS = 'per the twin’s drawing';

interface Edge {
  from: string;
  to: string;
  label: string | null;
}

export interface DependencyGraph {
  nodes: Map<string, SystemNodeConfig>;
  /** Pipes leaving a node (what it feeds) and entering it (what feeds it). */
  feeds: Map<string, Edge[]>;
  fedBy: Map<string, Edge[]>;
}

export function buildDependencyGraph(building: Pick<BuildingConfig, 'systems'>): DependencyGraph {
  const nodes = new Map<string, SystemNodeConfig>();
  const feeds = new Map<string, Edge[]>();
  const fedBy = new Map<string, Edge[]>();
  for (const system of building.systems) {
    for (const node of system.nodes) {
      nodes.set(node.id, node);
      feeds.set(node.id, []);
      fedBy.set(node.id, []);
    }
  }
  for (const system of building.systems) {
    for (const pipe of system.pipes) {
      // A pipe to or from a node that is not drawn says nothing.
      if (!nodes.has(pipe.fromNode) || !nodes.has(pipe.toNode) || pipe.fromNode === pipe.toNode) continue;
      const edge: Edge = { from: pipe.fromNode, to: pipe.toNode, label: pipe.label ?? null };
      feeds.get(pipe.fromNode)!.push(edge);
      fedBy.get(pipe.toNode)!.push(edge);
    }
  }
  return { nodes, feeds, fedBy };
}

/** Everything reachable from `start` along the pipes, with its distance; `without` is treated as removed. */
function reach(graph: DependencyGraph, start: string[], without?: string): Map<string, number> {
  const seen = new Map<string, number>();
  let frontier = start.filter((id) => id !== without);
  for (const id of frontier) seen.set(id, 0);
  for (let depth = 1; frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const edge of graph.feeds.get(id) ?? []) {
        if (edge.to === without || seen.has(edge.to)) continue;
        seen.set(edge.to, depth);
        next.push(edge.to);
      }
    }
    frontier = next;
  }
  return seen;
}

// ─── what the behaviour model understands ────────────────────────────────────

export type ModelEquipmentKind = 'boilers' | 'heat-rejection' | 'ev-chargers';

export interface EquipmentUnits {
  /** How many units the node stands for (two boilers, two tower cells, six chargers). */
  count: number;
  /** What one unit is called. */
  unitName: string;
  /** Tags of the single units, when the node's name gives them ("B-3", "B-4"). */
  tags: string[];
}

const num = (v: string | number | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** "… B-3/4" → ["B-3", "B-4"]. */
function unitTags(name: string): string[] {
  const m = name.match(/\b([A-Z]{1,4})-(\d+)((?:\/\d+)+)\b/);
  if (!m) return [];
  return [m[2], ...m[3].split('/').filter(Boolean)].map((n) => `${m[1]}-${n}`);
}

/** The model's counterpart of a node, from its system and specifications. Null: the model has none. */
export function modelEquipment(node: SystemNodeConfig): { kind: ModelEquipmentKind; units: EquipmentUnits } | null {
  const tags = unitTags(node.name);
  if (node.systemType === 'HVAC' && num(node.specs.boilers)) {
    return { kind: 'boilers', units: { count: num(node.specs.boilers)!, unitName: 'boiler', tags } };
  }
  if (node.systemType === 'HVAC' && num(node.specs.tons) && /cooling tower|fluid cooler|heat rejection/i.test(node.name)) {
    return { kind: 'heat-rejection', units: { count: num(node.specs.cells) ?? 1, unitName: 'cell', tags } };
  }
  if (num(node.specs.dcFastChargers)) {
    return { kind: 'ev-chargers', units: { count: num(node.specs.dcFastChargers)!, unitName: 'charger', tags: [] } };
  }
  return null;
}

/** What taking `unitsOut` units of a node out of service means for a model run. */
export interface ModelEffect {
  kind: ModelEquipmentKind;
  unitsOut: number;
  unitsTotal: number;
  /** Boilers out, share of heat rejection lost (0…1) or chargers out — whichever `kind` says. */
  boilersOut: number;
  heatRejectionLostShare: number;
  chargersOut: number;
  /** One line for the reader. */
  text: string;
}

// ─── the query ───────────────────────────────────────────────────────────────

export interface PlaceRef {
  floorId: string | null;
  floorName: string | null;
  structureId: string | null;
  structureName: string | null;
}

export interface DependentNode extends PlaceRef {
  id: string;
  name: string;
  systemType: string;
  nodeType: string;
  /** Pipes between the equipment and this node. */
  depth: number;
  /**
   * 'hard': the drawing shows no way to feed this node once the equipment is out.
   * 'other-feed': the drawing shows another feed that does not pass through the equipment.
   */
  dependency: 'hard' | 'other-feed';
  /** The other feeds, by name (with the pipe's label when it has one). */
  otherFeeds: string[];
}

export interface DependencyResult {
  buildingId: string;
  /** Always "per the twin's drawing": what the answer rests on. */
  basis: string;
  node: PlaceRef & { id: string; name: string; systemType: string; nodeType: string; description: string; units: EquipmentUnits | null };
  /** What feeds the equipment itself. */
  fedBy: Array<{ id: string; name: string; label: string | null }>;
  dependents: DependentNode[];
  hardCount: number;
  /** Floors and structures where the equipment's hard dependents sit (the equipment's own floor included). */
  floors: Array<{ id: string; name: string; structureId: string | null }>;
  structures: Array<{ id: string; name: string }>;
  /** Monitored points of the same system on those floors. */
  sensors: Array<{ id: string; name: string; floorId: string; floorName: string }>;
  redundancy: {
    /**
     * 'shared': the model has other units of the same kind carrying the load;
     * 'single-feed': dependents with no other feed drawn;
     * 'other-feeds': every dependent has another feed drawn;
     * 'none-downstream': nothing is drawn downstream.
     */
    kind: 'shared' | 'single-feed' | 'other-feeds' | 'none-downstream';
    /** The same in one short sentence. */
    summary: string;
    note: string;
  };
  /** What the behaviour model does with this outage; null when it has no counterpart for the equipment. */
  model: ModelEffect | null;
  modelNote: string;
  /** What this answer cannot tell. */
  limits: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: string[], max = 4) =>
  names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`;

/**
 * Everything downstream of one piece of equipment, per the twin's drawing, with
 * what the behaviour model makes of the outage.
 *
 * @param unitsOut units of the node taken out (default: all of them).
 * @throws UnknownNodeError when the building has no such node.
 */
export function dependentsOf(building: BuildingConfig, nodeId: string, unitsOut?: number): DependencyResult {
  const graph = buildDependencyGraph(building);
  const node = graph.nodes.get(nodeId);
  if (!node) throw new UnknownNodeError(nodeId);

  const structures = new Map((building.structures ?? []).map((s) => [s.id, s.name]));
  const floorByNumber = new Map(building.floors.map((f) => [f.number, f]));
  const place = (n: SystemNodeConfig): PlaceRef => {
    const floor = floorByNumber.get(n.floor);
    const structureId = floor?.structureId ?? null;
    return {
      floorId: floor?.id ?? null,
      floorName: floor?.name ?? null,
      structureId,
      structureName: structureId ? structures.get(structureId) ?? null : null,
    };
  };

  // Downstream of the node, and what is still fed from some source once the node is removed.
  const downstream = reach(graph, [nodeId]);
  downstream.delete(nodeId);
  const sources = [...graph.nodes.keys()].filter((id) => (graph.fedBy.get(id) ?? []).length === 0);
  const stillFed = reach(graph, sources, nodeId);

  const dependents: DependentNode[] = [...downstream.entries()]
    .map(([id, depth]) => {
      const n = graph.nodes.get(id)!;
      const other = stillFed.has(id);
      const otherFeeds = other
        ? (graph.fedBy.get(id) ?? [])
            .filter((e) => e.from !== nodeId && stillFed.has(e.from))
            .map((e) => `${graph.nodes.get(e.from)!.name}${e.label ? ` (${e.label.toLowerCase()})` : ''}`)
        : [];
      return {
        id, name: n.name, systemType: n.systemType, nodeType: n.nodeType, depth,
        dependency: other ? ('other-feed' as const) : ('hard' as const),
        otherFeeds,
        ...place(n),
      };
    })
    .sort((x, y) => x.depth - y.depth || x.name.localeCompare(y.name));
  const hard = dependents.filter((d) => d.dependency === 'hard');

  // Places: the equipment's own floor and the floors of what has no other feed.
  const floorIds = new Set<string>();
  const own = place(node);
  if (own.floorId) floorIds.add(own.floorId);
  for (const d of hard) if (d.floorId) floorIds.add(d.floorId);
  const floors = building.floors.filter((f) => floorIds.has(f.id));
  const structureIds = [...new Set(floors.map((f) => f.structureId).filter((id): id is string => !!id))];
  const sensors = floors.flatMap((f) =>
    f.sensors.filter((s) => s.type === node.systemType).map((s) => ({ id: s.id, name: s.name, floorId: f.id, floorName: f.name })),
  );

  // The model's view.
  const equipment = modelEquipment(node);
  let model: ModelEffect | null = null;
  let modelNote = 'The behaviour model has no counterpart for this equipment, so no model run goes with it: only the drawing’s dependents are listed.';
  let sharedNote: string | null = null;
  if (equipment) {
    const total = equipment.units.count;
    const out = Math.min(total, Math.max(1, Math.round(unitsOut ?? total)));
    const peers = [...graph.nodes.values()].filter((n) => n.id !== nodeId && modelEquipment(n)?.kind === equipment.kind);
    const peerUnits = peers.reduce((sum, n) => sum + modelEquipment(n)!.units.count, 0);
    const outText = out === total ? (total === 1 ? 'it' : `all ${total} ${equipment.units.unitName}s`) : `${out} of its ${total} ${equipment.units.unitName}s`;
    if (equipment.kind === 'boilers') {
      const all = total + peerUnits;
      model = { kind: 'boilers', unitsOut: out, unitsTotal: total, boilersOut: out, heatRejectionLostShare: 0, chargersOut: 0, text: `The model runs with ${plural(out, 'boiler')} fewer (${all - out} of ${all} in service).` };
      sharedNote = `Shared: the behaviour model has all ${all} boilers heating one condenser loop, so with ${outText} out the other ${all - out} carry the load for every structure — as far as their capacity goes; the run shows whether it does. The drawing itself shows this node feeding only what is listed here.`;
    } else if (equipment.kind === 'heat-rejection') {
      const lost = out / total;
      model = { kind: 'heat-rejection', unitsOut: out, unitsTotal: total, boilersOut: 0, heatRejectionLostShare: lost, chargersOut: 0, text: `The model runs with ${Math.round((1 - lost) * 100)} % of the heat-rejection capacity.` };
      sharedNote = out < total
        ? `Shared: ${plural(total - out, 'cell')} of ${total} stay in service and carry what they can; the run shows whether that is enough.`
        : peers.length > 0
          ? `Shared with ${list(peers.map((p) => p.name))}, which the model does not count as heat rejection for the loop.`
          : 'No redundancy: this is the only heat rejection the loop has. With it out, the loop can only warm up.';
    } else {
      model = { kind: 'ev-chargers', unitsOut: out, unitsTotal: total, boilersOut: 0, heatRejectionLostShare: 0, chargersOut: out, text: `The model runs with ${plural(out, 'charger')} fewer in the garage.` };
      sharedNote = out < total ? `${plural(total - out, 'charger')} of ${total} stay in service.` : 'No redundancy: every DC fast charger hangs on this one feeder.';
    }
    modelNote = model.text;
  }

  let redundancy: DependencyResult['redundancy'];
  if (sharedNote && equipment && (equipment.kind === 'boilers' || (model && model.unitsOut < model.unitsTotal))) {
    redundancy = {
      kind: 'shared',
      summary: equipment.kind === 'boilers' ? 'Shared: the other boilers on the loop carry the load, as far as their capacity goes.' : 'Shared: the units left in service carry what they can.',
      note: sharedNote,
    };
  } else if (hard.length > 0) {
    const withOther = dependents.length - hard.length;
    redundancy = {
      kind: 'single-feed',
      summary: `Hard dependency: ${plural(hard.length, 'item')} downstream ${hard.length === 1 ? 'has' : 'have'} no other feed drawn (${list(hard.map((d) => d.name))}).`,
      note: `Hard dependency: ${plural(hard.length, 'item')} downstream ${hard.length === 1 ? 'has' : 'have'} no other feed drawn (${list(hard.map((d) => d.name))})${withOther > 0 ? `; ${plural(withOther, 'other')} ${withOther === 1 ? 'has' : 'have'} another feed drawn` : ''}.${sharedNote ? ` ${sharedNote}` : ''}`,
    };
  } else if (dependents.length > 0) {
    redundancy = {
      kind: 'other-feeds',
      summary: 'Everything downstream has another feed drawn.',
      note: `Everything downstream (${list(dependents.map((d) => d.name))}) has another feed drawn. The drawing does not say whether that feed is the same service or can carry the whole load.${sharedNote ? ` ${sharedNote}` : ''}`,
    };
  } else {
    redundancy = { kind: 'none-downstream', summary: 'Nothing is drawn downstream: it is an end point.', note: `Nothing is drawn downstream of this equipment: it is an end point.${sharedNote ? ` ${sharedNote}` : ''}` };
  }

  return {
    buildingId: building.id,
    basis: DRAWING_BASIS,
    node: {
      id: node.id, name: node.name, systemType: node.systemType, nodeType: node.nodeType, description: node.description,
      units: equipment?.units ?? null,
      ...own,
    },
    fedBy: (graph.fedBy.get(nodeId) ?? []).map((e) => ({ id: e.from, name: graph.nodes.get(e.from)!.name, label: e.label })),
    dependents,
    hardCount: hard.length,
    floors: floors.map((f) => ({ id: f.id, name: f.name, structureId: f.structureId ?? null })),
    structures: structureIds.map((id) => ({ id, name: structures.get(id) ?? id })),
    sensors,
    redundancy,
    model,
    modelNote,
    limits: [
      'The drawing is a demo-level sketch of the block’s systems, not its single-line or piping diagrams.',
      'A riser or panel is drawn on one floor; the floors it serves beyond the nodes drawn are not known to the graph.',
      'Systems are not connected to each other in the drawing: losing gas or power is not followed through to the boilers, pumps or fans that need it.',
      '"Another feed" means another line is drawn into the node — not that it is the same service or large enough.',
    ],
  };
}

export interface EquipmentOption {
  id: string;
  name: string;
  nodeType: string;
  /** What the behaviour model takes this equipment for; null when it has no counterpart. */
  modelKind: ModelEquipmentKind | null;
  units: EquipmentUnits | null;
}

/** Every node of the building, grouped by system, for a picker. */
export function listEquipment(building: Pick<BuildingConfig, 'systems'>): Array<{ systemType: string; nodes: EquipmentOption[] }> {
  return building.systems.map((s) => ({
    systemType: s.type,
    nodes: s.nodes.map((n) => {
      const equipment = modelEquipment(n);
      return { id: n.id, name: n.name, nodeType: n.nodeType, modelKind: equipment?.kind ?? null, units: equipment?.units ?? null };
    }),
  }));
}

/** The model changes an outage of this equipment stands for (nothing when the model has no counterpart). */
export function equipmentChanges(effect: ModelEffect | null): Pick<WhatIfChanges, 'boilersOut' | 'heatRejectionPct'> & { chargersOut: number } {
  if (!effect) return { chargersOut: 0 };
  return {
    ...(effect.boilersOut > 0 ? { boilersOut: effect.boilersOut } : {}),
    ...(effect.heatRejectionLostShare > 0 ? { heatRejectionPct: Math.round((1 - effect.heatRejectionLostShare) * 100) } : {}),
    chargersOut: effect.chargersOut,
  };
}
