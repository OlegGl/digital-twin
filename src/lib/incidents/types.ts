/**
 * Incidents — the shapes shared by the grouping core, the store, the API and
 * the UI. The platform contract (`Incident`, statuses, transitions) is in
 * `src/lib/platform/incidents.ts`; this adds what the feature itself needs.
 */
import type { Incident, IncidentSeverity, IncidentStatus, Money, WorkOrder, WorkOrderFollowUp, WorkOrderPriority, WorkOrderStatus } from '@/lib/platform';
import type { CostEstimate } from '@/lib/costing/types';
import type { AlertCondition, AlertWorkflow, FaultType } from '@/lib/monitoring/types';

/** One alert of an incident, as it was when last seen (alerts leave the monitoring window; the incident keeps this). */
export interface IncidentMember {
  alertId: string;
  sensorId: string;
  sensorName: string;
  sensorType: string;
  unit: string;
  faultType: FaultType;
  severity: IncidentSeverity;
  title: string;
  floorId: string;
  floorName: string;
  structureId?: string;
  structureName?: string;
  /** The equipment the alert points at first (a system node id of the building), if any. */
  equipmentId?: string;
  startedAt: string;
  addedAt: string;
  /** The alert's own monitoring scope ('' or a simulator run id) — where its record and operator actions live. */
  scope?: string;
  /** Whether the fault was present in the readings when last evaluated. */
  condition: AlertCondition;
  clearedAt?: string;
}

export interface IncidentPrediction {
  sensorId: string;
  sensorName: string;
  summary: string;
  startedAt: string;
  breachAt?: string;
  limitLabel?: string;
  confidence: string;
}

export interface IncidentResolution {
  at: string;
  /** 'readings': the alarms cleared; 'verified': a completed work order and readings back in limits; 'manual': a person. */
  how: 'readings' | 'verified' | 'manual';
  text: string;
  by?: string;
}

/** Stored beside the platform columns (`incidents.detail`). */
export interface IncidentDetailData {
  /** 'reactive': opened from alarms. 'proactive': opened by a person from an early warning. */
  kind: 'reactive' | 'proactive';
  primaryAlertId: string | null;
  primaryReason: string;
  members: IncidentMember[];
  /** MEP systems / sensor types involved, e.g. ["ELECTRICAL", "FIRE"]. */
  systemTypes: string[];
  structureIds: string[];
  floorIds: string[];
  /** First-response steps of the probable cause's alert. */
  runbook: string[];
  suggestedAction?: string;
  prediction?: IncidentPrediction;
  titleEdited?: boolean;
  /** When the stored dollar estimate (`Incident.costEstimate`) was last computed. */
  costAt?: string;
  resolution?: IncidentResolution | null;
}

export interface IncidentRecord extends Incident {
  detail: IncidentDetailData;
}

export type IncidentEventType =
  | 'opened'
  | 'alert-added'
  | 'alerts-cleared'
  | 'status'
  | 'note'
  | 'edited'
  | 'dispatched'
  | 'workorder'
  | 'resolved'
  | 'reopened';

export interface IncidentEvent {
  id: string;
  incidentId: string;
  tenantId: string;
  at: string;
  type: IncidentEventType;
  /** Display name of who did it; "system" for the twin itself. */
  actor: string;
  text: string;
}

// ─── API views ───────────────────────────────────────────────────────────────

export interface PlaceName {
  id: string;
  name: string;
}

export interface WorkOrderSummary {
  id: string;
  /** The building the job is at. */
  buildingId: string;
  /**
   * That building's name and address, where the answer is a list across
   * buildings (a technician's jobs): two locations can each have a "Walk-In
   * Freezer", and the title alone does not say where to go.
   */
  location?: { name: string; address: string } | null;
  externalSystem: string;
  /** Human name of the maintenance system, e.g. "Demo Maintenance". */
  systemLabel: string;
  /** True when that system is the built-in stand-in: everything from it is test data. */
  test: boolean;
  externalId: string | null;
  externalUrl: string | null;
  title: string;
  status: WorkOrderStatus;
  priority: WorkOrderPriority;
  assignee: { userId: string | null; name: string } | null;
  eta: string | null;
  labourHours: number | null;
  attachmentCount: number;
  /** Newest last, at most three. */
  latestNotes: Array<{ author: string; body: string; createdAt: string; source: 'twin' | 'external' }>;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  syncedAt: string | null;
  /** "Needs another look": the readings were still out of limits after the fix (see `WorkOrderFollowUpSchema`). */
  followUp?: WorkOrderFollowUp | null;
}

