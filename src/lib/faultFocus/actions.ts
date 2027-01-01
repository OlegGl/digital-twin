/**
 * Which actions the fault focus panel and the scene's context menu offer.
 * Pure: visibility is decided with `can()` only — never a role name — and the
 * server checks every action again.
 */
import type { Action } from '@/lib/platform';
import { alertHref } from '@/components/monitoring/format';
import type { FocusIncident } from './incident';
import { TRACE_ACTION_LABEL } from './text';
import type { FocusSubject } from './types';

type Can = (action: Action) => boolean;

/** Where the other teams' screens live. One place to change when a route moves. */
export const ROUTES = {
  alert: (alertId: string) => alertHref(alertId),
  /** Team C shows an incident on the alerts screen (`incidentHref` in src/lib/incidents/client.ts). */
  incident: (incidentId: string) => `/alerts?incident=${encodeURIComponent(incidentId)}`,
  /** The dispatch form is part of the incident's own screen. */
  dispatch: (incidentId: string) => `/alerts?incident=${encodeURIComponent(incidentId)}&dispatch=1`,
  techWorkOrder: (workOrderId: string) => `/tech/${encodeURIComponent(workOrderId)}`,
  techHome: () => '/tech',
  whatIf: (nodeId: string) => `/whatif?node=${encodeURIComponent(nodeId)}`,
} as const;

export type PanelActionId = 'acknowledge' | 'open-alert' | 'open-incident' | 'dispatch' | 'what-if' | 'my-work-order';

export interface PanelAction {
  id: PanelActionId;
  label: string;
  /** A link; absent for an action carried out in place (acknowledge). */
  href?: string;
  primary?: boolean;
  /** Shown but not usable, with the reason as its title. */
  disabledReason?: string;
}

export interface PanelActionContext {
  can: Can;
  /** `session.user.id` — decides "my work order". */
  userId?: string | null;
  subject: FocusSubject;
  /** The alert in focus (or the incident's primary alert), when it is known. */
  alert?: { id: string; workflow: 'new' | 'acknowledged' | 'resolved' } | null;
  /** The incident in focus; `derived` ones (made from a single alert) are not real incidents. */
  incident?: FocusIncident | null;
  /** The equipment "what if this fails" is asked about. */
  primaryNodeId?: string | null;
  /** False when team C's screens are not deployed: their links are left out. */
  incidentsAvailable?: boolean;
}

/** The buttons of the fault focus panel, in display order. */
export function panelActions(ctx: PanelActionContext): PanelAction[] {
  const { can, subject, alert, primaryNodeId } = ctx;
  const incident = ctx.incident && !ctx.incident.derived ? ctx.incident : null;
  const incidents = ctx.incidentsAvailable ?? true;
  const fault = subject.kind === 'alert' || subject.kind === 'incident';
  const out: PanelAction[] = [];

  // Technician first: their own job.
  const wo = incident?.workOrder ?? null;
  const mine = !!wo && !!ctx.userId && wo.assignee?.userId === ctx.userId;
  if (mine && can('workorders.update') && incidents) {
    out.push({ id: 'my-work-order', label: 'Open my work order', href: wo.id ? ROUTES.techWorkOrder(wo.id) : ROUTES.techHome(), primary: true });
  }

  if (alert && alert.workflow === 'new' && can('alerts.act')) {
    out.push({ id: 'acknowledge', label: 'Acknowledge', primary: !mine });
  }
  // A work order is dispatched from an incident: without one (or once a work order exists) there is nothing to offer.
  if (fault && can('workorders.dispatch') && incidents && incident && !wo) {
    out.push({ id: 'dispatch', label: 'Dispatch work order', href: ROUTES.dispatch(incident.id) });
  }
  if (incident && incidents && can('view')) out.push({ id: 'open-incident', label: 'Open incident', href: ROUTES.incident(incident.id) });
  if (alert && can('view')) out.push({ id: 'open-alert', label: 'Open alert', href: ROUTES.alert(alert.id) });
  if (primaryNodeId && can('whatif.run')) {
    out.push({
      id: 'what-if',
      label: fault ? 'What if this stays failed?' : 'What if this fails?',
      href: ROUTES.whatIf(primaryNodeId),
    });
  }
  return out;
}

export type MenuActionId =
  | 'focus'
  | 'feeds'
  | 'fed-by'
  | 'related'
  | 'trend'
  | 'what-if'
  | 'open-alert'
  | 'view-incident';

export interface MenuAction {
  id: MenuActionId;
  label: string;
  href?: string;
}

export interface MenuContext {
  can: Can;
  item: { kind: 'node' | 'sensor'; id: string };
  /** Equipment tied to a point (what serves or feeds it), when one is known. */
  equipmentId?: string | null;
  /** The open alert on a point, if any. */
  alertId?: string | null;
  /** The real incident in focus, if any. */
  incidentId?: string | null;
  incidentsAvailable?: boolean;
}

/**
 * The context menu of one equipment node or point. "Show what it feeds /
 * what feeds it" re-run the focus with that equipment as the subject — no
 * fault needed, so a technician can trace a system with it.
 */
export function menuActions(ctx: MenuContext): MenuAction[] {
  const { can, item } = ctx;
  if (!can('view')) return [];
  const out: MenuAction[] = [{ id: 'focus', label: 'Focus on this' }];
  const equipment = item.kind === 'node' ? item.id : ctx.equipmentId ?? null;
  if (equipment) {
    out.push({ id: 'feeds', label: item.kind === 'node' ? TRACE_ACTION_LABEL.feeds : TRACE_ACTION_LABEL.feedsOfEquipment });
    out.push({ id: 'fed-by', label: TRACE_ACTION_LABEL.fedBy });
  }
  out.push({ id: 'related', label: 'Show related points' });
  if (item.kind === 'sensor') out.push({ id: 'trend', label: 'Open trend' });
  if (equipment && can('whatif.run')) out.push({ id: 'what-if', label: 'What if this fails?', href: ROUTES.whatIf(equipment) });
  if (item.kind === 'sensor' && ctx.alertId) out.push({ id: 'open-alert', label: 'Open alert', href: ROUTES.alert(ctx.alertId) });
  if (ctx.incidentId && (ctx.incidentsAvailable ?? true)) out.push({ id: 'view-incident', label: 'View incident', href: ROUTES.incident(ctx.incidentId) });
  return out;
}
