/**
 * The relevant set of one problem. Pure.
 *
 * Three sources, never mixed up in the result:
 *  - readings (`measured`): a point is in alarm;
 *  - the twin's drawing (`drawing`): `systems[].pipes`, each taken as
 *    "fromNode feeds toNode" (see src/lib/whatif/dependencies.ts);
 *  - rules (`inferred`): which equipment a point belongs to. The drawing does
 *    not connect points to equipment, so this is matched by name, floor and
 *    system (src/lib/monitoring/related.ts) and always labelled as such.
 *
 * Two patterns of fault:
 *  - equipment-caused (a room too warm, a freezer warming, chilled water
 *    drifting): the equipment that serves the point is the probable cause and
 *    the point is what is affected;
 *  - at the point (a leak, an overload, a dead panel, a sprinkler flowing, a
 *    stopped elevator, a silent sensor): the fault is where it is measured and
 *    the equipment found is what feeds it — where to isolate or to check next.
 */
import { SensorType } from '@/types';
import type { BuildingConfig, FloorConfig, SensorConfig, StructureConfig, SystemNodeConfig } from '@/lib/buildingSchema';
import type { FaultType } from '@/lib/monitoring/types';
import { relatedNodes, relatedSensors } from '@/lib/monitoring/related';
import { buildDependencyGraph, DRAWING_BASIS, type DependencyGraph } from '@/lib/whatif/dependencies';
import type {
  FaultFocus,
  FocusBasis,
  FocusFault,
  FocusFloor,
  FocusInput,
  FocusLink,
  FocusNode,
  FocusRole,
  FocusSensor,
  FocusStep,
  FocusTie,
} from './types';

/** How many evidence points are kept (the rest would be label soup). */
export const MAX_EVIDENCE = 6;

const EQUIPMENT_CAUSED: ReadonlySet<FaultType> = new Set<FaultType>(['hvac-zone-temp', 'refrigeration-loss', 'chiller-degradation']);

/** Lower = stronger: a stronger role is never replaced by a weaker one. */
const RANK: Record<FocusRole, number> = { cause: 0, subject: 0, affected: 1, downstream: 2, upstream: 3, evidence: 4 };

/** Which drawn system a point hangs off (as related.ts does). */
const SYSTEM_FOR: Partial<Record<SensorType, SensorType>> = {
  [SensorType.HVAC]: SensorType.HVAC,
  [SensorType.ELECTRICAL]: SensorType.ELECTRICAL,
  [SensorType.WATER]: SensorType.WATER,
  [SensorType.GAS]: SensorType.GAS,
  [SensorType.ELEVATOR]: SensorType.ELECTRICAL,
  [SensorType.SECURITY]: SensorType.ELECTRICAL,
  [SensorType.LIGHTING]: SensorType.ELECTRICAL,
};

const SYSTEM_WORD: Record<SensorType, string> = {
  [SensorType.HVAC]: 'HVAC',
  [SensorType.ELECTRICAL]: 'electrical',
  [SensorType.FIRE]: 'fire protection',
  [SensorType.WATER]: 'water',
  [SensorType.ELEVATOR]: 'elevator',
  [SensorType.SECURITY]: 'security',
  [SensorType.LIGHTING]: 'lighting',
  [SensorType.GAS]: 'gas',
};

const GENERIC = new Set([
  'line', 'load', 'flow', 'main', 'panel', 'level', 'room', 'rooms', 'water', 'supply', 'return', 'fire', 'with', 'from',
  'house', 'unit', 'service', 'meter', 'riser', 'tenant', 'floor', 'domestic', 'system', 'zone', 'temp',
]);

function distinctWords(name: string, structure?: StructureConfig): Set<string> {
  const skip = new Set((structure?.name ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean));
  const out = new Set<string>();
  for (const w of name.toLowerCase().split(/[^a-z]+/)) {
    if (w.length >= 4 && !GENERIC.has(w) && !skip.has(w)) out.add(w);
  }
  return out;
}

