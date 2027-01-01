/**
 * The incident service wired to Postgres — used by the API routes. SERVER ONLY.
 * The logic is in `serviceCore.ts`.
 */
import { costing } from '@/lib/costing/server';
import { getBuildingById } from '@/lib/dbQueries';
import { TEST_MAINTENANCE_SYSTEMS, workOrders } from '@/lib/maintenance/service';
import { monitoring } from '@/lib/monitoring/service';
import { createPredictionService } from '@/lib/predict/service';
import { recordAudit } from '@/lib/platform/server';
import { pgHandoffStore } from './pgStore';
import { createIncidentService } from './serviceCore';

export const incidents = createIncidentService({
  monitoring,
  predictions: createPredictionService(monitoring),
  getBuilding: getBuildingById,
  store: pgHandoffStore,
  workOrders,
  audit: recordAudit,
  testSystems: TEST_MAINTENANCE_SYSTEMS,
  costBook: (tenantId, buildingId) => costing.book(tenantId, buildingId),
});
