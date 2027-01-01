/**
 * Connector definitions: what each kind of integration is, which way data
 * flows, how often it is expected to deliver and what it can be configured
 * with. Pure — safe in client components.
 */
import { z } from 'zod';
import type { IntegrationDirection } from '@/lib/platform';

export const CONNECTOR_KINDS = ['lorawan-webhook', 'edge-gateway', 'public-feed', 'utility', 'maintenance'] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

/** The public sources of `src/lib/realworld/sources.ts`. */
export const FEED_SOURCES = ['weather', 'incidents', 'outages', 'earthquakes', 'energy', 'permits'] as const;
export type FeedSource = (typeof FEED_SOURCES)[number];

export type SecretMode =
  /** We generate a token the outside system presents to us; only its salted hash is stored. */
  | 'inbound-token'
  /** A credential we present to the outside system; stored encrypted, or as a reference to an environment variable. */
  | 'outbound-credential'
  | 'none';

export interface ConnectorDefinition {
  kind: ConnectorKind;
  label: string;
  description: string;
  direction: IntegrationDirection;
  /** How the data reaches us. */
  transport: 'push' | 'poll' | 'outbound';
  /** Default expected interval between deliveries, in seconds. */
  defaultCadenceSeconds: number | null;
  secret: SecretMode;
  /** Whether an administrator can add one from the Integrations screen. */
  creatable: boolean;
  /** Path of the endpoint the outside system posts to (`{id}` = integration id). */
  ingestPath?: string;
  config: z.ZodType<Record<string, unknown>>;
  /** The settings shown in the "add integration" form. */
  fields: Array<{ key: string; label: string; placeholder?: string; help?: string; options?: string[] }>;
}

const optionalText = z
  .string()
  .trim()
  .max(200)
  .optional()
  .transform((v) => (v ? v : undefined));

const LorawanConfig = z
  .object({
    /** The network server that forwards uplinks. Only The Things Stack v3's webhook format is implemented. */
    networkServer: z.enum(['the-things-stack']).default('the-things-stack'),
    /** When set, uplinks of any other application are refused. */
    applicationId: optionalText,
  })
  .strip();

const GatewayConfig = z
  .object({
    /** When set, batches from any other gateway id are refused. */
    gatewayId: optionalText,
    protocol: z.enum(['bacnet', 'modbus', 'mixed']).default('mixed'),
  })
  .strip();

const FeedConfig = z
  .object({
    source: z.enum(FEED_SOURCES),
    publisher: z.string().max(200).optional(),
    url: z.string().max(500).optional(),
  })
  .strip();