interface Located {
  sensor: SensorConfig;
  floor: FloorConfig;
  structure?: StructureConfig;
}

interface Mark {
  role: FocusRole;
  basis: FocusBasis;
  reason: string;
  depth: number;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Ancestors (what feeds `start`) or descendants (what it feeds), nearest first, with the pipe count. */
function walk(graph: DependencyGraph, start: string, direction: 'up' | 'down'): Array<{ id: string; depth: number }> {
  const edges = direction === 'up' ? graph.fedBy : graph.feeds;
  const seen = new Map<string, number>([[start, 0]]);
  let frontier = [start];
  for (let depth = 1; frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const edge of edges.get(id) ?? []) {
        const other = direction === 'up' ? edge.from : edge.to;
        if (seen.has(other)) continue;
        seen.set(other, depth);
        next.push(other);
      }
    }
    frontier = next.sort();
  }
  seen.delete(start);
  return [...seen.entries()].map(([id, depth]) => ({ id, depth })).sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));
}

function defaultTitle(input: FocusInput, name: string | null): string {
  const s = input.subject;
  if (s.kind === 'node') {
    if (!name) return 'Equipment not found';
    return s.trace === 'feeds' ? `What ${name} feeds` : s.trace === 'fedby' ? `What feeds ${name}` : `${name}: what it feeds and what feeds it`;
  }
  if (s.kind === 'warning') return name ?? 'Early warning';
  if (s.kind === 'incident') return 'Incident';
  if (s.kind === 'point') return name ? `${name} and what it hangs off` : 'Point not found';
  return name ? `Fault at ${name}` : 'Alert';
}

/**
 * Everything relevant to `input.subject` in `building`, classified by role,
 * with how each classification is known. Deterministic: the same building and
 * input give the same result, element for element.
 */
