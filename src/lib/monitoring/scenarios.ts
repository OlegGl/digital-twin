/**
 * Synthetic fault scenarios (docs/MONITORING_SCENARIOS.md §4) and the helpers
 * that read / write the simulation state. Pure and dependency-free so it can be
 * imported from server routes, client components and tests alike.
 */
import {
  SCENARIO_IDS,
  type ScenarioDefinition,
  type ScenarioId,
  type ScenarioRun,
  type SimulationState,
} from './types';

const B = '2200-westlake';
const N = 'newmark-tower';

/** The ten scenarios of the spec, on 2200 Westlake. */
export const SCENARIOS: ScenarioDefinition[] = [
  {
    id: 'hvac-zone-overheat', behaviour: 'hvac-zone-overheat', name: 'Ballroom overheating', buildingId: B,
    description: 'AHU-2 loses supply air; the Rainier Ballroom climbs 3 °F every 10 minutes.',
    sensorId: 'w22-htl-f102-hvac-1', faultType: 'hvac-zone-temp', expectedSeverity: 'critical', backdateMinutes: 90,
  },
  {
    id: 'refrigeration-loss', behaviour: 'refrigeration-loss', name: 'Freezer warming', buildingId: B,
    description: 'Low-temp compressor rack trips; the Whole Foods walk-in freezer warms 15 °F per hour.',
    sensorId: 'w22-wfm-f1-hvac-9', faultType: 'refrigeration-loss', expectedSeverity: 'critical', backdateMinutes: 80,
  },
  {
    id: 'chiller-degradation', behaviour: 'chiller-degradation', name: 'Chiller degrading', buildingId: B,
    description: 'Fouled condenser tubes; chilled water supply drifts up 0.35 °F per hour.',
    sensorId: 'w22-htl-f119-hvac-1', faultType: 'chiller-degradation', expectedSeverity: 'warning', backdateMinutes: 480,
  },
  {
    id: 'water-leak', behaviour: 'water-leak', name: 'Water leak', buildingId: B,
    description: 'A failed supply line on Azur level 9 runs a continuous extra 6 GPM.',
    sensorId: 'w22-res-f309-water-1', faultType: 'water-leak', expectedSeverity: 'warning', backdateMinutes: 90,
  },
  {
    id: 'electrical-overload', behaviour: 'electrical-overload', name: 'Panel overload', buildingId: B,
    description: 'The Arte retail panel is held at 91 % of its rating.',
    sensorId: 'w22-rtl-f201-elec-1', faultType: 'electrical-overload', expectedSeverity: 'warning', backdateMinutes: 45,
  },
  {
    id: 'power-loss', behaviour: 'power-loss', name: 'Power loss', buildingId: B,
    description: 'The Azur house panel drops to 0 kW.',
    sensorId: 'w22-rtl-f301-elec-2', faultType: 'power-loss', expectedSeverity: 'critical', backdateMinutes: 20,
  },
  {
    id: 'sensor-offline', behaviour: 'sensor-offline', name: 'Sensor offline', buildingId: B,
    description: 'The garage P2 CO / NO₂ detection loop stops reporting.',
    sensorId: 'w22-gar-p2-fire-3', faultType: 'sensor-offline', expectedSeverity: 'warning', backdateMinutes: 30,
  },
  {
    id: 'fire-alarm', behaviour: 'fire-alarm', name: 'Sprinkler water flow', buildingId: B,
    description: 'The sprinkler flow switch on Arte level 7 goes into alarm.',
    sensorId: 'w22-res-f207-fire-2', faultType: 'fire-alarm', expectedSeverity: 'critical', backdateMinutes: 10,
  },
  {
    id: 'elevator-entrapment', behaviour: 'elevator-entrapment', name: 'Elevator stopped with load', buildingId: B,
    description: 'Hotel elevator H2 is frozen at 42 % load — possible entrapment.',
    sensorId: 'w22-htl-f101-elev-2', faultType: 'elevator-fault', expectedSeverity: 'critical', backdateMinutes: 40,
  },
  {
    id: 'gas-leak', behaviour: 'gas-leak', name: 'Gas leak', buildingId: B,
    description: 'The La Loba kitchen gas line flows a continuous extra 8 therms.',
    sensorId: 'w22-htl-f101-gas-1', faultType: 'gas-leak', expectedSeverity: 'critical', backdateMinutes: 20,
  },
];

