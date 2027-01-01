/**
 * A lost utility, per the twin's drawing: everything downstream of where the
 * supply enters the building, and what the behaviour model does — and does
 * not do — about it. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { DRAWING_BASIS, buildDependencyGraph, dependentsOf, type DependentNode } from '@/lib/whatif/dependencies';
import type { Utility, UtilityOutcome } from './types';

/** The system of the drawing each utility is. */
export const UTILITY_SYSTEM: Record<Utility, string> = { electricity: 'ELECTRICAL', gas: 'GAS', water: 'WATER' };

/** What the behaviour model does when the supply is lost, in one sentence. */
export const UTILITY_MODEL_EFFECT: Record<Utility, string> = {
  electricity:
    'The model runs with nothing electric working: no lights or equipment in the spaces, no refrigeration, no chargers, no heat pumps (so no heating or cooling is delivered), no loop pumps, no heat-rejection fans and no boilers.',
  gas: 'The model runs with no boiler able to fire and no gas burnt for hot water or cooking.',
  water: 'The behaviour model has no water in it, so no model run goes with this: only what the drawing shows downstream is listed.',
};

/** What the model and the drawing cannot follow for each loss. */
export const UTILITY_LIMITS: Record<Utility, string[]> = {
  electricity: [
    'The model takes every electric load as off. It does not know what the emergency generator carries or for how long: loads the drawing shows on the generator are marked as having another feed, but the model does not keep them running.',
    'With the pumps off the model keeps the loop at the temperature it had: it has no heat loss from the loop itself.',
    'Gas for hot water and cooking is still counted during the outage: the model does not know which of those need power.',
    'Life-safety systems, elevators and access control are not in the model.',
  ],
  gas: [
    'The gas-fired make-up air units and kitchen equipment are not in the behaviour model: only the loop boilers and the gas for hot water and cooking stop.',
    'The model does not say what the loss of hot water means for the hotel and the homes.',
  ],
  water: [
    'The behaviour model has no domestic water, sprinklers or make-up water for the cooling towers: a loss of water changes none of the modelled figures.',
  ],
};

/**
 * Where a utility enters the building per the drawing: the nodes of its system
 * drawn as a source with nothing feeding them (all unfed nodes of the system
 * when none is drawn as a source). A generator is equipment, not the utility.
 */
export function utilitySources(building: Pick<BuildingConfig, 'systems'>, utility: Utility) {
  const graph = buildDependencyGraph(building);
  const system = building.systems.find((s) => s.type === UTILITY_SYSTEM[utility]);
  if (!system) return [];
  const unfed = system.nodes.filter((n) => (graph.fedBy.get(n.id) ?? []).length === 0);
  const sources = unfed.filter((n) => n.nodeType === 'source');
  return sources.length > 0 ? sources : unfed;
}

export function utilityOutcome(building: BuildingConfig, itemId: string, utility: Utility, from: number, to: number): UtilityOutcome {
  const sources = utilitySources(building, utility);
  const sourceIds = new Set(sources.map((s) => s.id));
  const sourceNames = new Set(sources.map((s) => s.name));
  const dependents = new Map<string, DependentNode>();
  const floors = new Map<string, UtilityOutcome['floors'][number]>();
  const structures = new Map<string, UtilityOutcome['structures'][number]>();
  for (const source of sources) {
    const result = dependentsOf(building, source.id);
    for (const d of result.dependents) {
      if (sourceIds.has(d.id)) continue;
      // A feed from another entry point of the same utility is lost with it.
      const otherFeeds = d.otherFeeds.filter((name) => ![...sourceNames].some((s) => name === s || name.startsWith(`${s} (`)));
      const node: DependentNode = { ...d, otherFeeds, dependency: otherFeeds.length > 0 ? 'other-feed' : 'hard' };
      const known = dependents.get(d.id);
      if (!known || node.depth < known.depth) dependents.set(d.id, node);
    }
    for (const f of result.floors) floors.set(f.id, f);
    for (const s of result.structures) structures.set(s.id, s);
  }
  const list = [...dependents.values()].sort((x, y) => x.depth - y.depth || x.name.localeCompare(y.name));
  return {
    itemId,
    utility,
    from,
    to,
    basis: DRAWING_BASIS,
    sources: sources.map((s) => ({ id: s.id, name: s.name })),
    dependents: list,
    hardCount: list.filter((d) => d.dependency === 'hard').length,
    floors: [...floors.values()],
    structures: [...structures.values()],
    modelEffect: UTILITY_MODEL_EFFECT[utility],
    limits: [
      ...(sources.length === 0 ? [`The twin’s drawing has no ${utility} system, so nothing downstream can be listed.`] : []),
      ...UTILITY_LIMITS[utility],
      'The drawing does not connect the systems with each other: what needs this supply in another system (a boiler its gas, a pump its feeder) is not followed through the drawing.',
    ],
  };
}
