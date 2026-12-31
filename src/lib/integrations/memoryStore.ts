/**
 * In-memory `IntegrationStore` — for unit tests. Mirrors the Postgres store's
 * behaviour (tenant binding, idempotent readings, sticky "generated" flag).
 */
import type { Integration } from '@/lib/platform';
import {
  SIMULATED_QUALITY, emptyPoint,
  type Delivery, type IntegrationStore, type MessageCounts, type PointCounts, type PointRecord, type Reading,
} from './store';

const BUCKET_MS = 5 * 60_000;

export interface MemoryIntegrationStore extends IntegrationStore {
  /** Everything written to "sensor_readings". */
  readings: Reading[];
  integrations: Map<string, Integration>;
  points: Map<string, PointRecord>;
  /** Sensors "remembered" as real (stands in for `real_sensors`). */
  purged: string[][];
  /** Make every call fail, as an unreachable database would. */
  failing: boolean;
}

export function createMemoryIntegrationStore(seed: Integration[] = []): MemoryIntegrationStore {
  const integrations = new Map(seed.map((i) => [i.id, { ...i }]));
  const points = new Map<string, PointRecord>();
  const readings: Reading[] = [];
  const counters: Array<{ integrationId: string; bucket: number; messages: number }> = [];
  const purged: string[][] = [];
  const key = (integrationId: string, pointKey: string) => `${integrationId}\u0000${pointKey}`;

  const store: MemoryIntegrationStore = {
    readings,
    integrations,
    points,
    purged,
    failing: false,

    async listIntegrations(tenantId) {
      check();
      return [...integrations.values()].filter((i) => i.tenantId === tenantId).map((i) => ({ ...i }));
    },
    async getIntegration(tenantId, id) {
      check();
      const i = integrations.get(id);
      return i && i.tenantId === tenantId ? { ...i } : null;
    },
    async findIntegration(id) {
      check();
      const i = integrations.get(id);
      return i ? { ...i } : null;
    },
    async insertIntegration(integration) {
      check();
      if (integrations.has(integration.id)) throw new Error('duplicate integration id');
      integrations.set(integration.id, { ...integration });
    },
    async updateIntegration(tenantId, id, patch, now) {
      check();
      const i = integrations.get(id);
      if (!i || i.tenantId !== tenantId) return null;
      const next: Integration = { ...i, updatedAt: now };
      if (patch.name !== undefined) next.name = patch.name;
      if (patch.status !== undefined) next.status = patch.status;
      if (patch.expectedCadenceSeconds !== undefined) next.expectedCadenceSeconds = patch.expectedCadenceSeconds;
      if (patch.config !== undefined) next.config = patch.config;
      if (patch.secretRef !== undefined) next.secretRef = patch.secretRef;
      if (patch.buildingId !== undefined) next.buildingId = patch.buildingId;
      integrations.set(id, next);
      return { ...next };
    },
    async deleteIntegration(tenantId, id) {
      check();
      const i = integrations.get(id);
      if (!i || i.tenantId !== tenantId) return false;
      integrations.delete(id);
      for (const [k, p] of points) if (p.integrationId === id) points.delete(k);
      return true;
    },

    async getPoints(integrationId, keys) {
      check();
      return [...points.values()]
        .filter((p) => p.integrationId === integrationId && (!keys || keys.includes(p.pointKey)))
        .map((p) => ({ ...p }));
    },
    async listPoints(tenantId, integrationId) {
      check();
      return [...points.values()]
        .filter((p) => p.integrationId === integrationId && p.tenantId === tenantId)
        .sort((a, b) => a.pointKey.localeCompare(b.pointKey))
        .map((p) => ({ ...p }));
    },
    async findPointBySensor(sensorId) {
      check();
      const p = [...points.values()].find((x) => x.sensorId === sensorId);
      return p ? { ...p } : null;
    },
    async setMapping(tenantId, integrationId, pointKey, mapping, by, now) {
      check();
      const i = integrations.get(integrationId);
      if (!i || i.tenantId !== tenantId) return null;
      const k = key(integrationId, pointKey);
      const p = points.get(k) ?? emptyPoint(integrationId, tenantId, pointKey);
      const next: PointRecord = mapping
        ? { ...p, ...mapping, mappedAt: now, mappedBy: by }
        : { ...p, sensorId: null, buildingId: null, conversion: null, scale: 1, shift: 0, unit: null, mappedAt: null, mappedBy: null };
      points.set(k, next);
      return { ...next };
    },
    async deletePoints(tenantId, integrationId, keys) {
      check();
      for (const k of keys) {
        const p = points.get(key(integrationId, k));
        if (p && p.tenantId === tenantId) points.delete(key(integrationId, k));
      }
    },
    async pointCounts(tenantId) {
      check();
      const out: Record<string, PointCounts> = {};
      for (const p of points.values()) {
        if (p.tenantId !== tenantId) continue;
        const c = (out[p.integrationId] ??= { mapped: 0, unmapped: 0, generated: 0 });
        if (p.sensorId) c.mapped++;
        else c.unmapped++;
        if (p.generated) c.generated++;
      }
      return out;
    },
    async messageCounts(tenantId, now) {
      check();
      const out: Record<string, MessageCounts> = {};
      for (const c of counters) {
        if (integrations.get(c.integrationId)?.tenantId !== tenantId || c.bucket <= now - 24 * 3_600_000) continue;
        const m = (out[c.integrationId] ??= { lastHour: 0, lastDay: 0 });
        m.lastDay += c.messages;
        if (c.bucket > now - 3_600_000) m.lastHour += c.messages;
      }
      return out;
    },
    async generatedSensorIds(buildingId) {
      check();
      return [...new Set([...points.values()].filter((p) => p.generated && p.sensorId && p.buildingId === buildingId).map((p) => p.sensorId as string))];
    },

    async commitDelivery(d: Delivery) {
      check();
      let inserted = 0;
      for (const r of d.readings) {
        const t = Date.parse(r.time);
        if (readings.some((x) => x.sensorId === r.sensorId && Date.parse(x.time) === t)) continue;
        readings.push({ ...r });
        inserted++;
      }
      for (const s of d.seen) {
        const k = key(d.integrationId, s.pointKey);
        const p = points.get(k) ?? emptyPoint(d.integrationId, d.tenantId, s.pointKey);
        const newer = !p.lastTime || Date.parse(s.time) >= Date.parse(p.lastTime);
        points.set(k, {
          ...p,
          device: s.device,
          field: s.field,
          firstSeenAt: p.firstSeenAt ?? d.at,
          lastSeenAt: d.at,
          lastTime: newer ? s.time : p.lastTime,
          lastValue: newer ? s.value : p.lastValue,
          lastUnit: newer ? s.unit : p.lastUnit,
          messageCount: p.messageCount + s.count,
          generated: p.generated || s.generated,
        });
      }
      if (d.received) {
        counters.push({ integrationId: d.integrationId, bucket: Math.floor(Date.parse(d.at) / BUCKET_MS) * BUCKET_MS, messages: d.counters.messages });
        const i = integrations.get(d.integrationId);
        if (i) {
          const last = i.lastReceivedAt && Date.parse(i.lastReceivedAt) > Date.parse(d.at) ? i.lastReceivedAt : d.at;
          integrations.set(i.id, { ...i, lastReceivedAt: last, lastError: null, status: i.status === 'disabled' ? i.status : 'ok' });
        }
      }
      return { inserted };
    },
    async noteResult(id, at, error) {
      check();
      const i = integrations.get(id);
      if (!i || i.status === 'disabled') return;
      integrations.set(id, error ? { ...i, status: 'error', lastError: error } : { ...i, status: 'ok', lastError: null, lastReceivedAt: at });
      if (!error) counters.push({ integrationId: id, bucket: Math.floor(Date.parse(at) / BUCKET_MS) * BUCKET_MS, messages: 1 });
    },
    async purgeSimulated(sensorIds) {
      check();
      purged.push([...sensorIds]);
      for (let k = readings.length - 1; k >= 0; k--) {
        if (sensorIds.includes(readings[k].sensorId) && readings[k].quality === SIMULATED_QUALITY) readings.splice(k, 1);
      }
    },
  };

  function check() {
    if (store.failing) throw new Error('database unavailable');
  }
  return store;
}
