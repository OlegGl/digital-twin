/**
 * Saved simulations: list, create, edit, copy, delete, run, and the stored
 * runs. The logic with everything it depends on passed in, so the tests run it
 * on the in-memory store with a fixed clock; `./server.ts` wires it to
 * Postgres and the weather source.
 *
 * A run is a calculation stored in `saved_simulation_runs`. It changes nothing else:
 * not the building, not an alert, an incident or a work order, not the
 * simulator, not a cookie.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { SourceResult, WeatherData } from '@/lib/realworld/types';
import type { FindingSeverity } from '@/lib/whatif/types';
import { simulationCatalog } from './catalog';
import { itemChips, nameIndex } from './describe';
import { runSimulation } from './run';
import { STARTER_SIMULATIONS } from './starters';
import type { SimulationRecord, SimulationStore, StoredRun } from './store';
import {
  MAX_NAME_LENGTH, MAX_RUNS_KEPT,
  type RunHeader, type Simulation, type SimulationCatalog, type SimulationCreate, type SimulationRun, type SimulationUpdate, type SimulationView,
} from './types';
import { assertValidSimulation } from './validate';
import { windowLabel } from './window';

/** Who is asking: every call is bound to their tenant. */
export interface Caller {
  tenantId: string;
  /** Shown as "created by" / "run by". */
  name: string;
}

export interface SimulationServiceDeps {
  store: SimulationStore;
  /** The building, when this tenant may see it AND it has a behaviour model; null otherwise. */
  getBuilding: (tenantId: string, buildingId: string) => BuildingConfig | null;
  /** The weather source's answer for the building, or null when it is not asked. */
  getWeather: (buildingId: string) => Promise<SourceResult<WeatherData> | null>;
  now?: () => number;
  newId?: () => string;
}

/** The building has no behaviour model, or is not this tenant's. The API answers 404. */
export class NoModelError extends Error {
  constructor() {
    super('No behaviour model is configured for this building');
    this.name = 'NoModelError';
  }
}

const COPY_SUFFIX = ' (copy)';
const SEED_AUTHOR = 'Starter simulation';

