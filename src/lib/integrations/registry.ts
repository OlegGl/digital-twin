/**
 * The integration registry: everything the Admin → Integrations screen does.
 * Every method takes the caller's `TenantScope`; an integration of another
 * tenant is "not found". Storage and the building lookup are injected.
 */
import { z } from 'zod';
import {
  freshnessStatus, integrationFreshness, toPublicIntegration,
  type FreshnessStatus, type Integration, type IntegrationStatus, type PublicIntegration, type TenantScope,
} from '@/lib/platform';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { CONNECTORS, connectorFor, isConnectorKind, type ConnectorKind } from './connectors';
import { CUSTOM_CONVERSION, conversionById, convertValue, resolveConversion } from './conversions';
import { INBOUND_HANDLERS, type InboundKind, type InboundOutcome } from './inbound';
import { generateInboundToken, hashInboundToken, sealOutboundSecret } from './secrets';
import { DEMO_APPLICATION_ID, demoGatewayBatch, demoUplink, demoUplinks, DEMO_DEVICES } from './simulate';
import { SIMULATED_QUALITY, type IntegrationStore, type MessageCounts, type PointCounts, type PointRecord } from './store';

export class IntegrationProblem extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'IntegrationProblem';
  }
}
const notFound = () => new IntegrationProblem('Integration not found', 404, 'not-found');

/** What the admin screen shows for one integration. Never carries the secret. */
export interface IntegrationView extends PublicIntegration {
  kindLabel: string;
  transport: 'push' | 'poll' | 'outbound' | 'unknown';
  /** A built-in public feed: always on, nothing to configure. */
  builtIn: boolean;
  /** Owned by another screen (the maintenance system) or of a kind this screen does not know: listed only. */
  managedElsewhere: boolean;
  /** `status` is what the operator should see (an `ok` source that has gone quiet shows as `degraded`); this is the stored value. */
  storedStatus: IntegrationStatus;
  freshness: FreshnessStatus;
  /** Path the outside system posts to, for push integrations. */
  ingestPath: string | null;
  stats: MessageCounts & PointCounts;
}

export const CreateIntegrationSchema = z.object({
  kind: z.string(),
  name: z.string().trim().min(1, 'Give the integration a name').max(120),
  buildingId: z.string().min(1).nullable().optional(),
  expectedCadenceSeconds: z.number().int().min(10).max(366 * 86400).nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  /** Outbound credential (utility): the value, or `env:NAME`. Never an inbound token — those are generated. */
  secret: z.string().max(4000).optional(),
});
export type CreateIntegrationInput = z.infer<typeof CreateIntegrationSchema>;

export const UpdateIntegrationSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  expectedCadenceSeconds: z.number().int().min(10).max(366 * 86400).nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateIntegrationInput = z.infer<typeof UpdateIntegrationSchema>;

export const MapPointSchema = z.object({
  pointKey: z.string().min(1).max(400),
  /** null removes the mapping. */
  sensorId: z.string().min(1).max(200).nullable(),
  conversion: z.string().max(40).optional(),
  scale: z.number().finite().optional(),
  shift: z.number().finite().optional(),
});
export type MapPointInput = z.infer<typeof MapPointSchema>;

export interface RegistryDeps {
  store: IntegrationStore;
  getBuilding: (id: string) => Promise<BuildingConfig | null>;
  now?: () => number;
  newId?: () => string;
  /** Re-reads the built-in public feeds whose stored copy is old (lazily, on request). Must not throw. */
  refreshFeeds?: (integrations: Integration[]) => Promise<void>;
  /** Reads one public feed now and reports what happened. */
  testFeed?: (integration: Integration) => Promise<{ ok: boolean; detail: string }>;
}

export interface TestResult {
  ok: boolean;
  /** One line a person can read. */
  detail: string;
  outcome?: InboundOutcome;
}

export interface SimulationResult {
  messages: number;
  written: number;
  duplicates: number;
  unmapped: number;
  points: number;
  devices: string[];
}

