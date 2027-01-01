/**
 * Where saved simulations and their runs are kept. Pure types plus the
 * in-memory implementation (the reference behaviour, used by the tests);
 * Postgres is `pgStore.ts`. Every call is bound to one tenant.
 */
import type { RunHeader, Simulation, SimulationConfig, SimulationItem, SimulationResult, SimulationWindow } from './types';

/** A simulation as stored (its last run is read from the runs). */
export type SimulationRecord = Omit<Simulation, 'lastRun'>;

/** A run as stored: the header a list shows, a snapshot of what ran, and the result. */
export interface StoredRun {
  header: RunHeader;
  simulationId: string;
  tenantId: string;
  buildingId: string;
  /** The simulation as it was when it ran. */
  config: SimulationConfig & { name: string; description: string };
  result: SimulationResult;
}

export interface SimulationPatch {
  name: string;
  description: string;
  window: SimulationWindow;
  items: SimulationItem[];
  updatedAt: string;
}

export interface SimulationStore {
  /** Simulations of a building, oldest first, each with its newest run's header. */
  list(tenantId: string, buildingId: string): Promise<Simulation[]>;
  get(tenantId: string, id: string): Promise<Simulation | null>;
  insert(record: SimulationRecord): Promise<void>;
  /** Replaces name, description, window and items. False: the tenant has no such simulation. */
  update(tenantId: string, id: string, patch: SimulationPatch): Promise<boolean>;
  /** Deletes a simulation and its runs. False: the tenant has no such simulation. */
  remove(tenantId: string, id: string): Promise<boolean>;

  /**
   * Adds the starter simulations the FIRST time it is called for a tenant and
   * building, and never again — so a starter that was deleted stays deleted.
   * Safe when two requests arrive together: one of them adds, the other does
   * nothing. True: this call added them.
   */
  seedStarters(tenantId: string, buildingId: string, starters: SimulationRecord[]): Promise<boolean>;
  /**
   * Adds the given starters whose `starterKey` no simulation of the tenant and
   * building carries (an edited starter still carries its key and is left
   * alone). Returns the keys added.
   */
  restoreStarters(tenantId: string, buildingId: string, starters: SimulationRecord[]): Promise<string[]>;

  /** Stores a run, then deletes all but the newest `keep` runs of that simulation. */
  addRun(run: StoredRun, keep: number): Promise<void>;
  /** Headers of a simulation's runs, newest first. */
  listRuns(tenantId: string, simulationId: string): Promise<RunHeader[]>;
  getRun(tenantId: string, simulationId: string, runId: string): Promise<StoredRun | null>;
}

const newestFirst = (a: StoredRun, b: StoredRun) => b.header.startedAt.localeCompare(a.header.startedAt) || b.header.id.localeCompare(a.header.id);

export class MemorySimulationStore implements SimulationStore {
  simulations = new Map<string, SimulationRecord>();
  runs: StoredRun[] = [];
  /** Tenant + building pairs whose starters were added once. */
  seeded = new Set<string>();
  /** Counter for tests: every call that changed something. */
  writes = 0;
  private order = new Map<string, number>();
  private seq = 0;

  private put(record: SimulationRecord) {
    this.simulations.set(record.id, structuredClone(record));
    if (!this.order.has(record.id)) this.order.set(record.id, this.seq++);
    this.writes++;
  }

  private view(record: SimulationRecord): Simulation {
    const last = this.runs.filter((r) => r.simulationId === record.id).sort(newestFirst)[0];
    return { ...structuredClone(record), lastRun: last ? structuredClone(last.header) : null };
  }

  async list(tenantId: string, buildingId: string): Promise<Simulation[]> {
    return [...this.simulations.values()]
      .filter((s) => s.tenantId === tenantId && s.buildingId === buildingId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || this.order.get(a.id)! - this.order.get(b.id)!)
      .map((s) => this.view(s));
  }

  async get(tenantId: string, id: string): Promise<Simulation | null> {
    const record = this.simulations.get(id);
    return record && record.tenantId === tenantId ? this.view(record) : null;
  }

  async insert(record: SimulationRecord): Promise<void> {
    if (this.simulations.has(record.id)) throw new Error(`simulation ${record.id} already exists`);
    this.put(record);
  }

  async update(tenantId: string, id: string, patch: SimulationPatch): Promise<boolean> {
    const record = this.simulations.get(id);
    if (!record || record.tenantId !== tenantId) return false;
    this.put({ ...record, ...structuredClone(patch) });
    return true;
  }

  async remove(tenantId: string, id: string): Promise<boolean> {
    const record = this.simulations.get(id);
    if (!record || record.tenantId !== tenantId) return false;
    this.simulations.delete(id);
    this.runs = this.runs.filter((r) => r.simulationId !== id);
    this.writes++;
    return true;
  }

  private missing(tenantId: string, buildingId: string, starters: SimulationRecord[]): SimulationRecord[] {
    const present = new Set(
      [...this.simulations.values()].filter((s) => s.tenantId === tenantId && s.buildingId === buildingId && s.starterKey).map((s) => s.starterKey),
    );
    return starters.filter((s) => s.tenantId === tenantId && s.buildingId === buildingId && s.starterKey && !present.has(s.starterKey));
  }

  async seedStarters(tenantId: string, buildingId: string, starters: SimulationRecord[]): Promise<boolean> {
    // Check and mark in one synchronous stretch: two calls made together cannot both pass.
    const key = `${tenantId}|${buildingId}`;
    if (this.seeded.has(key)) return false;
    this.seeded.add(key);
    for (const s of this.missing(tenantId, buildingId, starters)) this.put(s);
    return true;
  }

  async restoreStarters(tenantId: string, buildingId: string, starters: SimulationRecord[]): Promise<string[]> {
    this.seeded.add(`${tenantId}|${buildingId}`);
    const added = this.missing(tenantId, buildingId, starters);
    for (const s of added) this.put(s);
    return added.map((s) => s.starterKey!);
  }

  async addRun(run: StoredRun, keep: number): Promise<void> {
    const owner = this.simulations.get(run.simulationId);
    if (!owner || owner.tenantId !== run.tenantId) throw new Error(`simulation ${run.simulationId} does not exist`);
    this.runs.push(structuredClone(run));
    const mine = this.runs.filter((r) => r.simulationId === run.simulationId).sort(newestFirst);
    const drop = new Set(mine.slice(keep).map((r) => r.header.id));
    this.runs = this.runs.filter((r) => !(r.simulationId === run.simulationId && drop.has(r.header.id)));
    this.writes++;
  }

  async listRuns(tenantId: string, simulationId: string): Promise<RunHeader[]> {
    return this.runs
      .filter((r) => r.tenantId === tenantId && r.simulationId === simulationId)
      .sort(newestFirst)
      .map((r) => structuredClone(r.header));
  }

  async getRun(tenantId: string, simulationId: string, runId: string): Promise<StoredRun | null> {
    const run = this.runs.find((r) => r.tenantId === tenantId && r.simulationId === simulationId && r.header.id === runId);
    return run ? structuredClone(run) : null;
  }
}
