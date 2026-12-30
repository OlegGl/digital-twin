/**
 * Monitoring contract — shared by the detection engine, the API routes, the UI
 * and the tests. See docs/MONITORING_SCENARIOS.md for the behaviour it encodes.
 */
import type { SensorType } from '@/types';

export type Severity = 'critical' | 'warning' | 'info';

export const FAULT_TYPES = [
  'hvac-zone-temp',
  'refrigeration-loss',
  'chiller-degradation',
  'water-leak',
  'electrical-overload',
  'power-loss',
  'sensor-offline',
  'fire-alarm',
  'elevator-fault',
  'gas-leak',
] as const;
export type FaultType = (typeof FAULT_TYPES)[number];

/** Is the fault condition still present in the telemetry? */
export type AlertCondition = 'active' | 'cleared';
/** Where the alert is in the operator workflow. */
export type AlertWorkflow = 'new' | 'acknowledged' | 'resolved';

export type AlertActionType = 'acknowledge' | 'note' | 'resolve' | 'reopen';

export interface AlertAction {
  id: string;
  alertId: string;
  action: AlertActionType;
  actor: string;
  note?: string;
  createdAt: string; // ISO
}

export interface AlertThreshold {
  value: number;
  direction: 'above' | 'below';
  label: string; // e.g. "High limit 80 °F"
}

export interface AlertPrediction {
  breachAt: string; // ISO — when the value is projected to cross `threshold`
  threshold: number;
  label: string; // e.g. "Projected to exceed 48 °F in 3 h 20 min"
}

export interface RunbookStep {
  id: string;
  text: string;
}

export interface Alert {
  /** Stable for one fault episode: `${faultType}:${sensorId}:${startedAt}` */
  id: string;
  buildingId: string;
  faultType: FaultType;
  severity: Severity;
  condition: AlertCondition;
  workflow: AlertWorkflow;

  title: string; // short, e.g. "Walk-In Freezer warming — refrigeration loss"
  summary: string; // one sentence an operator can act on

  sensorId: string;
  sensorName: string;
  sensorType: SensorType;
  unit: string;
  floorId: string;
  floorName: string;
  structureId?: string;
  structureName?: string;

  startedAt: string; // ISO — first sample of the fault episode
  detectedAt: string; // ISO — first sample at which the rule fired
  clearedAt?: string; // ISO — first normal sample after the episode (condition === 'cleared')

  currentValue: number | null; // latest sample, null when the sensor is offline
  threshold?: AlertThreshold;
  prediction?: AlertPrediction;

  evidence: string[]; // what the engine saw, in plain language with numbers
  impact: string; // who / what is affected
  runbook: RunbookStep[]; // ordered first-response steps
  relatedSensorIds: string[]; // other points worth checking (same floor / upstream)
  relatedNodeIds: string[]; // MEP equipment upstream of the sensor

  actions: AlertAction[]; // operator history, oldest first
}

export interface AlertSummary {
  critical: number; // open (not resolved) critical alerts
  warning: number;
  info: number;
  open: number; // workflow !== 'resolved'
  unacknowledged: number; // workflow === 'new'
  sensorsTotal: number;
  sensorsOffline: number;
}

/** GET /api/alerts?buildingId=… */
export interface AlertsResponse {
  buildingId: string;
  generatedAt: string;
  alerts: Alert[]; // open first (critical → warning → info, newest first), then resolved
  summary: AlertSummary;
  /** Computed live status for sensors that are not normal. */
  sensorStatus: Record<string, 'warning' | 'alert'>;
  /** Worst open severity per structure id (only structures with open alerts). */
  structureStatus: Record<string, Severity>;
}

/** POST /api/alerts/actions */
export interface AlertActionRequest {
  buildingId: string;
  alertId: string;
  action: AlertActionType;
  actor: string;
  note?: string; // required for 'note' and 'resolve'
}

// ─── Simulation (synthetic faults) ───────────────────────────────────────────

export const SCENARIO_IDS = [
  'hvac-zone-overheat',
  'refrigeration-loss',
  'chiller-degradation',
  'water-leak',
  'electrical-overload',
  'power-loss',
  'sensor-offline',
  'fire-alarm',
  'elevator-entrapment',
  'gas-leak',
] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

export interface ScenarioDefinition {
  id: ScenarioId;
  name: string;
  description: string;
  buildingId: string;
  sensorId: string;
  faultType: FaultType;
  /** Severity the alert must have immediately after the scenario is started. */
  expectedSeverity: Severity;
  /** The fault is injected as if it began this many minutes before "start". */
  backdateMinutes: number;
}

/** One running (or finished) scenario. Times are epoch milliseconds. */
export interface ScenarioRun {
  startedAt: number; // fault onset (already backdated)
  endedAt?: number; // fault repaired — telemetry returns to normal from here
  /**
   * Unique per start. Operator actions on alerts raised by a simulated fault are
   * scoped to this id, so two people (or two test runs) simulating the same
   * scenario never share acknowledgements or history.
   */
  runId?: string;
}

/** Simulation state, carried in the `dt_sim` cookie as URL-encoded JSON. */
export type SimulationState = Partial<Record<ScenarioId, ScenarioRun>>;

export const SIM_COOKIE = 'dt_sim';
