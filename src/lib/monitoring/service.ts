/**
 * The monitoring service wired to Postgres — used by the API routes.
 * The logic lives in `serviceCore.ts`.
 */
import { getBuildingById } from '@/lib/dbQueries';
import { pgStore } from './pgStore';
import { loadBuildingSeries } from './seriesProvider';
import { createMonitoringService } from './serviceCore';

export const monitoring = createMonitoringService({
  store: pgStore,
  getBuilding: getBuildingById,
  loadSeries: loadBuildingSeries,
});
