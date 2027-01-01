/**
 * Which alarms are one problem. Pure and deterministic: the same alarms always
 * give the same groups, the same probable cause and the same reason.
 *
 * Three rules join two alarms:
 *  1. same point, or the same piece of equipment (the first node an alarm
 *     points at, when the drawing calls it `equipment` — an air handler, a
 *     rack, a pump; not a panel or riser, which half a structure hangs off);
 *  2. same structure and same system, started within 30 minutes of each other;
 *  3. cause → effect, read from the twin's drawing (`whatif/dependencies`):
 *     - a power loss on a panel, and (a) alarms on power-fed points whose
 *       equipment is that panel or downstream of it, (b) sensors of any system
 *       that stopped reporting on a floor the panel serves;
 *     - a plant fault (chiller degrading, refrigeration loss), and HVAC alarms
 *       whose equipment is downstream of that plant.
 *     The effect must not have started more than 15 minutes before the cause.
 *
 * The drawing is demo-level (see `dependencies.ts`): it does not connect the
 * systems with each other and draws a panel or riser on one floor. So rule 3b
 * goes by location ("a floor the panel serves" = the panel's own floor and the
 * floors of what it feeds with no other feed drawn), and every reason given
 * here says "per the twin's drawing".
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { Alert, FaultType, Severity } from '@/lib/monitoring/types';
import { DRAWING_BASIS, buildDependencyGraph, dependentsOf, type DependencyGraph, type DependentNode } from '@/lib/whatif/dependencies';

export type GroupableAlert = Pick<
  Alert,
  'id' | 'sensorId' | 'sensorName' | 'sensorType' | 'faultType' | 'severity' | 'floorId' | 'structureId' | 'startedAt' | 'title'
> & { relatedNodeIds?: string[]; equipmentId?: string };

export const SAME_SYSTEM_WINDOW_MS = 30 * 60_000;
export const EFFECT_LEAD_MS = 15 * 60_000;
const RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/** Sensor types that stop working when their panel loses power. */
const POWER_FED = new Set(['ELECTRICAL', 'ELEVATOR', 'LIGHTING', 'SECURITY']);
const PLANT_FAULTS = new Set<FaultType>(['chiller-degradation', 'refrigeration-loss']);
/** Fault types that can be the cause of other alarms. */
export const CAUSE_FAULTS = new Set<FaultType>(['power-loss', ...PLANT_FAULTS]);

export interface CauseLink {
  causeId: string;
  effectId: string;
  /** e.g. "Azur Main Distribution feeds Azur Roof Mechanical Panel". */
  reason: string;
}

export interface AlertGroup {
  /** The earliest alarm of the group (ties: smallest id) — the incident id is derived from it. */
  seedId: string;
  /** Earliest first. */
  alertIds: string[];
  primaryId: string;
  primaryReason: string;
  links: CauseLink[];
}

/** The equipment an alarm points at first. */
export const equipmentOf = (a: GroupableAlert): string | undefined => a.equipmentId ?? a.relatedNodeIds?.[0];

const byStart = (a: GroupableAlert, b: GroupableAlert) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id);

/** Per-building lookups, built once per call. */
export interface DrawingIndex {
  graph: DependencyGraph;
  /** node → everything downstream of it (itself included, depth 0). */
  downstream(nodeId: string): Map<string, number>;
  /** node → ids of the floors it serves per the drawing. */
  servedFloors(nodeId: string): Set<string>;
  dependents(nodeId: string): DependentNode[];
}

export function indexDrawing(building: BuildingConfig): DrawingIndex {
  const graph = buildDependencyGraph(building);
  const down = new Map<string, Map<string, number>>();
  const deps = new Map<string, { floors: Set<string>; dependents: DependentNode[] }>();
  const dependencies = (nodeId: string) => {
    let hit = deps.get(nodeId);
    if (!hit) {
      try {
        const result = dependentsOf(building, nodeId);
        hit = { floors: new Set(result.floors.map((f) => f.id)), dependents: result.dependents };
      } catch {
        hit = { floors: new Set(), dependents: [] };
      }
      deps.set(nodeId, hit);
    }
    return hit;
  };
  return {
    graph,
    downstream(nodeId) {
      let seen = down.get(nodeId);
      if (seen) return seen;
      seen = new Map([[nodeId, 0]]);
      let frontier = [nodeId];
      for (let depth = 1; frontier.length > 0; depth++) {
        const next: string[] = [];
        for (const id of frontier) {
          for (const edge of graph.feeds.get(id) ?? []) {
            if (seen.has(edge.to)) continue;
            seen.set(edge.to, depth);
            next.push(edge.to);
          }
        }
        frontier = next;
      }
      down.set(nodeId, seen);
      return seen;
    },
    servedFloors: (nodeId) => dependencies(nodeId).floors,
    dependents: (nodeId) => dependencies(nodeId).dependents,
  };
}

