/**
 * Which starter simulations a building's list no longer holds. Pure.
 */
import { STARTER_SIMULATIONS } from '@/lib/simulations/starters';
import type { Simulation } from '@/lib/simulations/types';

/** The starters that are missing from the list (deleted since they were added), in their usual order. */
export function missingStarters(simulations: Array<Pick<Simulation, 'starterKey'>>): Array<{ starterKey: string; name: string }> {
  const present = new Set(simulations.map((s) => s.starterKey).filter((k): k is string => !!k));
  return STARTER_SIMULATIONS.filter((s) => !present.has(s.starterKey)).map((s) => ({ starterKey: s.starterKey, name: s.name }));
}

/** "Cold snap, 2 boilers out", "A, B and C" — the names of what came back. */
export function namesInWords(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Whether a simulation was changed after its last run. */
export function editedSinceLastRun(simulation: Pick<Simulation, 'updatedAt' | 'lastRun'>): boolean {
  return !!simulation.lastRun && simulation.lastRun.configUpdatedAt !== simulation.updatedAt;
}
