/**
 * Early warnings — the contract shared by the predictor, the API and the UI.
 * See README "Early warnings".
 */
import type { SensorType } from '@/types';

/** How a point is moving away from what it is expected to read. */
export type PredictionKind = 'drifting-up' | 'drifting-down' | 'off-expected';
export type Confidence = 'low' | 'medium' | 'high';

/** Where the expected value comes from. */
export type ExpectedBasis =
  /** Generated sensor: its fault-free profile (the generator without noise or simulated faults). */
  | 'profile'
  /** Real sensor: derived from that sensor's own earlier readings. */
  | 'history';

export interface PredictionLimit {
  value: number;
  direction: 'above' | 'below';
  /** e.g. "High limit 48 °F" */
  label: string;
}

/** One early warning: a point that is not in alarm but is moving away from its expected value. */
export interface Prediction {
  sensorId: string;
  sensorName: string;
  sensorType: SensorType;
  unit: string;
  floorId: string;
  floorName: string;
  structureId?: string;
  structureName?: string;

  kind: PredictionKind;
  /** Latest reading on the 5-minute grid and what it was expected to be. */
  actual: number;
  expected: number;
  /** The normal-variation band around the expected value at that moment. */
  band: { low: number; high: number };
  /** actual − expected. */
  residual: number;
  /** Robust (Theil–Sen) trend of the residual, units per hour. 0 for `off-expected`. */
  slopePerHour: number;

  /** The alarm limit the point is heading for (drifting) or nearest to on that side (off-expected). */
  limit?: PredictionLimit;
  /** Hours from `generatedAt` until the limit is crossed, with a range. Only when it is drifting towards a limit. */
  etaHours?: number;
  /** [soonest, latest]; `null` latest = not within twice the look-ahead horizon. */
  etaRangeHours?: [number, number | null];
  /** ISO time of the projected crossing (`generatedAt` + `etaHours`). */
  breachAt?: string;

  /** ISO time the deviation began. */
  startedAt: string;
  confidence: Confidence;
  /** Why this confidence, in plain language. */
  reason: string;
  /** The whole warning as one sentence. */
  summary: string;

  /** Whether the readings behind this warning are real or generated test data. */
  origin: 'real' | 'test';
  expectedBasis: ExpectedBasis;
  /** How the expected value was obtained, for the origin mark's detail text. */
  expectedDetail: string;
}

/** GET /api/predictions?buildingId=… */
export interface PredictionsResponse {
  buildingId: string;
  generatedAt: string;
  /** Soonest projected limit crossing first, then the largest deviations. */
  predictions: Prediction[];
  /** Points that were checked (analog points that are reporting and have no alert). */
  evaluated: number;
  /** Advisory only: predictions never create, change or resolve alerts. */
  advisory: true;
}

export interface ExpectedSeriesPoint {
  timestamp: string;
  expected: number;
  low: number;
  high: number;
}

/** GET /api/predictions/expected?buildingId=…&sensorId=…&from=…&to=… */
export interface ExpectedSeriesResponse {
  buildingId: string;
  sensorId: string;
  /** `null` when no expected value can be given (e.g. a real sensor without enough history). */
  basis: ExpectedBasis | null;
  origin: 'real' | 'test';
  detail: string;
  points: ExpectedSeriesPoint[];
  /** The early warning on this point, if there is one. */
  prediction?: Prediction;
  /** The projected path from the latest reading towards the limit (drifting points only). */
  projection?: Array<{ timestamp: string; value: number }>;
}