/** Rule 3: why `cause` explains `effect`, or null. */
function causeReason(index: DrawingIndex, cause: GroupableAlert, effect: GroupableAlert): string | null {
  if (cause.id === effect.id || !CAUSE_FAULTS.has(cause.faultType)) return null;
  if (Date.parse(effect.startedAt) < Date.parse(cause.startedAt) - EFFECT_LEAD_MS) return null;
  const causeNodeId = equipmentOf(cause);
  const causeNode = causeNodeId ? index.graph.nodes.get(causeNodeId) : undefined;
  if (!causeNodeId || !causeNode) return null;
  const effectNodeId = equipmentOf(effect);
  const effectNode = effectNodeId ? index.graph.nodes.get(effectNodeId) : undefined;
  const downstream = index.downstream(causeNodeId);

  if (cause.faultType === 'power-loss' && causeNode.systemType === 'ELECTRICAL') {
    if (POWER_FED.has(effect.sensorType) && effectNode && downstream.has(effectNode.id)) {
      return effectNode.id === causeNodeId
        ? `${effect.sensorName} is fed from ${causeNode.name}`
        : `${causeNode.name} feeds ${effectNode.name}`;
    }
    if (effect.faultType === 'sensor-offline' && index.servedFloors(causeNodeId).has(effect.floorId)) {
      return `${effect.sensorName} stopped reporting on a floor ${causeNode.name} serves`;
    }
    return null;
  }
  if (PLANT_FAULTS.has(cause.faultType) && causeNode.systemType === 'HVAC') {
    if (effect.sensorType === 'HVAC' && effectNode && effectNode.id !== causeNodeId && downstream.has(effectNode.id)) {
      return `${causeNode.name} feeds ${effectNode.name}`;
    }
  }
  return null;
}

/** Every cause → effect pair among the alarms. Two alarms that would each explain the other explain nothing. */
export function causeLinks(index: DrawingIndex, alerts: GroupableAlert[]): CauseLink[] {
  const found = new Map<string, CauseLink>();
  for (const cause of alerts) {
    if (!CAUSE_FAULTS.has(cause.faultType)) continue;
    for (const effect of alerts) {
      const reason = causeReason(index, cause, effect);
      if (reason) found.set(`${cause.id}\n${effect.id}`, { causeId: cause.id, effectId: effect.id, reason });
    }
  }
  return [...found.values()].filter((l) => !found.has(`${l.effectId}\n${l.causeId}`));
}

function sameThing(index: DrawingIndex, a: GroupableAlert, b: GroupableAlert): boolean {
  if (a.sensorId === b.sensorId) return true;
  const node = equipmentOf(a);
  return !!node && node === equipmentOf(b) && index.graph.nodes.get(node)?.nodeType === 'equipment';
}

function sameSystemNearby(a: GroupableAlert, b: GroupableAlert): boolean {
  if (a.sensorType !== b.sensorType) return false;
  const samePlace = a.structureId && b.structureId ? a.structureId === b.structureId : a.floorId === b.floorId;
  return samePlace && Math.abs(Date.parse(a.startedAt) - Date.parse(b.startedAt)) <= SAME_SYSTEM_WINDOW_MS;
}

/** The probable cause of a set of alarms that belong together, with the reason in words. */
export function pickPrimary(index: DrawingIndex, alerts: GroupableAlert[], links?: CauseLink[]): { primaryId: string; primaryReason: string; links: CauseLink[] } {
  const sorted = [...alerts].sort(byStart);
  const ids = new Set(sorted.map((a) => a.id));
  const inside = (links ?? causeLinks(index, sorted)).filter((l) => ids.has(l.causeId) && ids.has(l.effectId));
  if (sorted.length === 1) return { primaryId: sorted[0].id, primaryReason: 'The only alarm in this incident.', links: inside };

  const out = new Map<string, CauseLink[]>();
  const explained = new Set<string>();
  for (const l of inside) {
    out.set(l.causeId, [...(out.get(l.causeId) ?? []), l]);
    explained.add(l.effectId);
  }
  const roots = sorted.filter((a) => out.has(a.id) && !explained.has(a.id));
  if (roots.length > 0) {
    roots.sort((a, b) => out.get(b.id)!.length - out.get(a.id)!.length || byStart(a, b));
    const root = roots[0];
    const mine = out.get(root.id)!;
    const node = index.graph.nodes.get(equipmentOf(root) ?? '');
    const shown = mine.slice(0, 2).map((l) => l.reason).join('; ');
    return {
      primaryId: root.id,
      primaryReason: `${node?.name ?? root.sensorName} is upstream of ${mine.length === 1 ? 'another alarm' : `${mine.length} other alarms`} ${DRAWING_BASIS}: ${shown}${mine.length > 2 ? `; and ${mine.length - 2} more` : ''}.`,
      links: inside,
    };
  }
  const ranked = [...sorted].sort((a, b) => RANK[a.severity] - RANK[b.severity] || byStart(a, b));
  const top = ranked[0];
  const worstAlone = ranked.every((a) => a.id === top.id || RANK[a.severity] > RANK[top.severity]);
  return {
    primaryId: top.id,
    primaryReason: worstAlone
      ? `The most severe of ${sorted.length} related alarms; the drawing shows no upstream cause between them.`
      : `The earliest of ${sorted.length} related alarms of the same severity; the drawing shows no upstream cause between them.`,
    links: inside,
  };
}

