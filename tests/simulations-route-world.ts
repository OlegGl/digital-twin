/**
 * The simulation routes on an in-memory store with a fixed clock and no
 * weather source, for the route tests. The building rule is the real one:
 * bundled buildings belong to the demo tenant.
 */
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { DEMO_TENANT_ID } from '@/lib/platform';
import { getRealWorldSite } from '@/lib/realworld/site';
import { useSimulationService } from '@/lib/simulations/server';
import { createSimulationService } from '@/lib/simulations/service';
import { MemorySimulationStore } from '@/lib/simulations/store';
import { WINTER } from './simulations-helpers';

export interface RouteWorld {
  store: MemorySimulationStore;
  /** Moves the service's clock (ms). */
  advance(ms: number): void;
  weatherAsked(): number;
  uninstall(): void;
}

export function installRouteWorld(): RouteWorld {
  const store = new MemorySimulationStore();
  let clock = WINTER;
  let asked = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- not a React hook
  useSimulationService(createSimulationService({
    store,
    getBuilding: (tenantId, buildingId) => (tenantId === DEMO_TENANT_ID && getRealWorldSite(buildingId) ? getBundledBuilding(buildingId) : null),
    getWeather: async () => {
      asked++;
      return null;
    },
    now: () => clock,
  }));
  return {
    store,
    advance: (ms) => void (clock += ms),
    weatherAsked: () => asked,
    // eslint-disable-next-line react-hooks/rules-of-hooks -- not a React hook
    uninstall: () => useSimulationService(null),
  };
}
