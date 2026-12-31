/**
 * The integration registry wired to Postgres — used by the API routes.
 * The logic lives in `registry.ts`.
 */
import { getBuildingById } from '@/lib/dbQueries';
import { refreshStaleFeeds, testFeed } from './feeds';
import { pgIntegrationStore } from './pgStore';
import { createIntegrationRegistry } from './registry';

export const integrations = createIntegrationRegistry({
  store: pgIntegrationStore,
  getBuilding: getBuildingById,
  refreshFeeds: (list) => refreshStaleFeeds(list),
  testFeed,
});

export { pgIntegrationStore as integrationStore };