/** Groups alarms into problems. Order of the input does not matter. */
export function groupAlerts(building: BuildingConfig, alerts: GroupableAlert[], index: DrawingIndex = indexDrawing(building)): AlertGroup[] {
  const sorted = [...alerts].sort(byStart);
  const parent = new Map(sorted.map((a) => [a.id, a.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const join = (a: string, b: string) => {
    const [x, y] = [find(a), find(b)].sort();
    if (x !== y) parent.set(y, x);
  };

  const links = causeLinks(index, sorted);
  for (const l of links) join(l.causeId, l.effectId);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (sameThing(index, sorted[i], sorted[j]) || sameSystemNearby(sorted[i], sorted[j])) join(sorted[i].id, sorted[j].id);
    }
  }

  const groups = new Map<string, GroupableAlert[]>();
  for (const a of sorted) {
    const root = find(a.id);
    groups.set(root, [...(groups.get(root) ?? []), a]);
  }
  return [...groups.values()]
    .map((members) => ({ seedId: members[0].id, alertIds: members.map((a) => a.id), ...pickPrimary(index, members, links) }))
    .sort((a, b) => a.seedId.localeCompare(b.seedId));
}

export interface AffectedThings {
  sensorIds: string[];
  /** Equipment the alarms point at, then what the probable cause feeds with no other feed drawn. */
  equipmentIds: string[];
  structureIds: string[];
  floorIds: string[];
  systemTypes: string[];
}

const MAX_DEPENDENTS = 20;

/** What an incident touches: the members' points, places and equipment, plus the hard dependents of a cause-type primary. */
export function affectedOf(index: DrawingIndex, members: GroupableAlert[], primaryId: string | null): AffectedThings {
  const sorted = [...members].sort(byStart);
  const uniq = (values: Array<string | undefined | null>) => [...new Set(values.filter((v): v is string => !!v))];
  const equipment = uniq(sorted.map(equipmentOf)).filter((id) => index.graph.nodes.has(id));
  const primary = sorted.find((a) => a.id === primaryId);
  const primaryNode = primary ? equipmentOf(primary) : undefined;
  if (primary && primaryNode && CAUSE_FAULTS.has(primary.faultType) && index.graph.nodes.has(primaryNode)) {
    for (const d of index.dependents(primaryNode).filter((x) => x.dependency === 'hard').slice(0, MAX_DEPENDENTS)) {
      if (!equipment.includes(d.id)) equipment.push(d.id);
    }
  }
  // The systems the ALARMS are on — "3 alarms across 2 systems" counts what is alarming, not what is drawn nearby.
  const systems = uniq(sorted.map((a) => a.sensorType as string));
  return {
    sensorIds: uniq(sorted.map((a) => a.sensorId)),
    equipmentIds: equipment,
    structureIds: uniq(sorted.map((a) => a.structureId)),
    floorIds: uniq(sorted.map((a) => a.floorId)),
    systemTypes: systems.sort(),
  };
}

/** A short, stable id from a string (FNV-1a, two rounds). */
export function stableId(prefix: string, text: string): string {
  const round = (seed: number) => {
    let h = seed;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  return `${prefix}-${round(0x811c9dc5)}${round(0x01234567)}`;
}

/** The id of the incident a group opens: one per tenant, building, scope and seed alarm. */
export function incidentIdFor(tenantId: string, buildingId: string, scope: string, seedAlertId: string): string {
  return stableId('inc', `${tenantId}|${buildingId}|${scope}|${seedAlertId}`);
}