/**
 * After a work order is completed the twin checks the readings:
 *  - verifying: completed a moment ago, a member alarm is still present;
 *  - still-out-of-limits: completed more than 15 minutes ago and an alarm is still present;
 *  - verified: the alarms cleared after the fix (the incident is resolved);
 *  - readings-normal: the alarms have cleared but the work order is still open.
 */
export interface IncidentVerification {
  state: 'verifying' | 'still-out-of-limits' | 'verified' | 'readings-normal';
  at: string;
  text: string;
}

export interface ProbableCause {
  alertId: string;
  title: string;
  sensorId: string;
  sensorName: string;
  equipmentId: string | null;
  equipmentName: string | null;
  /** Why this alarm was picked, in words. */
  reason: string;
}

/** One incident in `GET /api/incidents`. */
export interface IncidentView {
  id: string;
  buildingId: string;
  /** '' for incidents of real alarms; otherwise the simulator run of the alarm that opened it (see `reconcile.ts`). */
  scope: string;
  /** True when the incident comes from a simulated fault (test data). */
  simulated: boolean;
  kind: 'reactive' | 'proactive';
  title: string;
  summary: string | null;
  severity: IncidentSeverity;
  status: IncidentStatus;
  openedAt: string;
  updatedAt: string;
  closedAt: string | null;
  primaryAlertId: string | null;
  probableCause: ProbableCause | null;
  alertIds: string[];
  alertCount: number;
  /** Member alarms whose fault is present right now. */
  activeAlertCount: number;
  systemTypes: string[];
  affectedSensorIds: string[];
  affectedEquipmentIds: string[];
  affectedStructures: PlaceName[];
  affectedFloors: Array<PlaceName & { structureId: string | null }>;
  /**
   * Present only for roles with `financials.view`. While an alarm is present it is computed on the
   * spot (`src/lib/costing`); once all have cleared it is the last figure stored while the fault was on.
   */
  costEstimate?: Money | null;
  workOrderId: string | null;
  workOrder: WorkOrderSummary | null;
  verification: IncidentVerification | null;
  resolution: IncidentResolution | null;
  suggestedAction: string | null;
  /** True when the incident store is unavailable: a computed grouping that cannot be edited or dispatched. */
  readOnly: boolean;
}

export interface IncidentAlertView extends IncidentMember {
  isPrimary: boolean;
  /** Whether the alert is still in the alerts list (so its chart and detail can be opened). */
  listed: boolean;
  workflow: AlertWorkflow | null;
}

export interface IncidentEquipmentView {
  id: string;
  name: string;
  systemType: string;
  nodeType: string;
  floorId: string | null;
  floorName: string | null;
  structureId: string | null;
  structureName: string | null;
  /** 'source': equipment an alarm points at; 'dependent': fed by the probable cause per the twin's drawing. */
  role: 'source' | 'dependent';
  /** For dependents: 'hard' = no other feed drawn, 'other-feed' = another feed is drawn. */
  dependency?: 'hard' | 'other-feed';
}

export interface IncidentTimelineEntry {
  id: string;
  at: string;
  kind: 'alert' | 'status' | 'note' | 'workorder' | 'technician-note';
  actor: string;
  text: string;
  /** True for entries that come from the stand-in maintenance system or a simulated fault. */
  test: boolean;
}

/** `GET /api/incidents/[id]`. */
export interface IncidentDetailView extends IncidentView {
  alerts: IncidentAlertView[];
  equipment: IncidentEquipmentView[];
  /** Other points worth a look (from the probable cause's alert). */
  relatedSensorIds: string[];
  runbook: string[];
  prediction: IncidentPrediction | null;
  timeline: IncidentTimelineEntry[];
  /** The estimate with its lines and inputs — only with `financials.view`, and only while an alarm is present. */
  costBreakdown?: CostEstimate | null;
  /** The whole mirrored work order (all notes, attachments), when there is one. */
  workOrderDetail: WorkOrder | null;
  /** What the dispatch form is prefilled with. */
  dispatchDraft: { title: string; description: string; priority: WorkOrderPriority; location: string };
}

/** `GET /api/incidents?buildingId=…`. */
export interface IncidentsResponse {
  buildingId: string;
  generatedAt: string;
  /** Open first (worst first, oldest first), then resolved and closed (newest first). */
  incidents: IncidentView[];
  openCount: number;
  /** Set when incidents could not be read or stored: the list is a computed, read-only grouping of the current alarms. */
  degraded?: string;
}
