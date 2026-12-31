/**
 * Postgres `IntegrationStore`. SERVER ONLY.
 *
 * Every query on tenant data binds the tenant id; the one exception is
 * `findIntegration` / `getPoints` / `commitDelivery`, the machine path, where
 * the caller has proved itself with the integration's own token.
 */
import { IntegrationSchema, type Integration } from '@/lib/platform';
import { ensureIntegrationTables } from './schema';
import {
  SIMULATED_QUALITY,
  type Delivery, type IntegrationStore, type MessageCounts, type PointCounts, type PointRecord,
} from './store';

type Row = Record<string, unknown>;

async function db() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const { sql } = await import('@/lib/db');
  await ensureIntegrationTables();
  return sql;
}

const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toIntegration(r: Row): Integration {
  return IntegrationSchema.parse({
    id: r.id,
    tenantId: r.tenant_id,
    buildingId: r.building_id ?? null,
    kind: r.kind,
    name: r.name,
    direction: r.direction,
    status: r.status,
    expectedCadenceSeconds: num(r.expected_cadence_seconds),
    lastReceivedAt: iso(r.last_received_at),
    lastError: r.last_error ?? null,
    config: r.config ?? {},
    secretRef: r.secret_ref ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  });
}

function toPoint(r: Row): PointRecord {
  return {
    integrationId: r.integration_id as string,
    tenantId: r.tenant_id as string,
    pointKey: r.point_key as string,
    device: (r.device as string) ?? '',
    field: (r.field as string) ?? '',
    firstSeenAt: iso(r.first_seen_at),
    lastSeenAt: iso(r.last_seen_at),
    lastTime: iso(r.last_time),
    lastValue: num(r.last_value),
    lastUnit: (r.last_unit as string | null) ?? null,
    messageCount: Number(r.message_count ?? 0),
    generated: r.generated === true,
    sensorId: (r.sensor_id as string | null) ?? null,
    buildingId: (r.building_id as string | null) ?? null,
    conversion: (r.conversion as string | null) ?? null,
    scale: Number(r.scale ?? 1),
    shift: Number(r.shift ?? 0),
    unit: (r.unit as string | null) ?? null,
    mappedAt: iso(r.mapped_at),
    mappedBy: (r.mapped_by as string | null) ?? null,
  };
}

/** Old counter buckets are dropped now and then (there is no scheduled job to do it). */
const COUNTER_RETENTION = `7 days`;
const PURGE_EVERY_MS = 30 * 60_000;
let lastCounterPurge = 0;

