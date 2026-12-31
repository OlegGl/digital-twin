/**
 * What fault focus needs to know about an incident, and how to get it.
 *
 * Team C serves `GET /api/incidents/[id]`: the platform `Incident` plus the
 * member alerts' sensor ids, the affected equipment, the primary alert and a
 * work-order summary. That endpoint is built at the same time as this view,
 * so the reader here is tolerant: it accepts the fields under the names the
 * contract gives (and a few near names), takes what is there and never throws.
 * Without the endpoint the same shape is derived from one alert, so `?alert=`
 * works on its own.
 */
import { MoneySchema, type Money } from '@/lib/platform';
import { FAULT_TYPES, type Alert, type FaultType, type Severity } from '@/lib/monitoring/types';
import type { FocusFault, FocusInput } from './types';

export interface FocusWorkOrder {
  id: string | null;
  /** A `WorkOrderStatus`, kept as text so a status added later still shows. */
  status: string;
  assignee: { name: string; userId: string | null } | null;
  /** ISO time the technician expects the fix to be done. */
  eta: string | null;
  /** Newest first. */
  latestNotes: Array<{ author: string; body: string; createdAt: string | null }>;
  externalUrl: string | null;
  /** When the mirror was last brought up to date from the maintenance system. */
  syncedAt: string | null;
  /** Human name of the maintenance system, e.g. "Demo Maintenance". */
  systemLabel: string | null;
  /** True when that system is the built-in stand-in: everything from it is test data. */
  test: boolean;
}

/** One alarm of an incident, as the incident itself describes it. */
export interface FocusIncidentMember {
  alertId: string;
  sensorId: string;
  faultType: FaultType | null;
  severity: Severity | null;
}

export interface FocusIncident {
  id: string;
  title: string;
  summary: string | null;
  severity: Severity;
  /** An `IncidentStatus`, kept as text. */
  status: string;
  alertIds: string[];
  primaryAlertId: string | null;
  /** The member alarms with their fault type, when the incident lists them. */
  members: FocusIncidentMember[];
  /** Sensors of the member alerts, the primary one first. */
  sensorIds: string[];
  equipmentIds: string[];
  structureIds: string[];
  floorIds: string[];
  systemTypes: string[];
  costEstimate: Money | null;
  workOrder: FocusWorkOrder | null;
  openedAt: string | null;
  updatedAt: string | null;
  /** True when the incident comes from a simulated fault (test data). */
  simulated: boolean;
  /** True when this was made from a single alert because no incident exists (yet). */
  derived: boolean;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);
const pick = (r: Rec, ...keys: string[]): unknown => {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null) return r[k];
  return undefined;
};
const SEVERITIES: readonly Severity[] = ['critical', 'warning', 'info'];

function parseWorkOrder(v: unknown): FocusWorkOrder | null {
  if (!isRec(v)) return null;
  const status = str(v.status);
  if (!status) return null;
  const a = v.assignee;
  const assignee = isRec(a) && str(a.name) ? { name: str(a.name) as string, userId: str(a.userId) } : str(a) ? { name: a as string, userId: null } : null;
  const rawNotes = pick(v, 'latestNotes', 'notes');
  const latestNotes = (Array.isArray(rawNotes) ? rawNotes : [])
    .map((n) => {
      if (typeof n === 'string') return n.trim() ? { author: '', body: n, createdAt: null } : null;
      if (!isRec(n) || !str(n.body)) return null;
      return { author: str(n.author) ?? '', body: str(n.body) as string, createdAt: str(n.createdAt) };
    })
    .filter((n): n is { author: string; body: string; createdAt: string | null } => !!n)
    .sort((x, y) => (y.createdAt ?? '').localeCompare(x.createdAt ?? ''));
  return {
    id: str(v.id),
    status,
    assignee,
    eta: str(v.eta),
    latestNotes,
    externalUrl: str(v.externalUrl),
    syncedAt: str(v.syncedAt),
    systemLabel: str(v.systemLabel),
    test: v.test === true,
  };
}

