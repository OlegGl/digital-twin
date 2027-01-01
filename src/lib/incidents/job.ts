/**
 * What a technician needs on site for one work order: the mirror, which
 * maintenance system holds it, and — from the incident it was raised for —
 * what is wrong, where, which points to look at and the first-response steps.
 * SERVER ONLY.
 *
 * The incident part is read straight from the store by the work order's own
 * link (not through the alarm scopes): the job was sent to this person, so
 * they see its stored description even when the fault was a simulated one in
 * somebody else's browser.
 */
import { can, type Session, type WorkOrder } from '@/lib/platform';
import { connectorInfo } from '@/lib/maintenance/registry';
import { pgHandoffStore } from './pgStore';
import type { HandoffStore } from './store';
import { placeText } from './text';

export interface TechJobPoint {
  sensorId: string;
  sensorName: string;
  unit: string;
  where: string;
  /** The alarm on this point, when the job came from one. */
  alertId: string | null;
}

export interface TechJob {
  workOrder: WorkOrder;
  system: { label: string; test: boolean };
  /** Whether the signed-in person may change this work order (their own, or they dispatch). */
  canUpdate: boolean;
  incident: {
    id: string;
    buildingId: string;
    title: string;
    status: string;
    /** True when the fault behind the job is a simulated one (test data). */
    simulated: boolean;
    proactive: boolean;
    where: string;
    points: TechJobPoint[];
    equipmentIds: string[];
    steps: string[];
  } | null;
}

export async function jobFor(session: Session, order: WorkOrder, store: HandoffStore = pgHandoffStore): Promise<TechJob> {
  const info = connectorInfo(order.externalSystem);
  const canUpdate =
    can(session.user.role, 'workorders.update') && (can(session.user.role, 'workorders.dispatch') || order.assignee?.userId === session.user.id);
  let incident: TechJob['incident'] = null;
  if (order.incidentId) {
    const r = await store.getIncident(session.tenantId, order.incidentId).catch(() => null);
    if (r) {
      const d = r.detail;
      const points: TechJobPoint[] = d.members.map((m) => ({
        sensorId: m.sensorId, sensorName: m.sensorName, unit: m.unit, where: placeText(m.structureName, m.floorName), alertId: m.alertId,
      }));
      if (d.prediction && !points.some((p) => p.sensorId === d.prediction!.sensorId)) {
        points.unshift({ sensorId: d.prediction.sensorId, sensorName: d.prediction.sensorName, unit: '', where: '', alertId: null });
      }
      const primary = d.members.find((m) => m.alertId === d.primaryAlertId) ?? d.members[0];
      incident = {
        id: r.id,
        buildingId: r.buildingId,
        title: r.title,
        status: r.status,
        simulated: r.scope !== '',
        proactive: d.kind === 'proactive',
        where: primary ? placeText(primary.structureName, primary.floorName) : '',
        points,
        equipmentIds: r.affectedEquipmentIds,
        steps: d.runbook.length > 0 ? d.runbook : d.suggestedAction ? [d.suggestedAction] : [],
      };
    }
  }
  return { workOrder: order, system: { label: info.label, test: info.test }, canUpdate, incident };
}
