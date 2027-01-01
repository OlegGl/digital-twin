/**
 * The portfolio on the server: every building of the caller's organisation,
 * evaluated with the alert service, and "which building is this about" for
 * links that do not say. SERVER ONLY.
 *
 * Everything underneath (`listBuildings`, `getBuildingById`, the monitoring
 * service) reads the current tenant scope, so a caller only ever learns about
 * its own organisation's buildings.
 */
import type { BuildingConfig, BuildingIndexEntry } from '@/lib/buildingSchema';
import type { AlertsResponse, SimulationState } from '@/lib/monitoring/types';
import { buildPortfolio, sensorOfAlertId, summariseLocation } from './summary';
import type { PortfolioResponse } from './types';

export interface PortfolioDeps {
  listBuildings: () => Promise<BuildingIndexEntry[]>;
  getBuilding: (id: string) => Promise<BuildingConfig | null>;
  getAlerts: (buildingId: string, simulation: SimulationState, now: number, history: string[]) => Promise<AlertsResponse | null>;
  /** The building an incident belongs to, as far as the caller may see it. */
  incidentBuilding?: (incidentId: string) => Promise<string | null>;
}

/**
 * One summary per building. A building that cannot be evaluated is listed as
 * 'unknown' with the reason — it is never dropped and never shown as normal.
 */
export async function portfolioFor(
  deps: PortfolioDeps, simulation: SimulationState, history: string[], now: number = Date.now(),
): Promise<PortfolioResponse> {
  const buildings = await deps.listBuildings();
  const locations = await Promise.all(
    buildings.map(async (building) => {
      try {
        const alerts = await deps.getAlerts(building.id, simulation, now, history);
        return summariseLocation(building, alerts, alerts ? undefined : 'Building not found');
      } catch (err) {
        console.error(`[portfolio] ${building.id} could not be evaluated:`, err);
        return summariseLocation(building, null, 'Alerts could not be evaluated');
      }
    }),
  );
  return buildPortfolio(locations, now);
}

export interface LocateQuery {
  building?: string | null;
  sensor?: string | null;
  node?: string | null;
  alert?: string | null;
  incident?: string | null;
}

function holds(building: BuildingConfig, query: { sensor?: string | null; node?: string | null }): boolean {
  if (query.sensor && building.floors.some((f) => f.sensors.some((s) => s.id === query.sensor))) return true;
  if (query.node && building.systems.some((s) => s.nodes.some((n) => n.id === query.node))) return true;
  return false;
}

/**
 * The building a link is about: the one it names, else the one that holds the
 * point, the alert's point, the equipment or the incident. Null when nothing
 * in the caller's organisation matches — the caller then keeps its selection.
 */
export async function locate(deps: PortfolioDeps, query: LocateQuery): Promise<string | null> {
  const buildings = await deps.listBuildings();
  const ids = new Set(buildings.map((b) => b.id));
  if (query.building) return ids.has(query.building) ? query.building : null;
  if (query.incident && deps.incidentBuilding) {
    const found = await deps.incidentBuilding(query.incident).catch(() => null);
    if (found && ids.has(found)) return found;
  }
  const sensor = query.sensor || (query.alert ? sensorOfAlertId(query.alert) : null);
  if (!sensor && !query.node) return null;
  for (const entry of buildings) {
    const building = await deps.getBuilding(entry.id).catch(() => null);
    if (building && holds(building, { sensor, node: query.node })) return entry.id;
  }
  return null;
}