/**
 * Newmark Tower: the same fault behaviours on its own points, so alerts,
 * incidents and work orders can be exercised at a second location. It has no
 * chiller, so there is no chiller scenario.
 */
export const NEWMARK_SCENARIOS: ScenarioDefinition[] = [
  {
    id: 'nmk-store-overheat', behaviour: 'hvac-zone-overheat', name: 'Sales floor overheating', buildingId: N,
    description: 'A rooftop unit loses supply air; the Target apparel floor climbs 3 °F every 10 minutes.',
    sensorId: 'nmk-rtl-f2-hvac-1', faultType: 'hvac-zone-temp', expectedSeverity: 'critical', backdateMinutes: 90,
  },
  {
    id: 'nmk-freezer-warming', behaviour: 'refrigeration-loss', name: 'Freezer warming', buildingId: N,
    description: 'The refrigeration rack trips; the Target walk-in freezer warms 15 °F per hour.',
    sensorId: 'nmk-rtl-f1-hvac-8', faultType: 'refrigeration-loss', expectedSeverity: 'critical', backdateMinutes: 80,
  },
  {
    id: 'nmk-water-leak', behaviour: 'water-leak', name: 'Water leak', buildingId: N,
    description: 'A failed supply line on Newmark level 18 runs a continuous extra 6 GPM.',
    sensorId: 'nmk-res-f118-water-1', faultType: 'water-leak', expectedSeverity: 'warning', backdateMinutes: 90,
  },
  {
    id: 'nmk-panel-overload', behaviour: 'electrical-overload', name: 'Panel overload', buildingId: N,
    description: 'The Target level 2 distribution panel is held at 91 % of its rating.',
    sensorId: 'nmk-rtl-f2-elec-1', faultType: 'electrical-overload', expectedSeverity: 'warning', backdateMinutes: 45,
  },
  {
    id: 'nmk-power-loss', behaviour: 'power-loss', name: 'Power loss', buildingId: N,
    description: 'The tower house panel drops to 0 kW.',
    sensorId: 'nmk-res-f104-elec-1', faultType: 'power-loss', expectedSeverity: 'critical', backdateMinutes: 20,
  },
  {
    id: 'nmk-sensor-offline', behaviour: 'sensor-offline', name: 'Sensor offline', buildingId: N,
    description: 'The garage P2 CO / NO₂ detection loop stops reporting.',
    sensorId: 'nmk-gar-p2-fire-2', faultType: 'sensor-offline', expectedSeverity: 'warning', backdateMinutes: 30,
  },
  {
    id: 'nmk-sprinkler-flow', behaviour: 'fire-alarm', name: 'Sprinkler water flow', buildingId: N,
    description: 'The sprinkler flow switch on Newmark level 9 goes into alarm.',
    sensorId: 'nmk-res-f109-fire-2', faultType: 'fire-alarm', expectedSeverity: 'critical', backdateMinutes: 10,
  },
  {
    id: 'nmk-elevator-stopped', behaviour: 'elevator-entrapment', name: 'Elevator stopped with load', buildingId: N,
    description: 'Tower elevator 2 is frozen at 42 % load — possible entrapment.',
    sensorId: 'nmk-res-f104-elev-2', faultType: 'elevator-fault', expectedSeverity: 'critical', backdateMinutes: 40,
  },
  {
    id: 'nmk-gas-leak', behaviour: 'gas-leak', name: 'Gas leak', buildingId: N,
    description: 'The gas line to the Target rooftop units flows a continuous extra 8 therms.',
    sensorId: 'nmk-rtl-f4-gas-1', faultType: 'gas-leak', expectedSeverity: 'critical', backdateMinutes: 20,
  },
];

