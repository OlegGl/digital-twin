/**
 * Tables owned by the integrations feature, applied lazily with the platform's
 * machinery (`createSchemaEnsurer`). SERVER ONLY.
 *
 * Runs against the production database on first use: additive and idempotent
 * only — `CREATE … IF NOT EXISTS` and seed rows with `ON CONFLICT DO NOTHING`.
 * `sensor_readings` is not touched.
 */
import { DEMO_TENANT_ID } from '@/lib/platform';
import { createSchemaEnsurer, ensurePlatformSchema } from '@/lib/platform/server';
import { SOURCES } from '@/lib/realworld/sources';
import { FEEDS, FEED_BUILDING_IDS, FEED_SOURCES, feedIntegrationId } from './connectors';

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The six public feeds of each real-world site, as integrations of the demo tenant. */
function feedSeedStatements(): string[] {
  const out: string[] = [];
  for (const buildingId of FEED_BUILDING_IDS) {
    for (const source of FEED_SOURCES) {
      const feed = FEEDS[source];
      const info = SOURCES[source];
      const config = JSON.stringify({ source, publisher: info.name, url: info.url });
      out.push(
        `INSERT INTO integrations (id, tenant_id, building_id, kind, name, direction, status, expected_cadence_seconds, config)
         VALUES (${q(feedIntegrationId(buildingId, source))}, ${q(DEMO_TENANT_ID)}, ${q(buildingId)}, 'public-feed', ${q(feed.name)},
                 'read', 'pending', ${feed.pollSeconds}, ${q(config)}::jsonb)
         ON CONFLICT (id) DO NOTHING`,
      );
    }
  }
  return out;
}

export const INTEGRATIONS_DDL: readonly string[] = [
  // Every device / point name an integration has delivered, its newest value, and what it is mapped to.
  `CREATE TABLE IF NOT EXISTS integration_points (
     integration_id  TEXT NOT NULL,
     point_key       TEXT NOT NULL,
     tenant_id       TEXT NOT NULL,
     device          TEXT NOT NULL DEFAULT '',
     field           TEXT NOT NULL DEFAULT '',
     first_seen_at   TIMESTAMPTZ,
     last_seen_at    TIMESTAMPTZ,
     last_time       TIMESTAMPTZ,
     last_value      DOUBLE PRECISION,
     last_unit       TEXT,
     message_count   BIGINT NOT NULL DEFAULT 0,
     generated       BOOLEAN NOT NULL DEFAULT false,
     sensor_id       TEXT,
     building_id     TEXT,
     conversion      TEXT,
     scale           DOUBLE PRECISION NOT NULL DEFAULT 1,
     shift           DOUBLE PRECISION NOT NULL DEFAULT 0,
     unit            TEXT,
     mapped_at       TIMESTAMPTZ,
     mapped_by       TEXT,
     PRIMARY KEY (integration_id, point_key)
   )`,
  // A twin sensor is fed by at most one point.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_integration_points_sensor ON integration_points (sensor_id) WHERE sensor_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_integration_points_tenant ON integration_points (tenant_id, integration_id)`,
  // Messages received per integration in 5-minute buckets ("messages in the last hour / day").
  `CREATE TABLE IF NOT EXISTS integration_message_counts (
     integration_id  TEXT NOT NULL,
     bucket          TIMESTAMPTZ NOT NULL,
     messages        INTEGER NOT NULL DEFAULT 0,
     readings        INTEGER NOT NULL DEFAULT 0,
     rejected        INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (integration_id, bucket)
   )`,
  ...feedSeedStatements(),
];

/** Call before any query on `integration_points`, `integration_message_counts` or the seeded feed rows. */
export const ensureIntegrationTables = createSchemaEnsurer('integrations', INTEGRATIONS_DDL, ensurePlatformSchema);