/**
 * Reads the answer of `GET /api/incidents/[id]`. Accepts the incident at the
 * top level or under `incident`, with the extras beside it or inside it.
 * Returns null when it is not an incident.
 */
export function parseIncidentResponse(json: unknown): FocusIncident | null {
  if (!isRec(json)) return null;
  const inner = isRec(json.incident) ? json.incident : json;
  const both: Rec = { ...json, ...inner };
  const id = str(both.id);
  const title = str(both.title);
  if (!id || !title) return null;
  const severity = SEVERITIES.find((s) => s === both.severity) ?? 'warning';
  const alertIds = strings(pick(both, 'alertIds', 'memberAlertIds'));
  const primaryAlertId = str(both.primaryAlertId) ?? alertIds[0] ?? null;
  // The member alarms: `alerts` (team C's detail view) or `members`, each with its sensor and fault type.
  const rawMembers = pick(both, 'alerts', 'members');
  const members: FocusIncidentMember[] = (Array.isArray(rawMembers) ? rawMembers.filter(isRec) : [])
    .map((m) => {
      const alertId = str(m.alertId) ?? str(m.id);
      const sensorId = str(m.sensorId);
      if (!alertId || !sensorId) return null;
      return {
        alertId,
        sensorId,
        faultType: FAULT_TYPES.find((f) => f === m.faultType) ?? null,
        severity: SEVERITIES.find((s) => s === m.severity) ?? null,
        primary: m.isPrimary === true,
      };
    })
    .filter((m): m is FocusIncidentMember & { primary: boolean } => !!m);
  const sensorIds = [
    ...strings(pick(both, 'alertSensorIds', 'memberSensorIds', 'sensorIds')),
    ...members.map((m) => m.sensorId),
    ...strings(both.affectedSensorIds),
  ];
  const primarySensor =
    str(both.primarySensorId) ?? members.find((m) => m.alertId === primaryAlertId)?.sensorId ?? (members as Array<FocusIncidentMember & { primary: boolean }>).find((m) => m.primary)?.sensorId ?? null;
  const placeIds = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : isRec(x) ? str(x.id) : null)).filter((x): x is string => !!x) : [];
  const ordered = [...new Set([...(primarySensor ? [primarySensor] : []), ...sensorIds])];
  const cost = MoneySchema.safeParse(both.costEstimate);
  return {
    id,
    title,
    summary: str(both.summary),
    severity,
    status: str(both.status) ?? 'open',
    alertIds,
    primaryAlertId,
    members: members.map(({ alertId, sensorId, faultType, severity: s }) => ({ alertId, sensorId, faultType, severity: s })),
    sensorIds: ordered,
    equipmentIds: [...new Set(strings(pick(both, 'affectedEquipmentIds', 'equipmentIds', 'nodeIds')))],
    structureIds: placeIds(pick(both, 'affectedStructureIds', 'structureIds', 'affectedStructures')),
    floorIds: placeIds(pick(both, 'affectedFloorIds', 'floorIds', 'affectedFloors')),
    systemTypes: strings(pick(both, 'systemTypes', 'systems')),
    costEstimate: cost.success ? cost.data : null,
    workOrder: parseWorkOrder(pick(both, 'workOrder', 'workOrderSummary')),
    openedAt: str(both.openedAt),
    updatedAt: str(both.updatedAt),
    simulated: both.simulated === true,
    derived: false,
  };
}