/** Every scenario of every building. The simulator, the telemetry and the alert scopes go by this list. */
export const ALL_SCENARIOS: ScenarioDefinition[] = [...SCENARIOS, ...NEWMARK_SCENARIOS];

/** The scenarios defined on one building's points. */
export function scenariosFor(buildingId: string | null | undefined): ScenarioDefinition[] {
  return ALL_SCENARIOS.filter((s) => s.buildingId === buildingId);
}

/** Buildings that have fault scenarios, in the order they were defined. */
export const SCENARIO_BUILDING_IDS: string[] = [...new Set(ALL_SCENARIOS.map((s) => s.buildingId))];

export function getScenario(id: ScenarioId): ScenarioDefinition {
  const s = ALL_SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown scenario: ${id}`);
  return s;
}

const isScenarioId = (v: string): v is ScenarioId => (SCENARIO_IDS as readonly string[]).includes(v);

/** Parse the `dt_sim` cookie value. Anything malformed is ignored. */
export function parseSimulation(raw: string | undefined | null): SimulationState {
  if (!raw) return {};
  try {
    const data: unknown = JSON.parse(decodeURIComponent(raw));
    if (!data || typeof data !== 'object') return {};
    const state: SimulationState = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (!isScenarioId(key) || !value || typeof value !== 'object') continue;
      const run = value as Partial<ScenarioRun>;
      if (typeof run.startedAt !== 'number' || !Number.isFinite(run.startedAt)) continue;
      state[key] = {
        startedAt: run.startedAt,
        ...(typeof run.endedAt === 'number' && Number.isFinite(run.endedAt) ? { endedAt: run.endedAt } : {}),
        ...(typeof run.runId === 'string' && /^[a-z0-9-]{1,32}$/.test(run.runId) ? { runId: run.runId } : {}),
      };
    }
    return state;
  } catch {
    return {};
  }
}

/** Parse the `dt_sim_hist` cookie: run ids of earlier runs (see SIM_HISTORY_COOKIE). */
export function parseSimulationHistory(raw: string | undefined | null): string[] {
  if (!raw) return [];
  let text = raw;
  try {
    text = decodeURIComponent(raw);
  } catch {
    return [];
  }
  return text
    .split(',')
    .filter((id) => /^[a-z0-9-]{1,32}$/.test(id))
    .slice(-40);
}

/** Append run ids to the history (deduplicated, newest last, capped at 40). */
export function addToSimulationHistory(history: string[], runIds: (string | undefined)[]): string[] {
  const next = [...history];
  for (const id of runIds) {
    if (id && /^[a-z0-9-]{1,32}$/.test(id) && !next.includes(id)) next.push(id);
  }
  return next.slice(-40);
}

export function serializeSimulation(state: SimulationState): string {
  return encodeURIComponent(JSON.stringify(state));
}

/** Start a scenario: the fault onset is backdated so it is detectable at once. */
export function startScenario(state: SimulationState, id: ScenarioId, now: number): SimulationState {
  const runId = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return { ...state, [id]: { startedAt: now - getScenario(id).backdateMinutes * 60_000, runId } };
}

/** Stop a scenario: the fault is repaired and telemetry is normal from `now` on. */
export function stopScenario(state: SimulationState, id: ScenarioId, now: number): SimulationState {
  const run = state[id];
  if (!run || run.endedAt !== undefined) return state;
  return { ...state, [id]: { ...run, endedAt: now } };
}

/** The runs of a simulation that are on one building's points. */
export function simulationAt(state: SimulationState, buildingId: string | null | undefined): SimulationState {
  const out: SimulationState = {};
  for (const scenario of scenariosFor(buildingId)) {
    const run = state[scenario.id];
    if (run) out[scenario.id] = run;
  }
  return out;
}

/** How many simulated faults are running on one building's points. */
export function runningAt(state: SimulationState, buildingId: string | null | undefined): number {
  return Object.values(simulationAt(state, buildingId)).filter((run) => run.endedAt === undefined).length;
}

export function isRunning(state: SimulationState, id: ScenarioId): boolean {
  const run = state[id];
  return !!run && run.endedAt === undefined;
}
