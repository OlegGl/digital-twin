/**
 * The simulation service wired to Postgres, the bundled buildings and the
 * weather source — what the API routes use. SERVER ONLY.
 *
 * Bundled buildings are the only ones with a behaviour model, and they belong
 * to the demo tenant (as for `POST /api/whatif`).
 */
import { ownsBundledBuildings } from '@/lib/auth/tenantContext';
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { hasPlantModel } from '@/lib/model/registry';
import { getRealWorldSite } from '@/lib/realworld/site';
import { fetchWeather } from '@/lib/realworld/sources';
import { pgSimulationStore } from './pgStore';
import { createSimulationService, type SimulationService } from './service';

const pgService = createSimulationService({
  store: pgSimulationStore,
  getBuilding: (tenantId, buildingId) => (ownsBundledBuildings({ tenantId }) && hasPlantModel(buildingId) ? getBundledBuilding(buildingId) : null),
  getWeather: async (buildingId) => {
    const site = getRealWorldSite(buildingId);
    return site ? fetchWeather(site) : null;
  },
});

let override: SimulationService | null = null;

/** The service the routes use. */
export function simulations(): SimulationService {
  return override ?? pgService;
}

/** Tests: run the routes on another service (an in-memory store, a fixed clock). Pass null to go back to Postgres. */
export function useSimulationService(service: SimulationService | null): void {
  override = service;
}