export function computeFaultFocus(building: BuildingConfig, input: FocusInput): FaultFocus {
  const graph = buildDependencyGraph(building);
  const structures = new Map((building.structures ?? []).map((s) => [s.id, s]));
  const floorByNumber = new Map(building.floors.map((f) => [f.number, f]));
  const located = new Map<string, Located>();
  for (const floor of building.floors) {
    const structure = floor.structureId ? structures.get(floor.structureId) : undefined;
    for (const sensor of floor.sensors) located.set(sensor.id, { sensor, floor, structure });
  }
  const pipeSystem = new Map<string, SensorType>();
  for (const system of building.systems) for (const n of system.nodes) pipeSystem.set(n.id, system.type);

  const sensorMarks = new Map<string, Mark>();
  const nodeMarks = new Map<string, Mark>();
  const ties: FocusTie[] = [];
  const limits = new Set<string>();
  const unknown: string[] = [];
  const faultOf = new Map<string, FocusFault>();
  const status = input.sensorStatus;

  const mark = (map: Map<string, Mark>, id: string, next: Mark) => {
    const prev = map.get(id);
    if (!prev || RANK[next.role] < RANK[prev.role] || (RANK[next.role] === RANK[prev.role] && next.depth < prev.depth)) map.set(id, next);
  };
  const markNode = (id: string, next: Mark) => {
    if (graph.nodes.has(id)) mark(nodeMarks, id, next);
  };
  const tie = (t: Omit<FocusTie, 'basis'>) => {
    if (!ties.some((x) => x.sensorId === t.sensorId && x.nodeId === t.nodeId)) ties.push({ ...t, basis: 'inferred' });
  };
  const nodeName = (id: string) => graph.nodes.get(id)?.name ?? id;

  const addUpstream = (of: string) => {
    for (const { id, depth } of walk(graph, of, 'up')) {
      markNode(id, { role: 'upstream', basis: 'drawing', reason: `Feeds ${nodeName(of)} — ${plural(depth, 'link')} up, ${DRAWING_BASIS}`, depth });
    }
  };
  const addDownstream = (of: string) => {
    for (const { id, depth } of walk(graph, of, 'down')) {
      markNode(id, { role: 'downstream', basis: 'drawing', reason: `Fed from ${nodeName(of)} — ${plural(depth, 'link')} down, ${DRAWING_BASIS}`, depth });
    }
  };

  /** The end load a gas / water / electrical point sits on: a terminal on its floor whose name it shares. */
  const ownLoad = (loc: Located): SystemNodeConfig | null => {
    const systemType = SYSTEM_FOR[loc.sensor.type];
    if (!systemType || loc.sensor.type === SensorType.HVAC) return null;
    const own = distinctWords(loc.sensor.name, loc.structure);
    const hits = [...graph.nodes.values()]
      .filter((n) => n.systemType === systemType && n.nodeType === 'terminal' && n.floor === loc.floor.number)
      .map((n) => ({ n, common: [...distinctWords(n.name, loc.structure)].filter((w) => own.has(w)).length }))
      .filter((x) => x.common > 0)
      .sort((a, b) => b.common - a.common || a.n.id.localeCompare(b.n.id));
    return hits[0]?.n ?? null;
  };

  // The feed path of each faulty point (its own equipment, then everything upstream), for the common-cause step.
  const feedPaths: Array<{ sensorId: string; system: SensorType; path: Map<string, number> }> = [];
  const rememberPath = (sensorId: string, start: string) => {
    const path = new Map<string, number>([[start, 0]]);
    for (const { id, depth } of walk(graph, start, 'up')) path.set(id, depth);
    const system = pipeSystem.get(start);
    if (system) feedPaths.push({ sensorId, system, path });
  };

  // ── Faulty points ──────────────────────────────────────────────────────────
  const faults = input.faults ?? [];
  const warning = input.subject.kind === 'warning';
  const tracing = input.subject.kind === 'point';
  for (const fault of faults) {
    const loc = located.get(fault.sensorId);
    if (!loc) {
      unknown.push(fault.sensorId);
      continue;
    }
    if (!faultOf.has(fault.sensorId)) faultOf.set(fault.sensorId, fault);
    const { sensor } = loc;
    const related = relatedNodes(building, loc).filter((id) => graph.nodes.has(id));
    const equipmentCaused = fault.faultType ? EQUIPMENT_CAUSED.has(fault.faultType) : sensor.type === SensorType.HVAC;
    const what = tracing ? 'The point being looked at' : warning ? 'An early warning is on this point' : 'The fault is measured at this point';

    if (equipmentCaused && related.length > 0) {
      const cause = related[0];
      mark(sensorMarks, sensor.id, { role: 'affected', basis: 'measured', reason: tracing ? 'The point being looked at' : warning ? 'Off its expected value (early warning)' : 'In alarm — this is where the fault shows', depth: 0 });
      markNode(cause, {
        role: 'cause',
        basis: 'inferred',
        reason: `${tracing ? 'Serves' : 'Probable cause: serves'} ${sensor.name} — matched by name, floor and system, not drawn`,
        depth: 0,
      });
      tie({ sensorId: sensor.id, nodeId: cause, relation: 'served-by', reason: `${nodeName(cause)} serves ${sensor.name} (matched by name, floor and system)` });
      addDownstream(cause);
      addUpstream(cause);
      rememberPath(sensor.id, cause);
      for (const extra of related.slice(1)) {
        markNode(extra, { role: 'upstream', basis: 'inferred', reason: `Also serves ${sensor.name} — matched by name and floor, not drawn`, depth: 1 });
      }
      limits.add(`The drawing does not connect points to equipment: “${nodeName(cause)}” is named as the probable cause of “${sensor.name}” by name, floor and system — an inference to confirm on site.`);
      continue;
    }

    // The fault is where it is measured.
    mark(sensorMarks, sensor.id, { role: 'cause', basis: 'measured', reason: what, depth: 0 });
    if (equipmentCaused) {
      limits.add(`No equipment is drawn for “${sensor.name}”, so only the point itself is shown.`);
      continue;
    }

    const load = ownLoad(loc);
    if (load) {
      markNode(load.id, { role: 'cause', basis: 'inferred', reason: `The load ${sensor.name} sits on — matched by name and floor, not drawn`, depth: 0 });
      tie({ sensorId: sensor.id, nodeId: load.id, relation: 'measures', reason: `${sensor.name} sits on ${load.name} (matched by name and floor)` });
      addDownstream(load.id);
      addUpstream(load.id);
      rememberPath(sensor.id, load.id);
      limits.add(`The drawing does not connect points to equipment: “${sensor.name}” is placed on “${load.name}” by name and floor.`);
      continue;
    }

    if (related.length === 0) {
      limits.add(`No equipment is drawn for “${sensor.name}”: what feeds it and what depends on it cannot be shown.`);
      continue;
    }

    const first = related[0];
    const controls = sensor.type === SensorType.FIRE && /\bCO\b|NO₂|NO2|gas detect/i.test(sensor.name);
    if (controls) {
      // Gas detection drives the ventilation of its space: the fans depend on it.
      markNode(first, { role: 'downstream', basis: 'inferred', reason: `Ventilation that ${sensor.name} controls — by rule, not drawn`, depth: 1 });
      tie({ sensorId: sensor.id, nodeId: first, relation: 'controls', reason: `${sensor.name} controls ${nodeName(first)} (by rule: gas detection runs the exhaust of its structure)` });
      for (const { id, depth } of walk(graph, first, 'down')) {
        markNode(id, { role: 'downstream', basis: 'drawing', reason: `Fed from ${nodeName(first)} — ${plural(depth, 'link')} down, ${DRAWING_BASIS}`, depth: depth + 1 });
      }
      limits.add(`That “${sensor.name}” controls “${nodeName(first)}” is a rule about gas detection, not a connection in the drawing.`);
      continue;
    }

    const crossSystem = pipeSystem.get(first) !== sensor.type;
    markNode(first, {
      role: 'upstream',
      basis: 'inferred',
      reason: `Nearest drawn ${SYSTEM_WORD[pipeSystem.get(first) ?? sensor.type]} equipment that feeds ${sensor.name} — matched by floor and system, not drawn`,
      depth: 1,
    });
    tie({ sensorId: sensor.id, nodeId: first, relation: 'fed-by', reason: `${nodeName(first)} feeds ${sensor.name} (matched by floor and system${crossSystem ? ', across systems by rule' : ''})` });
    for (const { id, depth } of walk(graph, first, 'up')) {
      markNode(id, { role: 'upstream', basis: 'drawing', reason: `Feeds ${nodeName(first)} — ${plural(depth, 'link')} up, ${DRAWING_BASIS}`, depth: depth + 1 });
    }
    rememberPath(sensor.id, first);
    limits.add(`The drawing does not connect points to equipment: “${nodeName(first)}” is shown as the feed of “${sensor.name}” because it is the nearest ${SYSTEM_WORD[pipeSystem.get(first) ?? sensor.type]} equipment — an inference.`);
    limits.add(`What “${sensor.name}” itself feeds is not drawn.`);
  }

  // ── Several faulty points on one system: the nearest common feed ───────────
  const bySystem = new Map<SensorType, typeof feedPaths>();
  for (const p of feedPaths) bySystem.set(p.system, [...(bySystem.get(p.system) ?? []), p]);
  for (const [system, paths] of [...bySystem.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const points = new Set(paths.map((p) => p.sensorId));
    if (points.size < 2) continue;
    let best: { id: string; far: number } | null = null;
    for (const id of [...paths[0].path.keys()].sort()) {
      if (!paths.every((p) => p.path.has(id))) continue;
      const far = Math.max(...paths.map((p) => p.path.get(id) as number));
      if (!best || far < best.far) best = { id, far };
    }
    if (!best) {
      limits.add(`The ${points.size} ${SYSTEM_WORD[system]} points have no common feed in the drawing.`);
      continue;
    }
    nodeMarks.set(best.id, {
      role: 'cause',
      basis: 'inferred',
      reason: `Nearest common feed of the ${points.size} faulty ${SYSTEM_WORD[system]} points — a possible common cause to check first, ${DRAWING_BASIS}`,
      depth: 0,
    });
  }

  // ── Equipment the subject names ────────────────────────────────────────────
  const subject = input.subject;
  /** Nodes that are in the set only because the incident names them (not a feeder to hang others on). */
  const namedOnly = new Set<string>();
  for (const id of [...(input.nodeIds ?? [])].sort()) {
    if (!graph.nodes.has(id)) {
      unknown.push(id);
      continue;
    }
    if (subject.kind === 'node') {
      nodeMarks.set(id, { role: 'subject', basis: 'drawing', reason: 'The equipment being traced', depth: 0 });
      if (subject.trace !== 'fedby') addDownstream(id);
      if (subject.trace !== 'feeds') addUpstream(id);
    } else if (!nodeMarks.has(id)) {
      // Equipment the incident names. When the drawing shows it fed from something already in the set, say
      // that (it depends on it); otherwise it is simply what the incident says: affected.
      const feeder = walk(graph, id, 'up').find((up) => nodeMarks.has(up.id) && !namedOnly.has(up.id));
      if (feeder) {
        markNode(id, {
          role: 'downstream',
          basis: 'drawing',
          reason: `Named on the incident — fed from ${nodeName(feeder.id)}, ${plural(feeder.depth, 'link')} down, ${DRAWING_BASIS}`,
          depth: feeder.depth,
        });
      } else {
        markNode(id, { role: 'affected', basis: 'incident', reason: 'Named on the incident as affected equipment', depth: 0 });
      }
      namedOnly.add(id);
    }
  }

  // ── Evidence: other points worth reading ───────────────────────────────────
  const floorOfNode = (n: SystemNodeConfig) => floorByNumber.get(n.floor) ?? null;
  const coreFloorIds = new Set<string>();
  for (const [id, m] of sensorMarks) if (m.role === 'cause' || m.role === 'affected') coreFloorIds.add(located.get(id)!.floor.id);
  for (const [id, m] of nodeMarks) {
    if (m.role !== 'cause' && m.role !== 'subject' && m.role !== 'affected') continue;
    const floor = floorOfNode(graph.nodes.get(id)!);
    if (floor) coreFloorIds.add(floor.id);
  }
  const relevantTypes = new Set<SensorType>();
  for (const id of sensorMarks.keys()) relevantTypes.add(located.get(id)!.sensor.type);
  for (const [id, m] of nodeMarks) if (m.role === 'cause' || m.role === 'subject') relevantTypes.add(graph.nodes.get(id)!.systemType);

  // In alarm on the same floors and systems: affected, and measured.
  if (status) {
    for (const id of Object.keys(status).sort()) {
      const loc = located.get(id);
      if (!loc || sensorMarks.has(id)) continue;
      if (coreFloorIds.has(loc.floor.id) && relevantTypes.has(loc.sensor.type)) {
        mark(sensorMarks, id, { role: 'affected', basis: 'measured', reason: 'Also in alarm on the same floor and system', depth: 1 });
      }
    }
  }
  const evidence: Array<{ id: string; reason: string }> = [];
  const offer = (id: string, reason: string) => {
    if (!located.has(id) || sensorMarks.has(id) || evidence.some((e) => e.id === id)) return;
    evidence.push({ id, reason });
  };
  for (const fault of faults) {
    const loc = located.get(fault.sensorId);
    if (!loc) continue;
    for (const id of relatedSensors(building, loc)) offer(id, `Related to ${loc.sensor.name}: same floor or the same kind of point nearby`);
  }
  for (const id of [...(input.offExpectedSensorIds ?? [])].sort()) {
    const loc = located.get(id);
    if (loc && coreFloorIds.has(loc.floor.id) && relevantTypes.has(loc.sensor.type)) offer(id, 'Off its expected value (early warning) on the same floor and system');
  }
  if (subject.kind === 'node') {
    // Tracing equipment: the monitored points of its system on its own floor.
    for (const id of input.nodeIds ?? []) {
      const node = graph.nodes.get(id);
      const floor = node ? floorOfNode(node) : null;
      if (!node || !floor) continue;
      for (const s of floor.sensors) if (s.type === node.systemType) offer(s.id, `A ${SYSTEM_WORD[node.systemType]} point on the floor of ${node.name}`);
    }
  }
  for (const e of evidence.slice(0, MAX_EVIDENCE)) {
    const inAlarm = !!status?.[e.id];
    mark(sensorMarks, e.id, inAlarm
      ? { role: 'affected', basis: 'measured', reason: 'Also in alarm — related point', depth: 1 }
      : { role: 'evidence', basis: 'inferred', reason: e.reason, depth: 2 });
  }

  // ── Assemble ───────────────────────────────────────────────────────────────
  const order = (a: { role: FocusRole; depth: number; name: string; id: string }, b: typeof a) =>
    RANK[a.role] - RANK[b.role] || a.depth - b.depth || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

  const sensorDepth = new Map<string, number>();
  const sensors: FocusSensor[] = [...sensorMarks.entries()]
    .map(([id, m]) => {
      const { sensor, floor, structure } = located.get(id)!;
      const fault = faultOf.get(id);
      sensorDepth.set(id, m.depth);
      return {
        id,
        name: sensor.name,
        type: sensor.type,
        unit: sensor.unit,
        floorId: floor.id,
        floorName: floor.name,
        structureId: floor.structureId ?? null,
        structureName: structure?.name ?? null,
        position: { ...sensor.position },
        role: m.role,
        basis: m.basis,
        reason: m.reason,
        status: status ? status[id] ?? 'normal' : ('unknown' as const),
        severity: fault?.severity ?? null,
        alertId: fault?.alertId ?? null,
      };
    })
    .sort((a, b) => order({ ...a, depth: sensorDepth.get(a.id) ?? 0 }, { ...b, depth: sensorDepth.get(b.id) ?? 0 }));

  const nodes: FocusNode[] = [...nodeMarks.entries()]
    .map(([id, m]) => {
      const n = graph.nodes.get(id)!;
      const floor = floorOfNode(n);
      const structure = floor?.structureId ? structures.get(floor.structureId) : undefined;
      return {
        id,
        name: n.name,
        systemType: n.systemType,
        nodeType: n.nodeType,
        floorId: floor?.id ?? null,
        floorName: floor?.name ?? null,
        structureId: floor?.structureId ?? null,
        structureName: structure?.name ?? null,
        position: { ...n.position },
        role: m.role,
        basis: m.basis,
        reason: m.reason,
        depth: m.depth,
      };
    })
    .sort(order);

  // Drawn pipes between relevant nodes, in the direction of flow.
  const roleOfNode = new Map(nodes.map((n) => [n.id, n.role]));
  const links: FocusLink[] = [];
  for (const system of building.systems) {
    for (const pipe of system.pipes) {
      const from = roleOfNode.get(pipe.fromNode);
      const to = roleOfNode.get(pipe.toNode);
      if (!from || !to || pipe.fromNode === pipe.toNode) continue;
      // Into something that depends on the set: a "feeds" link. Out of something that feeds it: a "fed by" link.
      let role: FocusLink['role'] | null = null;
      if (to === 'downstream') role = 'downstream';
      else if (from === 'upstream') role = 'upstream';
      if (!role) continue;
      links.push({
        id: pipe.id,
        from: pipe.fromNode,
        to: pipe.toNode,
        systemType: pipe.systemType,
        role,
        label: pipe.label ?? null,
        waypoints: pipe.waypoints.map(([x, y, z]) => [x, y, z] as [number, number, number]),
      });
    }
  }
  links.sort((a, b) => a.id.localeCompare(b.id));
  ties.sort((a, b) => a.sensorId.localeCompare(b.sensorId) || a.nodeId.localeCompare(b.nodeId));

  // Floors and structures that hold something relevant (evidence alone does not make a floor relevant).
  const floorIds = new Set<string>(coreFloorIds);
  for (const s of sensors) if (s.role !== 'evidence') floorIds.add(s.floorId);
  for (const n of nodes) if (n.floorId) floorIds.add(n.floorId);
  const floors: FocusFloor[] = building.floors
    .filter((f) => floorIds.has(f.id))
    .map((f) => ({ id: f.id, name: f.name, structureId: f.structureId ?? null, core: coreFloorIds.has(f.id) }));
  const structureIds = [...new Set(floors.map((f) => f.structureId).filter((id): id is string => !!id))];
  const core = floors.filter((f) => f.core);
  const confined = core.length > 0 && core.length <= 3 && new Set(core.map((f) => f.structureId)).size === 1;

  const systems = [...new Set<SensorType>([...nodes.map((n) => n.systemType), ...sensors.filter((s) => s.role !== 'evidence').map((s) => s.type)])].sort();

  const counts: Record<FocusRole, number> = { cause: 0, subject: 0, affected: 0, upstream: 0, downstream: 0, evidence: 0 };
  for (const s of sensors) counts[s.role]++;
  for (const n of nodes) counts[n.role]++;

  // Camera order. Within the cause, equipment before the point that shows it; elsewhere points first.
  const steps: FocusStep[] = [];
  const push = (role: FocusRole, first: 'node' | 'sensor') => {
    const ns = nodes.filter((n) => n.role === role).map((n) => ({ kind: 'node' as const, id: n.id, role }));
    const ss = sensors.filter((s) => s.role === role).map((s) => ({ kind: 'sensor' as const, id: s.id, role }));
    steps.push(...(first === 'node' ? [...ns, ...ss] : [...ss, ...ns]));
  };
  push('cause', 'node');
  push('subject', 'node');
  push('affected', 'sensor');
  push('downstream', 'node');
  push('upstream', 'node');
  push('evidence', 'sensor');

  const found = sensors.length + nodes.length > 0;
  if (links.length > 0 || nodes.some((n) => n.basis === 'drawing')) {
    limits.add(`“Feeds” and “fed by” are ${DRAWING_BASIS}: a demo-level sketch of the block’s systems, not its single-line or piping diagrams.`);
    limits.add('Upstream and downstream items are shown for their place in the drawing — not because a reading says they are affected.');
  }
  if (found) {
    limits.add('The drawing does not connect the systems with each other (no power feed to a pump or fan, no gas line to a boiler), so effects across systems are not followed.');
  }

  const firstFault = faults.map((f) => f.sensorId).find((id) => sensorMarks.has(id)) ?? null;
  const primarySensorId = firstFault ?? sensors[0]?.id ?? null;
  const primaryNode = nodes.find((n) => n.role === 'cause' || n.role === 'subject') ?? nodes.find((n) => n.role === 'upstream' && n.depth === 1) ?? nodes.find((n) => n.depth === 1) ?? null;
  const titleName =
    subject.kind === 'node' ? (graph.nodes.get(subject.id)?.name ?? null) : (firstFault ? located.get(firstFault)!.sensor.name : null);

  return {
    subject,
    found,
    title: input.title?.trim() || defaultTitle(input, titleName),
    basis: DRAWING_BASIS,
    sensors,
    nodes,
    links,
    ties,
    floors,
    structures: structureIds.map((id) => ({ id, name: structures.get(id)?.name ?? id })),
    systems,
    confined,
    counts,
    relevantCount: sensors.length + nodes.length,
    steps,
    primarySensorId,
    primaryNodeId: primaryNode?.id ?? null,
    limits: [...limits],
    unknown: [...new Set(unknown)].sort(),
  };
}

/** The equipment a point is tied to by rule (what serves or feeds it), or null. Inferred — never a drawn connection. */
export function equipmentOfSensor(building: BuildingConfig, sensorId: string): string | null {
  for (const floor of building.floors) {
    const sensor = floor.sensors.find((s) => s.id === sensorId);
    if (!sensor) continue;
    const structure = (building.structures ?? []).find((s) => s.id === floor.structureId);
    return relatedNodes(building, { sensor, floor, structure })[0] ?? null;
  }
  return null;
}
