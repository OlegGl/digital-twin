/**
 * The alert registry and operator-action store, as an interface. Pure types —
 * the Postgres implementation is `pgStore.ts`, tests use `memoryStore.ts`.
 *
 * See docs/MONITORING_SCENARIOS.md §2 "Alert registry (durability)".
 */
import type { StoredAction } from './assemble';
import type { Alert, AlertActionType, AlertCondition, AlertWorkflow, FaultType, Severity } from './types';

/** One recorded alert: the source of truth for its identity and retention. */
export interface AlertRecord {
  id: string;
  buildingId: string;
  /** '' for alerts from real telemetry, else the scenario run that raised it (scope.ts). */
  scope: string;
  sensorId: string;
  faultType: FaultType;
  severity: Severity;
  condition: AlertCondition;
  workflow: AlertWorkflow;
  startedAt: string;
  detectedAt: string;
  clearedAt?: string;
  /** The alert as last evaluated (no actions). The only stored copy — one per alert. */
  snapshot: Alert;
  /** Pre-episode daily baseline pattern (288 five-minute slots), for sensors whose rules use a baseline. */
  baseline?: Array<number | null>;
  /** Highest / lowest value seen during the episode (kept so a peak never shrinks once the samples are gone). */
  peak?: number;
  trough?: number;
  firstSeen: string;
  updatedAt: string;
}

export interface StoreState {
  records: AlertRecord[];
  actions: StoredAction[];
}

export interface NewAction {
  buildingId: string;
  scope: string;
  alertId: string;
  action: AlertActionType;
  actor: string;
  /** The signed-in user who did it (`User.id`), beside the name they typed; absent for the system and for callers without a session. */
  actorUserId?: string | null;
  note?: string;
  /** Workflow of the alert after this action (kept on the record). */
  workflow: AlertWorkflow;
}

export interface MonitoringStore {
  /** Records and their actions for a building, restricted to the given scopes — one read. */
  load(buildingId: string, scopes: string[]): Promise<StoreState>;
  /** Insert or update records (keyed by building, scope and id). */
  saveRecords(records: AlertRecord[]): Promise<void>;
  /** Append an operator action and set the record's workflow. */
  addAction(action: NewAction): Promise<StoredAction>;
  /**
   * The same, unless the alert already has an action later than `since` —
   * then nothing is written and the result is `null`. Decided by the store in
   * one step, so concurrent callers cannot both write.
   */
  addActionUnlessActedSince?(action: NewAction, since: string): Promise<StoredAction | null>;
  /** Delete simulated (scope ≠ '') records and actions not touched since `before`. */
  purgeSimulated(before: Date): Promise<void>;
}

/** At most this many operator actions are kept per alert. */
export const MAX_ACTIONS_PER_ALERT = 200;
/** Simulated records and their actions are deleted after this long. */
export const SIMULATED_RETENTION_MS = 7 * 24 * 3_600_000;
/** Resolved alerts returned as history. */
export const HISTORY_LIMIT = 50;
