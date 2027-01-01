/**
 * Saved simulations for client components: one typed call per API route. The
 * server checks the permission (`whatif.run`) and the tenant on every call.
 *
 *   const { simulations } = await listSimulations(buildingId);
 *   const { simulation } = await createSimulation({ buildingId, name, window, items });
 *   const { run } = await runSimulationNow(simulation.id);
 *   window.location.href = exportUrl(simulation.id, run.header.id, 'csv');
 *
 * A call that fails throws `SimulationApiError`: `status` (404: the building
 * has no behaviour model, or there is no such simulation / run; 400: the body
 * or the configuration does not hold) and, for a 400, `issues` — one sentence
 * per problem, with the item it belongs next to.
 */
import type {
  RunHeader, SimulationCatalog, SimulationCreate, SimulationIssue, SimulationRun, SimulationUpdate, SimulationView,
} from './types';

export class SimulationApiError extends Error {
  constructor(message: string, readonly status: number, readonly issues: SimulationIssue[] = []) {
    super(message);
    this.name = 'SimulationApiError';
  }
  /** The building has no behaviour model (or the simulation / run does not exist). */
  get notFound(): boolean {
    return this.status === 404;
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store', credentials: 'same-origin', ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: string; issues?: SimulationIssue[] }) | null;
  if (!res.ok) throw new SimulationApiError(body?.error ?? `The server answered ${res.status}`, res.status, body?.issues ?? []);
  return body as T;
}

const base = '/api/simulations';
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
const post = (body?: unknown): RequestInit => ({ method: 'POST', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

/** GET /api/simulations?buildingId= — the saved simulations, oldest first (the first read adds the starters). */
export const listSimulations = (buildingId: string, signal?: AbortSignal) =>
  call<{ buildingId: string; simulations: SimulationView[] }>(`${base}?buildingId=${encodeURIComponent(buildingId)}`, { signal });

/** GET /api/simulations/catalog?buildingId= — what a simulation of the building can include. */
export const getCatalog = (buildingId: string, signal?: AbortSignal) =>
  call<SimulationCatalog>(`${base}/catalog?buildingId=${encodeURIComponent(buildingId)}`, { signal });

/** POST /api/simulations — save a new one. */
export const createSimulation = (input: SimulationCreate) => call<{ simulation: SimulationView }>(base, post(input));

/** POST /api/simulations/restore-starters — add the starter simulations that are missing. */
export const restoreStarters = (buildingId: string) =>
  call<{ buildingId: string; restored: string[]; simulations: SimulationView[] }>(`${base}/restore-starters`, post({ buildingId }));

/** GET /api/simulations/[id] */
export const getSimulation = (id: string, signal?: AbortSignal) => call<{ simulation: SimulationView }>(one(id), { signal });

/** PUT /api/simulations/[id] — replace name, description, window and items. */
export const updateSimulation = (id: string, input: SimulationUpdate) =>
  call<{ simulation: SimulationView }>(one(id), { method: 'PUT', body: JSON.stringify(input) });

/** DELETE /api/simulations/[id] — the simulation and its stored runs. */
export const deleteSimulation = (id: string) => call<{ deleted: true }>(one(id), { method: 'DELETE' });

/** POST /api/simulations/[id]/duplicate — a copy named "<name> (copy)". */
export const duplicateSimulation = (id: string) => call<{ simulation: SimulationView }>(`${one(id)}/duplicate`, post());

/** GET /api/simulations/[id]/runs — headers of the stored runs, newest first. */
export const listRuns = (id: string, signal?: AbortSignal) => call<{ simulationId: string; runs: RunHeader[] }>(`${one(id)}/runs`, { signal });

/** POST /api/simulations/[id]/runs — run it now; the run is stored and returned. */
export const runSimulationNow = (id: string) => call<{ run: SimulationRun }>(`${one(id)}/runs`, post());

/** GET /api/simulations/[id]/runs/[runId] — a stored run. */
export const getRun = (id: string, runId: string, signal?: AbortSignal) =>
  call<{ run: SimulationRun }>(`${one(id)}/runs/${encodeURIComponent(runId)}`, { signal });

/** The address of a run's download (an `<a href download>` or `window.location` — the browser saves the file). */
export const exportUrl = (id: string, runId: string, format: 'csv' | 'json') =>
  `${one(id)}/runs/${encodeURIComponent(runId)}/export?format=${format}`;
