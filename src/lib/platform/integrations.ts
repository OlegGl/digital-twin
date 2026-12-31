/**
 * Integration: one connection to an outside system — a data source we read
 * from or a system we write to. Contract only — team B owns the behaviour
 * (src/lib/integrations).
 */
import { z } from 'zod';
import type { Freshness } from './freshness';
import type { ValueOrigin } from './origin';

const Iso = z.string().datetime({ offset: true });

/** Known kinds; the list is open — a new connector adds its own kind string. */
export const INTEGRATION_KINDS = [
  'ingest-push', // sensors / gateways posting to /api/ingest (LoRaWAN, edge gateway)
  'bms', // building management system (BACnet / Modbus via a gateway)
  'weather',
  'utility-tariff',
  'grid-carbon',
  'public-dataset',
  'maintenance', // outgoing: work order system
] as const;
export const IntegrationKindSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number] | (string & {});

export const IntegrationDirectionSchema = z.enum(['read', 'write']);
export type IntegrationDirection = z.infer<typeof IntegrationDirectionSchema>;

/**
 * ok       — delivering as expected
 * degraded — delivering, but late or with errors
 * error    — the last attempt failed
 * disabled — switched off by an administrator
 * pending  — configured, nothing received yet
 */
export const INTEGRATION_STATUSES = ['ok', 'degraded', 'error', 'disabled', 'pending'] as const;
export const IntegrationStatusSchema = z.enum(INTEGRATION_STATUSES);
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

export const IntegrationErrorSchema = z.object({
  message: z.string(),
  at: Iso,
  /** A short machine code when there is one (HTTP status, "timeout", …). */
  code: z.string().nullable().optional(),
});
export type IntegrationError = z.infer<typeof IntegrationErrorSchema>;

/**
 * The stored record. `secretRef` NAMES where the credential is kept (e.g.
 * "env:WEATHER_API_KEY" or, later, a secret manager path); the credential
 * itself is never stored in this row and never returned by an API.
 */
export const IntegrationSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  /** null = serves every building of the tenant. */
  buildingId: z.string().nullable(),
  kind: IntegrationKindSchema,
  name: z.string().min(1),
  direction: IntegrationDirectionSchema,
  status: IntegrationStatusSchema,
  /** How often data is expected, in seconds; null for on-demand or write-only connections. */
  expectedCadenceSeconds: z.number().positive().nullable(),
  lastReceivedAt: Iso.nullable(),
  lastError: IntegrationErrorSchema.nullable(),
  /** Non-secret settings: URLs, ids, the point mapping. */
  config: z.record(z.string(), z.unknown()).default({}),
  secretRef: z.string().nullable(),
  createdAt: Iso,
  updatedAt: Iso,
});
export type Integration = z.infer<typeof IntegrationSchema>;

/** The shape API responses use: the secret reference is replaced by a yes/no. */
export const PublicIntegrationSchema = IntegrationSchema.omit({ secretRef: true }).extend({ hasSecret: z.boolean() });
export type PublicIntegration = z.infer<typeof PublicIntegrationSchema>;

/** Strips the secret reference. Use this for EVERY response that includes an integration. */
export function toPublicIntegration(integration: Integration): PublicIntegration {
  const { secretRef, ...rest } = integration;
  return { ...rest, hasSecret: !!secretRef };
}

/** The freshness of everything an integration delivers. */
export function integrationFreshness(
  integration: Pick<Integration, 'lastReceivedAt' | 'expectedCadenceSeconds'>,
  origin: ValueOrigin = 'real',
): Freshness {
  return { observedAt: integration.lastReceivedAt, expectedCadenceSeconds: integration.expectedCadenceSeconds, origin };
}