export function createSimulationService(deps: SimulationServiceDeps) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  const buildingOf = (tenantId: string, buildingId: string): BuildingConfig => {
    const building = deps.getBuilding(tenantId, buildingId);
    if (!building) throw new NoModelError();
    return building;
  };

  const view = (simulation: Simulation, building: BuildingConfig | null): SimulationView => ({
    ...simulation,
    windowLabel: windowLabel(simulation.window),
    includes: itemChips(simulation.items, nameIndex(building)),
  });

  /** The starters as rows for this tenant and building; a millisecond apart so they keep the presets' order. */
  const starterRecords = (tenantId: string, buildingId: string): SimulationRecord[] => {
    const at = now();
    return STARTER_SIMULATIONS.map((s, i) => {
      const stamp = new Date(at + i).toISOString();
      return {
        id: newId(), tenantId, buildingId, name: s.name, description: s.description, window: s.window, items: s.items,
        starterKey: s.starterKey, createdBy: SEED_AUTHOR, createdAt: stamp, updatedAt: stamp,
      };
    });
  };

  const toRun = (stored: StoredRun): SimulationRun => ({
    header: stored.header, simulationId: stored.simulationId, simulationName: stored.config.name, result: stored.result,
  });

  return {
    /** What a simulation of this building can include. @throws NoModelError */
    catalog(caller: Caller, buildingId: string): SimulationCatalog {
      return simulationCatalog(buildingOf(caller.tenantId, buildingId));
    },

    /** The building's simulations, oldest first; adds the starters the first time. @throws NoModelError */
    async list(caller: Caller, buildingId: string): Promise<SimulationView[]> {
      const building = buildingOf(caller.tenantId, buildingId);
      await store.seedStarters(caller.tenantId, buildingId, starterRecords(caller.tenantId, buildingId));
      return (await store.list(caller.tenantId, buildingId)).map((s) => view(s, building));
    },

    /** Adds the starters that are missing; returns their keys and the list. @throws NoModelError */
    async restoreStarters(caller: Caller, buildingId: string): Promise<{ restored: string[]; simulations: SimulationView[] }> {
      const building = buildingOf(caller.tenantId, buildingId);
      const restored = await store.restoreStarters(caller.tenantId, buildingId, starterRecords(caller.tenantId, buildingId));
      return { restored, simulations: (await store.list(caller.tenantId, buildingId)).map((s) => view(s, building)) };
    },

    /** Null: the caller's tenant has no such simulation. */
    async get(caller: Caller, id: string): Promise<SimulationView | null> {
      const simulation = await store.get(caller.tenantId, id);
      return simulation ? view(simulation, deps.getBuilding(caller.tenantId, simulation.buildingId)) : null;
    },

    /** @throws NoModelError, SimulationInputError */
    async create(caller: Caller, input: SimulationCreate): Promise<SimulationView> {
      const building = buildingOf(caller.tenantId, input.buildingId);
      assertValidSimulation(building, { window: input.window, items: input.items }, now());
      const at = new Date(now()).toISOString();
      const record: SimulationRecord = {
        id: newId(), tenantId: caller.tenantId, buildingId: input.buildingId, name: input.name, description: input.description ?? '',
        window: input.window, items: input.items, starterKey: null, createdBy: caller.name, createdAt: at, updatedAt: at,
      };
      await store.insert(record);
      return view({ ...record, lastRun: null }, building);
    },

    /** Replaces name, description, window and items. Null: no such simulation. @throws NoModelError, SimulationInputError */
    async update(caller: Caller, id: string, input: SimulationUpdate): Promise<SimulationView | null> {
      const existing = await store.get(caller.tenantId, id);
      if (!existing) return null;
      const building = buildingOf(caller.tenantId, existing.buildingId);
      assertValidSimulation(building, { window: input.window, items: input.items }, now());
      const patch = { name: input.name, description: input.description ?? '', window: input.window, items: input.items, updatedAt: new Date(now()).toISOString() };
      if (!(await store.update(caller.tenantId, id, patch))) return null;
      return view({ ...existing, ...patch }, building);
    },

    /** False: no such simulation. */
    remove(caller: Caller, id: string): Promise<boolean> {
      return store.remove(caller.tenantId, id);
    },

    /** A copy named "<name> (copy)", with no runs; it is not a starter. Null: no such simulation. */
    async duplicate(caller: Caller, id: string): Promise<SimulationView | null> {
      const source = await store.get(caller.tenantId, id);
      if (!source) return null;
      const at = new Date(now()).toISOString();
      const record: SimulationRecord = {
        id: newId(), tenantId: caller.tenantId, buildingId: source.buildingId,
        name: `${source.name.slice(0, MAX_NAME_LENGTH - COPY_SUFFIX.length)}${COPY_SUFFIX}`, description: source.description,
        window: source.window, items: source.items, starterKey: null, createdBy: caller.name, createdAt: at, updatedAt: at,
      };
      await store.insert(record);
      return view({ ...record, lastRun: null }, deps.getBuilding(caller.tenantId, source.buildingId));
    },

    /** Runs the simulation now and stores the run. Null: no such simulation. @throws NoModelError, SimulationInputError */
    async run(caller: Caller, id: string): Promise<SimulationRun | null> {
      const simulation = await store.get(caller.tenantId, id);
      if (!simulation) return null;
      const building = buildingOf(caller.tenantId, simulation.buildingId);
      const weather = await deps.getWeather(simulation.buildingId);
      const nowMs = now();
      const result = runSimulation({ building, weather, nowMs, simulation });
      const findingCounts: Record<FindingSeverity, number> = { problem: 0, watch: 0, info: 0 };
      for (const f of result.findings) findingCounts[f.severity]++;
      const header: RunHeader = {
        id: newId(),
        startedAt: new Date(nowMs).toISOString(),
        ranBy: caller.name,
        windowFrom: new Date(result.window.from).toISOString(),
        windowTo: new Date(result.window.to).toISOString(),
        resolution: result.resolution,
        worst: result.findings[0]?.severity ?? 'info',
        headline: result.findings[0]?.title ?? 'No findings',
        findingCounts,
        configUpdatedAt: simulation.updatedAt,
      };
      const stored: StoredRun = {
        header, simulationId: simulation.id, tenantId: caller.tenantId, buildingId: simulation.buildingId,
        config: { name: simulation.name, description: simulation.description, window: simulation.window, items: simulation.items },
        result,
      };
      await store.addRun(stored, MAX_RUNS_KEPT);
      return toRun(stored);
    },

    /** Headers of the stored runs, newest first. Null: no such simulation. */
    async runs(caller: Caller, id: string): Promise<RunHeader[] | null> {
      if (!(await store.get(caller.tenantId, id))) return null;
      return store.listRuns(caller.tenantId, id);
    },

    async getRun(caller: Caller, id: string, runId: string): Promise<SimulationRun | null> {
      const stored = await store.getRun(caller.tenantId, id, runId);
      return stored ? toRun(stored) : null;
    },
  };
}

export type SimulationService = ReturnType<typeof createSimulationService>;