function findSensor(building: BuildingConfig, sensorId: string) {
  for (const floor of building.floors) {
    const sensor = floor.sensors.find((s) => s.id === sensorId);
    if (sensor) return sensor;
  }
  return null;
}

export function toView(integration: Integration, now: number, messages?: MessageCounts, points?: PointCounts): IntegrationView {
  const def = connectorFor(integration.kind);
  const fresh = freshnessStatus(integrationFreshness(integration), now);
  const status: IntegrationStatus =
    integration.status === 'ok' && (fresh === 'late' || fresh === 'stale') ? 'degraded' : integration.status;
  return {
    ...toPublicIntegration(integration),
    status,
    storedStatus: integration.status,
    freshness: fresh,
    kindLabel: def?.label ?? integration.kind,
    transport: def?.transport ?? 'unknown',
    builtIn: integration.kind === 'public-feed',
    managedElsewhere: !def || def.kind === 'maintenance',
    ingestPath: def?.ingestPath ? def.ingestPath.replace('{id}', encodeURIComponent(integration.id)) : null,
    stats: { lastHour: 0, lastDay: 0, ...(messages ?? {}), mapped: 0, unmapped: 0, generated: 0, ...(points ?? {}) },
  };
}

export function createIntegrationRegistry(deps: RegistryDeps) {
  const { store } = deps;
  const clock = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? (() => `int-${globalThis.crypto.randomUUID()}`);
  const isoNow = () => new Date(clock()).toISOString();

  async function load(scope: TenantScope, id: string): Promise<Integration> {
    const integration = await store.getIntegration(scope.tenantId, id);
    if (!integration) throw notFound();
    scope.assertOwns(integration, 'Integration');
    return integration;
  }

  /** An integration an administrator may change from this screen. */
  async function loadEditable(scope: TenantScope, id: string): Promise<Integration> {
    const integration = await load(scope, id);
    const def = connectorFor(integration.kind);
    if (integration.kind === 'public-feed') throw new IntegrationProblem('A built-in public feed cannot be changed', 409, 'built-in');
    if (!def || def.kind === 'maintenance') throw new IntegrationProblem('This integration is managed from another screen', 409, 'managed-elsewhere');
    return integration;
  }

  async function loadInbound(scope: TenantScope, id: string): Promise<Integration & { kind: InboundKind }> {
    const integration = await load(scope, id);
    if (!(integration.kind in INBOUND_HANDLERS)) {
      throw new IntegrationProblem('Only LoRaWAN and edge-gateway integrations receive device traffic', 409, 'not-inbound');
    }
    return integration as Integration & { kind: InboundKind };
  }

  async function view(scope: TenantScope, integration: Integration): Promise<IntegrationView> {
    const [messages, points] = await Promise.all([store.messageCounts(scope.tenantId, clock()), store.pointCounts(scope.tenantId)]);
    return toView(integration, clock(), messages[integration.id], points[integration.id]);
  }

  /** Sensors fed only by generated traffic go back to generated telemetry: their test readings are removed. */
  async function releaseGenerated(points: PointRecord[]): Promise<string[]> {
    const sensorIds = [...new Set(points.filter((p) => p.generated && p.sensorId).map((p) => p.sensorId as string))];
    if (sensorIds.length > 0) await store.purgeSimulated(sensorIds);
    return sensorIds;
  }

  return {
    async list(scope: TenantScope): Promise<IntegrationView[]> {
      let integrations = await store.listIntegrations(scope.tenantId);
      if (deps.refreshFeeds && integrations.some((i) => i.kind === 'public-feed')) {
        await deps.refreshFeeds(integrations);
        integrations = await store.listIntegrations(scope.tenantId);
      }
      const [messages, points] = await Promise.all([store.messageCounts(scope.tenantId, clock()), store.pointCounts(scope.tenantId)]);
      const now = clock();
      return integrations.map((i) => toView(i, now, messages[i.id], points[i.id]));
    },

    async get(scope: TenantScope, id: string): Promise<IntegrationView> {
      return view(scope, await load(scope, id));
    },

    /** Creates an integration. For a push integration the inbound token is returned ONCE, here. */
    async create(scope: TenantScope, raw: unknown): Promise<{ integration: IntegrationView; token: string | null }> {
      const input = CreateIntegrationSchema.parse(raw);
      if (!isConnectorKind(input.kind) || !CONNECTORS[input.kind].creatable) {
        throw new IntegrationProblem(`An integration of kind "${input.kind}" cannot be added here`, 400, 'kind-not-creatable');
      }
      const def = CONNECTORS[input.kind as ConnectorKind];
      const buildingId = input.buildingId ?? null;
      if (def.transport === 'push' && !buildingId) throw new IntegrationProblem('Choose the building this source belongs to', 400, 'building-required');
      if (buildingId && !(await deps.getBuilding(buildingId))) throw new IntegrationProblem('Building not found', 400, 'building-not-found');
      const config = def.config.parse(input.config ?? {});

      let token: string | null = null;
      let secretRef: string | null = null;
      if (def.secret === 'inbound-token') {
        token = generateInboundToken();
        secretRef = hashInboundToken(token);
      } else if (def.secret === 'outbound-credential' && input.secret?.trim()) {
        secretRef = sealOutboundSecret(input.secret);
      }
      const at = isoNow();
      const integration: Integration = scope.stamp({
        id: newId(),
        buildingId,
        kind: def.kind,
        name: input.name,
        direction: def.direction,
        status: 'pending' as const,
        expectedCadenceSeconds: input.expectedCadenceSeconds === undefined ? def.defaultCadenceSeconds : input.expectedCadenceSeconds,
        lastReceivedAt: null,
        lastError: null,
        config,
        secretRef,
        createdAt: at,
        updatedAt: at,
      });
      await store.insertIntegration(integration);
      return { integration: await view(scope, integration), token };
    },

    async update(scope: TenantScope, id: string, raw: unknown): Promise<{ integration: IntegrationView; changed: string[] }> {
      const input = UpdateIntegrationSchema.parse(raw);
      const current = await loadEditable(scope, id);
      const def = CONNECTORS[current.kind as ConnectorKind];
      const patch: Parameters<IntegrationStore['updateIntegration']>[2] = {};
      const changed: string[] = [];
      if (input.name !== undefined && input.name !== current.name) {
        patch.name = input.name;
        changed.push('name');
      }
      if (input.expectedCadenceSeconds !== undefined && input.expectedCadenceSeconds !== current.expectedCadenceSeconds) {
        patch.expectedCadenceSeconds = input.expectedCadenceSeconds;
        changed.push('expectedCadenceSeconds');
      }
      if (input.config !== undefined) {
        patch.config = def.config.parse({ ...current.config, ...input.config });
        changed.push('config');
      }
      if (input.enabled !== undefined) {
        const next: IntegrationStatus = input.enabled ? (current.lastReceivedAt ? 'ok' : 'pending') : 'disabled';
        const wasEnabled = current.status !== 'disabled';
        if (wasEnabled !== input.enabled) {
          patch.status = next;
          changed.push(input.enabled ? 'enabled' : 'disabled');
        }
      }
      if (changed.length === 0) return { integration: await view(scope, current), changed };
      const updated = await store.updateIntegration(scope.tenantId, id, patch, isoNow());
      if (!updated) throw notFound();
      return { integration: await view(scope, updated), changed };
    },

    /** Replaces the inbound token. The old one stops working at once; the new one is returned ONCE. */
    async rotateToken(scope: TenantScope, id: string): Promise<{ integration: IntegrationView; token: string }> {
      const current = await loadEditable(scope, id);
      if (CONNECTORS[current.kind as ConnectorKind].secret !== 'inbound-token') {
        throw new IntegrationProblem('This integration has no inbound token', 409, 'no-inbound-token');
      }
      const token = generateInboundToken();
      const updated = await store.updateIntegration(scope.tenantId, id, { secretRef: hashInboundToken(token) }, isoNow());
      if (!updated) throw notFound();
      return { integration: await view(scope, updated), token };
    },

    async remove(scope: TenantScope, id: string): Promise<{ integration: Integration; releasedSensorIds: string[] }> {
      const current = await loadEditable(scope, id);
      const releasedSensorIds = await releaseGenerated(await store.listPoints(scope.tenantId, id));
      if (!(await store.deleteIntegration(scope.tenantId, id))) throw notFound();
      return { integration: current, releasedSensorIds };
    },

    async points(scope: TenantScope, id: string): Promise<{ integration: IntegrationView; points: PointRecord[] }> {
      const integration = await load(scope, id);
      return { integration: await view(scope, integration), points: await store.listPoints(scope.tenantId, id) };
    },

    /**
     * Maps a point to a twin sensor (or, with `sensorId: null`, removes the
     * mapping). The newest value already seen is written at once, so a point
     * that was waiting unmapped is not lost.
     */
    async mapPoint(scope: TenantScope, id: string, raw: unknown, by: string): Promise<{ point: PointRecord; previousSensorId: string | null; backfilled: boolean }> {
      const input = MapPointSchema.parse(raw);
      const integration = await loadInbound(scope, id);
      const existing = (await store.getPoints(id, [input.pointKey]))[0] ?? null;
      const previousSensorId = existing?.sensorId ?? null;

      if (input.sensorId === null) {
        if (!existing) throw new IntegrationProblem('Point not found', 404, 'point-not-found');
        const point = await store.setMapping(scope.tenantId, id, input.pointKey, null, by, isoNow());
        if (!point) throw notFound();
        await releaseGenerated([existing]);
        return { point, previousSensorId, backfilled: false };
      }

      if (!integration.buildingId) throw new IntegrationProblem('The integration is not attached to a building', 409, 'building-required');
      const building = await deps.getBuilding(integration.buildingId);
      const sensor = building ? findSensor(building, input.sensorId) : null;
      if (!sensor) throw new IntegrationProblem('That sensor is not part of this integration\'s building', 400, 'sensor-not-found');
      const taken = await store.findPointBySensor(input.sensorId);
      if (taken && !(taken.integrationId === id && taken.pointKey === input.pointKey)) {
        // Never name a point of another tenant.
        const which = taken.tenantId === scope.tenantId ? ` (${taken.pointKey})` : '';
        throw new IntegrationProblem(`"${sensor.name}" is already fed by another point${which}`, 409, 'sensor-taken');
      }
      if (input.conversion && input.conversion !== CUSTOM_CONVERSION && !conversionById(input.conversion)) {
        throw new IntegrationProblem('Unknown unit conversion', 400, 'bad-conversion');
      }
      const conv = resolveConversion(input.conversion, input);
      if (conv.scale === 0) throw new IntegrationProblem('A conversion scale of 0 would make every reading the same', 400, 'bad-conversion');

      const at = isoNow();
      const point = await store
        .setMapping(scope.tenantId, id, input.pointKey, { sensorId: sensor.id, buildingId: integration.buildingId, ...conv, unit: sensor.unit }, by, at)
        .catch((err: unknown) => {
          // Two administrators mapping the same sensor at once: the database's unique index decides.
          if ((err as { code?: unknown })?.code === '23505') throw new IntegrationProblem(`"${sensor.name}" is already fed by another point`, 409, 'sensor-taken');
          throw err;
        });
      if (!point) throw notFound();
      if (previousSensorId && previousSensorId !== sensor.id && existing) await releaseGenerated([existing]);

      let backfilled = false;
      if (point.lastTime && point.lastValue !== null) {
        await store.commitDelivery({
          integrationId: id,
          tenantId: scope.tenantId,
          at,
          readings: [{
            sensorId: sensor.id,
            time: point.lastTime,
            value: convertValue(point.lastValue, point.scale, point.shift),
            unit: sensor.unit,
            quality: point.generated ? SIMULATED_QUALITY : 'good',
          }],
          seen: [],
          counters: { messages: 0, readings: 0, rejected: 0 },
          received: false,
        });
        backfilled = true;
      }
      return { point, previousSensorId, backfilled };
    },

    /**
     * "Send test message": a sample delivery through the real endpoint logic
     * as a DRY RUN — decoded, mapped and converted, nothing stored. For a
     * public feed: read the source now.
     */
    async sendTest(scope: TenantScope, id: string): Promise<TestResult> {
      const integration = await load(scope, id);
      if (integration.kind === 'public-feed') {
        return deps.testFeed ? deps.testFeed(integration) : { ok: false, detail: 'This server cannot read the feed' };
      }
      if (!(integration.kind in INBOUND_HANDLERS)) {
        return { ok: false, detail: `There is no connector for "${connectorFor(integration.kind)?.label ?? integration.kind}" yet — nothing to test.` };
      }
      const now = clock();
      const appId = typeof integration.config.applicationId === 'string' && integration.config.applicationId ? integration.config.applicationId : DEMO_APPLICATION_ID;
      const gatewayId = typeof integration.config.gatewayId === 'string' && integration.config.gatewayId ? integration.config.gatewayId : undefined;
      const body = integration.kind === 'lorawan-webhook' ? demoUplink(DEMO_DEVICES[1], now, appId) : demoGatewayBatch(now, gatewayId, 1);
      const outcome = await INBOUND_HANDLERS[integration.kind as InboundKind](store, integration, body, { dryRun: true, generated: true, now });
      const detail =
        `Decoded ${outcome.accepted} value${outcome.accepted === 1 ? '' : 's'} from ${outcome.device ?? 'the sample'}: ` +
        `${outcome.mapped} mapped to a sensor, ${outcome.unmapped} not mapped` +
        `${outcome.rejected.length ? `, ${outcome.rejected.length} rejected` : ''}. Dry run — nothing was stored.`;
      return { ok: outcome.rejected.length === 0, detail, outcome };
    },

    /**
     * Demo only: generated uplinks / batches for made-up devices, through the
     * real endpoint logic. They are marked simulated, so their points and
     * readings are labelled test data.
     */
    async simulate(scope: TenantScope, id: string): Promise<SimulationResult> {
      const integration = await loadInbound(scope, id);
      if (integration.status === 'disabled') throw new IntegrationProblem('Enable the integration before sending traffic to it', 409, 'integration-disabled');
      const now = clock();
      const appId = typeof integration.config.applicationId === 'string' && integration.config.applicationId ? integration.config.applicationId : DEMO_APPLICATION_ID;
      const gatewayId = typeof integration.config.gatewayId === 'string' && integration.config.gatewayId ? integration.config.gatewayId : undefined;
      const bodies: unknown[] = integration.kind === 'lorawan-webhook' ? demoUplinks(now, appId) : [demoGatewayBatch(now, gatewayId)];
      const handler = INBOUND_HANDLERS[integration.kind];
      const outcomes = await Promise.all(bodies.map((body) => handler(store, integration, body, { generated: true, now })));
      const keys = new Set<string>();
      for (const o of outcomes) for (const r of o.unmappedPoints) keys.add(r);
      const sum = (pick: (o: InboundOutcome) => number) => outcomes.reduce((n, o) => n + pick(o), 0);
      return {
        messages: outcomes.length,
        written: sum((o) => o.written),
        duplicates: sum((o) => o.duplicates),
        unmapped: sum((o) => o.unmapped),
        points: (await store.getPoints(id)).length,
        devices: integration.kind === 'lorawan-webhook' ? DEMO_DEVICES.map((d) => d.label) : ['Demo gateway'],
      };
    },

    /** Removes everything generated traffic left behind: the generated points, their test readings, and their hold on sensors. */
    async clearTestData(scope: TenantScope, id: string): Promise<{ points: number; releasedSensorIds: string[] }> {
      await loadInbound(scope, id);
      const generated = (await store.listPoints(scope.tenantId, id)).filter((p) => p.generated);
      const releasedSensorIds = await releaseGenerated(generated);
      await store.deletePoints(scope.tenantId, id, generated.map((p) => p.pointKey));
      return { points: generated.length, releasedSensorIds };
    },
  };
}

export type IntegrationRegistry = ReturnType<typeof createIntegrationRegistry>;
