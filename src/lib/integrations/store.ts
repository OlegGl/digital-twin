/**
 * What the integration registry and the ingest path need from storage.
 * Implemented by Postgres (`pgStore.ts`) and in memory (`memoryStore.ts`, tests).
 */
import type { Integration, IntegrationError, IntegrationStatus } from '@/lib/platform';

/** Readings written from generated (simulated) device traffic carry this quality, so they can be told apart and removed. */
export const SIMULATED_QUALITY = 'simulated';

/** One incoming device / point name of an integration, and what it is mapped to. */
export interface PointRecord {
  integrationId: string;
  tenantId: string;
  /** LoRaWAN: `<DevEUI>:<payload field>`; gateway: the point name as the gateway sends it. */
  pointKey: string;
  device: string;
  field: string;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  /** Sample time of the newest value seen. */
  lastTime: string | null;
  /** The newest raw value (before conversion). */
  lastValue: number | null;
  lastUnit: string | null;
  messageCount: number;
  /** True once the point has received generated (simulated) traffic. Sticky: its sensor shows as test data. */
  generated: boolean;
  /** The twin sensor this point feeds; null = unmapped. */
  sensorId: string | null;
  buildingId: string | null;
  conversion: string | null;
  scale: number;
  shift: number;
  /** Unit written with the readings (the sensor's unit). */
  unit: string | null;
  mappedAt: string | null;
  mappedBy: string | null;
}

export interface PointMapping {
  sensorId: string;
  buildingId: string;
  conversion: string;
  scale: number;
  shift: number;
  unit: string | null;
}

export interface SeenPoint {
  pointKey: string;
  device: string;
  field: string;
  /** Sample time of the newest value in this delivery. */
  time: string;
  value: number;
  unit: string | null;
  /** Samples of this point in the delivery. */
  count: number;
  generated: boolean;
}

export interface Reading {
  sensorId: string;
  time: string;
  value: number;
  unit: string;
  quality: string;
}

export interface Delivery {
  integrationId: string;
  tenantId: string;
  /** When the delivery arrived (ISO). */
  at: string;
  readings: Reading[];
  seen: SeenPoint[];
  counters: { messages: number; readings: number; rejected: number };
  /** False for a backfill that is not a message from the source (mapping a point). */
  received: boolean;
}

export interface IntegrationPatch {
  name?: string;
  status?: IntegrationStatus;
  expectedCadenceSeconds?: number | null;
  config?: Record<string, unknown>;
  secretRef?: string | null;
  buildingId?: string | null;
}

export interface PointCounts {
  mapped: number;
  unmapped: number;
  /** Points that have received generated traffic. */
  generated: number;
}

export interface MessageCounts {
  lastHour: number;
  lastDay: number;
}

export interface IntegrationStore {
  listIntegrations(tenantId: string): Promise<Integration[]>;
  getIntegration(tenantId: string, id: string): Promise<Integration | null>;
  /** The machine path (ingest): by id alone — the tenant comes from the row, the caller proves itself with the token. */
  findIntegration(id: string): Promise<Integration | null>;
  insertIntegration(integration: Integration): Promise<void>;
  updateIntegration(tenantId: string, id: string, patch: IntegrationPatch, now: string): Promise<Integration | null>;
  /** Removes the integration with its points and counters. */
  deleteIntegration(tenantId: string, id: string): Promise<boolean>;

  /** Points of one integration, optionally only the given keys (ingest looks up just what a delivery carries). */
  getPoints(integrationId: string, keys?: string[]): Promise<PointRecord[]>;
  listPoints(tenantId: string, integrationId: string): Promise<PointRecord[]>;
  findPointBySensor(sensorId: string): Promise<PointRecord | null>;
  /** Sets or clears (null) the mapping of a point; creates the point when it has not been seen yet. */
  setMapping(tenantId: string, integrationId: string, pointKey: string, mapping: PointMapping | null, by: string, now: string): Promise<PointRecord | null>;
  deletePoints(tenantId: string, integrationId: string, keys: string[]): Promise<void>;
  pointCounts(tenantId: string): Promise<Record<string, PointCounts>>;
  messageCounts(tenantId: string, now: number): Promise<Record<string, MessageCounts>>;
  /** Sensors of a building fed by points that received generated traffic. */
  generatedSensorIds(buildingId: string): Promise<string[]>;

  /**
   * One delivery: readings (a reading already stored for the same sensor and
   * time is skipped), seen points, counters and the integration's
   * last-received time — together. Returns how many readings were new.
   */
  commitDelivery(delivery: Delivery): Promise<{ inserted: number }>;
  /** Result of reading a polled source: success sets last-received and clears the error; failure records it. */
  noteResult(id: string, at: string, error: IntegrationError | null): Promise<void>;
  /** Removes generated readings of the given sensors, and forgets sensors left with no readings at all. */
  purgeSimulated(sensorIds: string[]): Promise<void>;
}

export const emptyPoint = (integrationId: string, tenantId: string, pointKey: string): PointRecord => ({
  integrationId,
  tenantId,
  pointKey,
  device: '',
  field: '',
  firstSeenAt: null,
  lastSeenAt: null,
  lastTime: null,
  lastValue: null,
  lastUnit: null,
  messageCount: 0,
  generated: false,
  sensorId: null,
  buildingId: null,
  conversion: null,
  scale: 1,
  shift: 0,
  unit: null,
  mappedAt: null,
  mappedBy: null,
});
