/**
 * Shared database pool for scripts. Loads .env.local and, when NEON_LOCAL_PROXY
 * is set, routes the Neon driver through the local proxy (docker-compose.dev.yml).
 */
import dotenv from 'dotenv';
import { Pool, neonConfig } from '@neondatabase/serverless';

dotenv.config({ path: '.env.local' });

const localProxy = process.env.NEON_LOCAL_PROXY;
if (localProxy) {
  neonConfig.useSecureWebSocket = false;
  neonConfig.wsProxy = () => `${localProxy}/v2`;
  neonConfig.pipelineConnect = false;
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (expected in .env.local)');
  process.exit(1);
}

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