/** The incident shape for one alert on its own: no work order, no cost. */
export function incidentFromAlert(alert: Alert): FocusIncident {
  return {
    id: alert.id,
    title: alert.title,
    summary: alert.summary,
    severity: alert.severity,
    status: alert.workflow === 'resolved' ? 'resolved' : alert.workflow === 'acknowledged' ? 'investigating' : 'open',
    alertIds: [alert.id],
    primaryAlertId: alert.id,
    members: [{ alertId: alert.id, sensorId: alert.sensorId, faultType: alert.faultType, severity: alert.severity }],
    sensorIds: [alert.sensorId],
    equipmentIds: [],
    structureIds: alert.structureId ? [alert.structureId] : [],
    floorIds: [alert.floorId],
    systemTypes: [alert.sensorType],
    costEstimate: null,
    workOrder: null,
    openedAt: alert.startedAt,
    updatedAt: null,
    simulated: false,
    derived: true,
  };
}

/** The faulty points of an incident, with what the member alerts say about each (fault type, severity). */
export function incidentFaults(incident: FocusIncident, alerts: readonly Alert[]): FocusFault[] {
  const member = new Set(incident.alertIds);
  const bySensor = new Map<string, Alert>();
  for (const a of alerts) {
    if (!member.has(a.id)) continue;
    const prev = bySensor.get(a.sensorId);
    if (!prev || a.id === incident.primaryAlertId) bySensor.set(a.sensorId, a);
  }
  const memberOf = new Map<string, FocusIncidentMember>();
  for (const m of incident.members) {
    if (!memberOf.has(m.sensorId) || m.alertId === incident.primaryAlertId) memberOf.set(m.sensorId, m);
  }
  // A member alert whose sensor the incident did not list still counts.
  const ids = [...new Set([...incident.sensorIds, ...memberOf.keys(), ...bySensor.keys()])];
  return ids.map((sensorId) => {
    // The live alert first; else what the incident recorded about its member (the alert may have left the list).
    const a = bySensor.get(sensorId);
    if (a) return { sensorId, faultType: a.faultType, severity: a.severity, alertId: a.id };
    const m = memberOf.get(sensorId);
    if (m) return { sensorId, ...(m.faultType ? { faultType: m.faultType } : {}), severity: m.severity ?? incident.severity, alertId: m.alertId };
    return { sensorId, severity: incident.severity };
  });
}

/** What `computeFaultFocus` needs for an incident. */
export function incidentFocusInput(incident: FocusIncident, alerts: readonly Alert[]): Pick<FocusInput, 'title' | 'faults' | 'nodeIds'> {
  return { title: incident.title, faults: incidentFaults(incident, alerts), nodeIds: incident.equipmentIds };
}

// ─── Cost (team D) ───────────────────────────────────────────────────────────

/** A dollar estimate beside a problem: always a range, with what the headline figure is. */
export interface FocusCost {
  /** What the figure is, e.g. "Cost so far". */
  headline: string;
  money: Money;
  /** What one more hour of the fault adds, while it is still accruing. */
  perHour: Money | null;
  /** Where the inputs come from: `generated` as soon as one of them is a demo estimate. */
  origin: 'real' | 'configured' | 'generated' | null;
  /** The origin in words, e.g. "Includes demo estimates". */
  originLabel: string | null;
}

/**
 * Reads the answer of `POST /api/costs/estimate` (`{ estimate: { headline,
 * money, perHour?, mark, markLabel } }`), or a bare `Money`. Null when there is
 * no usable figure.
 */
export function parseCostEstimate(json: unknown): FocusCost | null {
  if (!isRec(json)) return null;
  const estimate = isRec(json.estimate) ? json.estimate : json;
  const money = MoneySchema.safeParse(isRec(estimate.money) ? estimate.money : estimate);
  if (!money.success) return null;
  const perHour = MoneySchema.safeParse(estimate.perHour);
  const origin = (['real', 'configured', 'generated'] as const).find((o) => o === estimate.mark) ?? null;
  return {
    headline: str(estimate.headline) ?? 'Estimated cost',
    money: money.data,
    perHour: perHour.success && estimate.accruing !== false ? perHour.data : null,
    origin,
    originLabel: str(estimate.markLabel),
  };
}