export const pgIntegrationStore: IntegrationStore = {
  async listIntegrations(tenantId) {
    const sql = await db();
    const rows = await sql`SELECT * FROM integrations WHERE tenant_id = ${tenantId} ORDER BY kind, name, id`;
    return rows.map(toIntegration);
  },
  async getIntegration(tenantId, id) {
    const sql = await db();
    const rows = await sql`SELECT * FROM integrations WHERE tenant_id = ${tenantId} AND id = ${id}`;
    return rows[0] ? toIntegration(rows[0]) : null;
  },
  async findIntegration(id) {
    const sql = await db();
    const rows = await sql`SELECT * FROM integrations WHERE id = ${id}`;
    return rows[0] ? toIntegration(rows[0]) : null;
  },
  async insertIntegration(i) {
    const sql = await db();
    await sql`
      INSERT INTO integrations (id, tenant_id, building_id, kind, name, direction, status, expected_cadence_seconds,
                                last_received_at, last_error, config, secret_ref, created_at, updated_at)
      VALUES (${i.id}, ${i.tenantId}, ${i.buildingId}, ${i.kind}, ${i.name}, ${i.direction}, ${i.status},
              ${i.expectedCadenceSeconds === null ? null : Math.round(i.expectedCadenceSeconds)},
              ${i.lastReceivedAt}::timestamptz, ${i.lastError ? JSON.stringify(i.lastError) : null}::jsonb,
              ${JSON.stringify(i.config)}::jsonb, ${i.secretRef}, ${i.createdAt}::timestamptz, ${i.updatedAt}::timestamptz)
    `;
  },
  async updateIntegration(tenantId, id, patch, now) {
    const sql = await db();
    const has = (k: keyof typeof patch) => patch[k] !== undefined;
    const rows = await sql`
      UPDATE integrations SET
        name = CASE WHEN ${has('name')} THEN ${patch.name ?? null} ELSE name END,
        status = CASE WHEN ${has('status')} THEN ${patch.status ?? null} ELSE status END,
        expected_cadence_seconds = CASE WHEN ${has('expectedCadenceSeconds')}
          THEN ${patch.expectedCadenceSeconds == null ? null : Math.round(patch.expectedCadenceSeconds)}::int ELSE expected_cadence_seconds END,
        config = CASE WHEN ${has('config')} THEN ${JSON.stringify(patch.config ?? {})}::jsonb ELSE config END,
        secret_ref = CASE WHEN ${has('secretRef')} THEN ${patch.secretRef ?? null} ELSE secret_ref END,
        building_id = CASE WHEN ${has('buildingId')} THEN ${patch.buildingId ?? null} ELSE building_id END,
        updated_at = ${now}::timestamptz
      WHERE tenant_id = ${tenantId} AND id = ${id}
      RETURNING *
    `;
    return rows[0] ? toIntegration(rows[0]) : null;
  },
  async deleteIntegration(tenantId, id) {
    const sql = await db();
    const results = await sql.transaction([
      sql`DELETE FROM integration_points WHERE tenant_id = ${tenantId} AND integration_id = ${id}`,
      sql`DELETE FROM integration_message_counts c USING integrations i
          WHERE i.id = c.integration_id AND i.tenant_id = ${tenantId} AND c.integration_id = ${id}`,
      sql`DELETE FROM integrations WHERE tenant_id = ${tenantId} AND id = ${id} RETURNING id`,
    ]);
    return (results[2] as Row[]).length > 0;
  },

  async getPoints(integrationId, keys) {
    const sql = await db();
    const rows = keys
      ? await sql`SELECT * FROM integration_points WHERE integration_id = ${integrationId}
                  AND point_key IN (SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))`
      : await sql`SELECT * FROM integration_points WHERE integration_id = ${integrationId}`;
    return rows.map(toPoint);
  },
  async listPoints(tenantId, integrationId) {
    const sql = await db();
    const rows = await sql`
      SELECT * FROM integration_points WHERE tenant_id = ${tenantId} AND integration_id = ${integrationId}
      ORDER BY (sensor_id IS NOT NULL), point_key LIMIT 2000
    `;
    return rows.map(toPoint);
  },
  async findPointBySensor(sensorId) {
    const sql = await db();
    const rows = await sql`SELECT * FROM integration_points WHERE sensor_id = ${sensorId} LIMIT 1`;
    return rows[0] ? toPoint(rows[0]) : null;
  },
  async setMapping(tenantId, integrationId, pointKey, mapping, by, now) {
    const sql = await db();
    const owner = await sql`SELECT 1 FROM integrations WHERE tenant_id = ${tenantId} AND id = ${integrationId}`;
    if (owner.length === 0) return null;
    const rows = mapping
      ? await sql`
          INSERT INTO integration_points (integration_id, point_key, tenant_id, sensor_id, building_id, conversion, scale, shift, unit, mapped_at, mapped_by)
          VALUES (${integrationId}, ${pointKey}, ${tenantId}, ${mapping.sensorId}, ${mapping.buildingId}, ${mapping.conversion},
                  ${mapping.scale}, ${mapping.shift}, ${mapping.unit}, ${now}::timestamptz, ${by})
          ON CONFLICT (integration_id, point_key) DO UPDATE SET
            sensor_id = EXCLUDED.sensor_id, building_id = EXCLUDED.building_id, conversion = EXCLUDED.conversion,
            scale = EXCLUDED.scale, shift = EXCLUDED.shift, unit = EXCLUDED.unit,
            mapped_at = EXCLUDED.mapped_at, mapped_by = EXCLUDED.mapped_by
          RETURNING *`
      : await sql`
          UPDATE integration_points SET sensor_id = NULL, building_id = NULL, conversion = NULL, scale = 1, shift = 0,
                                        unit = NULL, mapped_at = NULL, mapped_by = NULL
          WHERE tenant_id = ${tenantId} AND integration_id = ${integrationId} AND point_key = ${pointKey}
          RETURNING *`;
    return rows[0] ? toPoint(rows[0]) : null;
  },
  async deletePoints(tenantId, integrationId, keys) {
    if (keys.length === 0) return;
    const sql = await db();
    await sql`
      DELETE FROM integration_points WHERE tenant_id = ${tenantId} AND integration_id = ${integrationId}
        AND point_key IN (SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
    `;
  },
  async pointCounts(tenantId) {
    const sql = await db();
    const rows = await sql`
      SELECT integration_id,
             count(*) FILTER (WHERE sensor_id IS NOT NULL)::int AS mapped,
             count(*) FILTER (WHERE sensor_id IS NULL)::int AS unmapped,
             count(*) FILTER (WHERE generated)::int AS generated
      FROM integration_points WHERE tenant_id = ${tenantId} GROUP BY 1
    `;
    const out: Record<string, PointCounts> = {};
    for (const r of rows) out[r.integration_id as string] = { mapped: Number(r.mapped), unmapped: Number(r.unmapped), generated: Number(r.generated) };
    return out;
  },
  async messageCounts(tenantId, now) {
    const sql = await db();
    const hourAgo = new Date(now - 3_600_000).toISOString();
    const dayAgo = new Date(now - 24 * 3_600_000).toISOString();
    const rows = await sql`
      SELECT c.integration_id,
             coalesce(sum(c.messages) FILTER (WHERE c.bucket > ${hourAgo}::timestamptz), 0)::int AS hour,
             coalesce(sum(c.messages), 0)::int AS day
      FROM integration_message_counts c
      JOIN integrations i ON i.id = c.integration_id
      WHERE i.tenant_id = ${tenantId} AND c.bucket > ${dayAgo}::timestamptz
      GROUP BY 1
    `;
    if (Date.now() - lastCounterPurge > PURGE_EVERY_MS) {
      lastCounterPurge = Date.now();
      sql.query(`DELETE FROM integration_message_counts WHERE bucket < now() - interval '${COUNTER_RETENTION}'`).catch(() => undefined);
    }
    const out: Record<string, MessageCounts> = {};
    for (const r of rows) out[r.integration_id as string] = { lastHour: Number(r.hour), lastDay: Number(r.day) };
    return out;
  },
  async generatedSensorIds(buildingId) {
    const sql = await db();
    const rows = await sql`
      SELECT DISTINCT sensor_id FROM integration_points
      WHERE generated AND sensor_id IS NOT NULL AND building_id = ${buildingId}
    `;
    return rows.map((r) => r.sensor_id as string);
  },

  async commitDelivery(d: Delivery) {
    const sql = await db();
    const statements = [
      // A reading already stored for the same sensor and time is skipped: redelivery, retries and duplicates write nothing.
      sql`
        INSERT INTO sensor_readings (time, sensor_id, value, unit, quality)
        SELECT (x->>'time')::timestamptz, x->>'sensorId', (x->>'value')::float8, x->>'unit', x->>'quality'
        FROM jsonb_array_elements(${JSON.stringify(d.readings)}::jsonb) AS x
        WHERE NOT EXISTS (
          SELECT 1 FROM sensor_readings r
          WHERE r.sensor_id = x->>'sensorId' AND r.time = (x->>'time')::timestamptz
        )
        RETURNING 1 AS inserted
      `,
      sql`
        INSERT INTO integration_points (integration_id, point_key, tenant_id, device, field, first_seen_at, last_seen_at,
                                        last_time, last_value, last_unit, message_count, generated)
        SELECT ${d.integrationId}, x->>'pointKey', ${d.tenantId}, x->>'device', x->>'field', ${d.at}::timestamptz, ${d.at}::timestamptz,
               (x->>'time')::timestamptz, (x->>'value')::float8, x->>'unit', (x->>'count')::bigint, (x->>'generated')::boolean
        FROM jsonb_array_elements(${JSON.stringify(d.seen)}::jsonb) AS x
        ON CONFLICT (integration_id, point_key) DO UPDATE SET
          device = EXCLUDED.device,
          field = EXCLUDED.field,
          first_seen_at = COALESCE(integration_points.first_seen_at, EXCLUDED.first_seen_at),
          last_seen_at = EXCLUDED.last_seen_at,
          message_count = integration_points.message_count + EXCLUDED.message_count,
          generated = integration_points.generated OR EXCLUDED.generated,
          last_value = CASE WHEN integration_points.last_time IS NULL OR EXCLUDED.last_time >= integration_points.last_time
                            THEN EXCLUDED.last_value ELSE integration_points.last_value END,
          last_unit = CASE WHEN integration_points.last_time IS NULL OR EXCLUDED.last_time >= integration_points.last_time
                           THEN EXCLUDED.last_unit ELSE integration_points.last_unit END,
          last_time = CASE WHEN integration_points.last_time IS NULL OR EXCLUDED.last_time >= integration_points.last_time
                           THEN EXCLUDED.last_time ELSE integration_points.last_time END
      `,
    ];
    if (d.received) {
      statements.push(
        sql`
          INSERT INTO integration_message_counts (integration_id, bucket, messages, readings, rejected)
          VALUES (${d.integrationId}, to_timestamp(floor(extract(epoch FROM ${d.at}::timestamptz) / 300) * 300),
                  ${d.counters.messages}, ${d.counters.readings}, ${d.counters.rejected})
          ON CONFLICT (integration_id, bucket) DO UPDATE SET
            messages = integration_message_counts.messages + EXCLUDED.messages,
            readings = integration_message_counts.readings + EXCLUDED.readings,
            rejected = integration_message_counts.rejected + EXCLUDED.rejected
        `,
        sql`
          UPDATE integrations SET
            last_received_at = GREATEST(COALESCE(last_received_at, ${d.at}::timestamptz), ${d.at}::timestamptz),
            last_error = NULL,
            status = CASE WHEN status = 'disabled' THEN status ELSE 'ok' END
          WHERE id = ${d.integrationId}
        `,
      );
    }
    const results = await sql.transaction(statements);
    return { inserted: (results[0] as Row[]).length };
  },
  async noteResult(id, at, error) {
    const sql = await db();
    if (error) {
      await sql`
        UPDATE integrations SET status = 'error', last_error = ${JSON.stringify(error)}::jsonb
        WHERE id = ${id} AND status <> 'disabled'
      `;
      return;
    }
    await sql.transaction([
      sql`
        UPDATE integrations SET status = 'ok', last_error = NULL, last_received_at = ${at}::timestamptz
        WHERE id = ${id} AND status <> 'disabled'
      `,
      sql`
        INSERT INTO integration_message_counts (integration_id, bucket, messages)
        SELECT ${id}, to_timestamp(floor(extract(epoch FROM ${at}::timestamptz) / 300) * 300), 1
        WHERE EXISTS (SELECT 1 FROM integrations WHERE id = ${id})
        ON CONFLICT (integration_id, bucket) DO UPDATE SET messages = integration_message_counts.messages + 1
      `,
    ]);
  },
  async purgeSimulated(sensorIds) {
    if (sensorIds.length === 0) return;
    const sql = await db();
    const ids = JSON.stringify(sensorIds);
    await sql.transaction([
      sql`
        DELETE FROM sensor_readings
        WHERE quality = ${SIMULATED_QUALITY} AND sensor_id IN (SELECT jsonb_array_elements_text(${ids}::jsonb))
      `,
      // A sensor left with no readings at all goes back to generated telemetry instead of showing as silent for ever.
      sql`
        DELETE FROM real_sensors s
        WHERE s.sensor_id IN (SELECT jsonb_array_elements_text(${ids}::jsonb))
          AND NOT EXISTS (SELECT 1 FROM sensor_readings r WHERE r.sensor_id = s.sensor_id)
      `,
    ]);
  },
};
