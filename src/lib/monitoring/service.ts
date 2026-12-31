/**
 * The monitoring service wired to Postgres — used by the API routes.
 * The logic lives in `serviceCore.ts`.
 *
 * One service per tenant: the service keeps short-lived state in memory (a
 * series cache keyed by building id, episodes in progress), and that state
 * must never be shared between tenants. `monitoring` picks the service of the
 * tenant the current request is served for (`currentTenantId()`, set by
 * `guarded`; the demo tenant outside of a request), and the store and the
 * building lookup underneath filter by the same tenant.
 */
import { currentTenantId } from '@/lib/auth/tenantContext';
import { getBuildingById } from '@/lib/dbQueries';
import { pgStore } from './pgStore';
import { loadBuildingSeries } from './seriesProvider';
import { createMonitoringService, type MonitoringService } from './serviceCore';

const MAX_TENANT_SERVICES = 50;
const services = new Map<string, MonitoringService>();

function forCurrentTenant(): MonitoringService {
  const tenantId = currentTenantId();
  let service = services.get(tenantId);
  if (!service) {
    // The state is only a cache: dropping the oldest tenant's costs it one recomputation.
    if (services.size >= MAX_TENANT_SERVICES) services.delete(services.keys().next().value as string);
    service = createMonitoringService({
      store: pgStore,
      getBuilding: (id) => getBuildingById(id),
      loadSeries: loadBuildingSeries,
    });
    services.set(tenantId, service);
  }
  return service;
}

export const monitoring: MonitoringService = {
  peek: (...args) => forCurrentTenant().peek(...args),
  getAlerts: (...args) => forCurrentTenant().getAlerts(...args),
  applyAction: (...args) => forCurrentTenant().applyAction(...args),
};
