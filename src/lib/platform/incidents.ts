/**
 * Incident: related alarms grouped into one problem to be worked.
 * Contract only — team C owns the behaviour (src/lib/incidents).
 */
import { z } from 'zod';
import { MoneySchema } from './money';

const Iso = z.string().datetime({ offset: true });

export const INCIDENT_SEVERITIES = ['critical', 'warning', 'info'] as const;
export const IncidentSeveritySchema = z.enum(INCIDENT_SEVERITIES);
export type IncidentSeverity = z.infer<typeof IncidentSeveritySchema>;

/**
 * open → investigating → dispatched → in_progress → resolved → closed
 * (`closed` is final; a `resolved` incident can be reopened.)
 */
export const INCIDENT_STATUSES = ['open', 'investigating', 'dispatched', 'in_progress', 'resolved', 'closed'] as const;
export const IncidentStatusSchema = z.enum(INCIDENT_STATUSES);
export type IncidentStatus = z.infer<typeof IncidentStatusSchema>;

/** Allowed status changes. */
export const INCIDENT_TRANSITIONS: Record<IncidentStatus, readonly IncidentStatus[]> = {
  open: ['investigating', 'dispatched', 'resolved', 'closed'],
  investigating: ['dispatched', 'resolved', 'closed'],
  dispatched: ['in_progress', 'investigating', 'resolved', 'closed'],
  in_progress: ['dispatched', 'resolved', 'closed'],
  resolved: ['open', 'closed'],
  closed: [],
};

export function canTransitionIncident(from: IncidentStatus, to: IncidentStatus): boolean {
  return INCIDENT_TRANSITIONS[from].includes(to);
}

/** Statuses in which the incident still needs attention. */
export function isIncidentOpen(status: IncidentStatus): boolean {
  return status !== 'resolved' && status !== 'closed';
}

export const IncidentSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  buildingId: z.string().min(1),
  /**
   * '' for an incident of real alerts. For simulated faults: the monitoring
   * scope (scenario run, see src/lib/monitoring/scope.ts) of the alert that
   * opened it. An incident never mixes real and simulated alerts; simulated
   * alerts of several runs of ONE visitor may share an incident, and only that
   * visitor can read it.
   */
  scope: z.string().default(''),
  title: z.string().min(1),
  summary: z.string().nullable().optional(),
  severity: IncidentSeveritySchema,
  status: IncidentStatusSchema,
  /** Ids of the alerts grouped here (alert ids within `buildingId` + `scope`). */
  alertIds: z.array(z.string()),
  /** Sensors the incident touches. */
  affectedSensorIds: z.array(z.string()),
  /** Equipment (system node ids of the building config) the incident touches. */
  affectedEquipmentIds: z.array(z.string()),
  openedAt: Iso,
  updatedAt: Iso,
  closedAt: Iso.nullable().optional(),
  /** The dollar estimate, when one has been computed; `basis` names the assumptions used. */
  costEstimate: MoneySchema.nullable().optional(),
  /** `WorkOrder.id` of the work order raised for this incident, if any. */
  workOrderId: z.string().nullable().optional(),
});
export type Incident = z.infer<typeof IncidentSchema>;
