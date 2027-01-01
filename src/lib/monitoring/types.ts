/**
 * Monitoring contract — shared by the detection engine, the API routes, the UI
 * and the tests. See docs/MONITORING_SCENARIOS.md for the behaviour it encodes.
 */
import type { SensorType } from '@/types';
import type { SensorFreshnessEntry } from '@/lib/integrations/sensorFreshness';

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
  /**
   * How to present it. `limit` (default): a fixed alarm limit — draw a line.
   * `baseline`: the rule compares against the same time yesterday — `value` is the
   * alarm level right now and `expected` the baseline; draw yesterday's trace, not a flat line.
   * `stuck`: the value has stopped changing — there is no level to draw.
   */
  kind?: 'limit' | 'baseline' | 'stuck';
  expected?: number;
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
  /** Predictive faults: when the drift visibly began (earlier than the rule firing at `startedAt`). */
  onsetAt?: string;
  /**
   * Set when an alert was resolved while its fault is still present: the time at
   * which it will be re-raised automatically (reopened) if the fault persists.
   */
  reraiseAt?: string;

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
  /** Open alerts whose fault is still present, by severity. */
  activeCritical?: number;
  activeWarning?: number;
  /** Open alerts whose fault has returned to normal and only await an operator's resolve. */
  awaitingResolve?: number;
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
  /** Latest reading of every sensor (null = offline), for at-a-glance lists. */
  latestValues?: Record<string, number | null>;
  /** Sensors whose readings are real (fed in by the building). Every other sensor is generated test data. */
  realSensorIds?: string[];
  /**
   * Sensors fed by generated device traffic (Admin → Integrations → "Simulate device traffic"): they read
   * stored readings like a fed sensor, but the values are test data — they are not in `realSensorIds`.
   */
  testSensorIds?: string[];
  /** When the last reading arrived and how often one is expected — for sensors on stored readings, and for a generated sensor that is not reporting (simulated offline). */
  sensorFreshness?: Record<string, SensorFreshnessEntry>;
  /**
   * Set when the alert registry / operator history could not be read or written:
   * the alerts are live detection only (no acknowledgements, notes or history,
   * and ids of long-running faults may not be stable). Show it to the operator.
   */
  degraded?: string;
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

/**
 * How a simulated fault changes a point's readings — the ten behaviours of
 * docs/MONITORING_SCENARIOS.md §4. A scenario is one behaviour on one point of
 * one building; the ten scenarios of 2200 Westlake are named after theirs.
 */
export const FAULT_BEHAVIOURS = [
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
export type FaultBehaviour = (typeof FAULT_BEHAVIOURS)[number];

/** Scenarios of the other buildings: the same behaviours on their own points. */
export const NEWMARK_SCENARIO_IDS = [
  'nmk-store-overheat',
  'nmk-freezer-warming',
  'nmk-water-leak',
  'nmk-panel-overload',
  'nmk-power-loss',
  'nmk-sensor-offline',
  'nmk-sprinkler-flow',
  'nmk-elevator-stopped',
  'nmk-gas-leak',
] as const;

export const SCENARIO_IDS = [...FAULT_BEHAVIOURS, ...NEWMARK_SCENARIO_IDS] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

export interface ScenarioDefinition {
  id: ScenarioId;
  /** What the fault does to the readings. */
  behaviour: FaultBehaviour;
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
/**
 * Run ids of earlier simulation runs in this browser (comma-separated, newest
 * last, at most 40). Their RESOLVED alerts stay visible as history after a
 * scenario is restarted or the simulator is reset; unresolved ones do not.
 */
export const SIM_HISTORY_COOKIE = 'dt_sim_hist';
