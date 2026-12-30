import { Pool, neon, neonConfig } from '@neondatabase/serverless';

// Local development: point the Neon driver at the proxy from docker-compose.dev.yml
// (NEON_LOCAL_PROXY=db.localtest.me:4444) so the same code runs against plain Postgres.
const localProxy = process.env.NEON_LOCAL_PROXY;
if (localProxy) {
  neonConfig.fetchEndpoint = `http://${localProxy}/sql`;
  neonConfig.useSecureWebSocket = false;
  neonConfig.wsProxy = () => `${localProxy}/v2`;
  neonConfig.pipelineConnect = false;
}

// Pooled connection for transactional work
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// Quick single-query helper (uses HTTP, no pool overhead)
const sql = neon(process.env.DATABASE_URL!);

export { pool, sql };