const UtilityConfig = z
  .object({
    provider: z.string().trim().min(1).max(120),
    accountRef: optionalText,
    endpoint: z
      .string()
      .trim()
      .max(500)
      .optional()
      .transform((v) => (v ? v : undefined))
      .refine((v) => !v || /^https:\/\//i.test(v), 'The endpoint must be an https:// address'),
  })
  .strip();

const AnyConfig = z.record(z.string(), z.unknown());

export const CONNECTORS: Record<ConnectorKind, ConnectorDefinition> = {
  'lorawan-webhook': {
    kind: 'lorawan-webhook',
    label: 'LoRaWAN sensors',
    description: 'Wireless sensors. The network server forwards every uplink to the twin over HTTPS.',
    direction: 'read',
    transport: 'push',
    defaultCadenceSeconds: 15 * 60,
    secret: 'inbound-token',
    creatable: true,
    ingestPath: '/api/ingest/lorawan/{id}',
    config: LorawanConfig,
    fields: [
      { key: 'applicationId', label: 'Application id (optional)', placeholder: 'westlake-sensors', help: 'Uplinks from any other application are refused.' },
    ],
  },
  'edge-gateway': {
    kind: 'edge-gateway',
    label: 'Edge gateway (building systems)',
    description: 'A gateway in the building reads the existing BACnet / Modbus points and posts them in batches.',
    direction: 'read',
    transport: 'push',
    defaultCadenceSeconds: 5 * 60,
    secret: 'inbound-token',
    creatable: true,
    ingestPath: '/api/ingest/gateway/{id}',
    config: GatewayConfig,
    fields: [
      { key: 'gatewayId', label: 'Gateway id (optional)', placeholder: 'gw-westlake-01', help: 'Batches from any other gateway are refused.' },
      { key: 'protocol', label: 'Protocol', options: ['mixed', 'bacnet', 'modbus'] },
    ],
  },
  'public-feed': {
    kind: 'public-feed',
    label: 'Public feed',
    description: 'A public source read by the twin: weather, grid outages, fire dispatch, earthquakes, reported energy, permits.',
    direction: 'read',
    transport: 'poll',
    defaultCadenceSeconds: 5 * 60,
    secret: 'none',
    creatable: false,
    config: FeedConfig,
    fields: [],
  },
  utility: {
    kind: 'utility',
    label: 'Utility data',
    description: 'Interval meter data and bills from the utility. Usually delivered once a day.',
    direction: 'read',
    transport: 'poll',
    defaultCadenceSeconds: 24 * 3600,
    secret: 'outbound-credential',
    creatable: true,
    config: UtilityConfig,
    fields: [
      { key: 'provider', label: 'Utility', placeholder: 'Seattle City Light' },
      { key: 'accountRef', label: 'Account reference (optional)', placeholder: 'meter or account number' },
      { key: 'endpoint', label: 'Data endpoint (optional)', placeholder: 'https://…' },
    ],
  },
  maintenance: {
    kind: 'maintenance',
    label: 'Maintenance system',
    description: 'The work order system technicians use. Managed from the incidents and work order screens.',
    direction: 'write',
    transport: 'outbound',
    defaultCadenceSeconds: null,
    secret: 'outbound-credential',
    creatable: false,
    config: AnyConfig,
    fields: [],
  },
};

export function isConnectorKind(kind: string): kind is ConnectorKind {
  return (CONNECTOR_KINDS as readonly string[]).includes(kind);
}

/** The definition of a kind; an unknown kind (another team's connector) is listed read-only. */
export function connectorFor(kind: string): ConnectorDefinition | null {
  return isConnectorKind(kind) ? CONNECTORS[kind] : null;
}

/** What the client needs of a definition (the zod schema stays on the server). */
export type ConnectorInfo = Omit<ConnectorDefinition, 'config'>;
export function connectorInfo(def: ConnectorDefinition): ConnectorInfo {
  const { config: _config, ...rest } = def;
  void _config;
  return rest;
}

// ─── the built-in public feeds ───────────────────────────────────────────────

export interface FeedDefinition {
  source: FeedSource;
  name: string;
  /**
   * The integration's expected cadence: how old the twin's copy may get while
   * somebody is looking — twice the source's cache period in `sources.ts`,
   * which leaves room for the page's own polling. There is no background
   * worker: a feed is read on request, and again when its copy is older than this.
   */
  pollSeconds: number;
  /**
   * How often the publisher's own "observed" time is expected to move, for
   * sources that carry one (the weather station reports about hourly).
   */
  observedCadenceSeconds: number | null;
}

export const FEEDS: Record<FeedSource, FeedDefinition> = {
  weather: { source: 'weather', name: 'Weather — National Weather Service', pollSeconds: 600, observedCadenceSeconds: 3600 },
  incidents: { source: 'incidents', name: 'Fire dispatch — Seattle Fire 911', pollSeconds: 600, observedCadenceSeconds: null },
  outages: { source: 'outages', name: 'Grid outages — Seattle City Light', pollSeconds: 600, observedCadenceSeconds: null },
  earthquakes: { source: 'earthquakes', name: 'Earthquakes — U.S. Geological Survey', pollSeconds: 1200, observedCadenceSeconds: null },
  energy: { source: 'energy', name: 'Reported energy — Seattle benchmarking', pollSeconds: 24 * 3600, observedCadenceSeconds: null },
  permits: { source: 'permits', name: 'Permits — Seattle SDCI', pollSeconds: 12 * 3600, observedCadenceSeconds: null },
};

/** Buildings whose public feeds are seeded as integrations of the demo tenant. */
export const FEED_BUILDING_IDS = ['2200-westlake', 'newmark-tower'] as const;

/** The integration id of a building's public feed — stable, so seeding is idempotent. */
export function feedIntegrationId(buildingId: string, source: FeedSource): string {
  return `feed-${buildingId}-${source}`;
}

export function formatCadence(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return 'on demand';
  if (seconds < 90) return `every ${Math.round(seconds)} s`;
  if (seconds < 90 * 60) return `every ${Math.round(seconds / 60)} min`;
  if (seconds < 36 * 3600) return `every ${Math.round((seconds / 3600) * 10) / 10} h`;
  return `every ${Math.round(seconds / 86400)} days`;
}
