/**
 * Roles and the permission matrix. Pure — safe to import anywhere, including
 * client components (hiding a control is cosmetic; the server checks again with
 * `requirePermission`).
 *
 * The matrix is the single source of truth: add an action here, never check a
 * role name directly in a feature.
 */
import { z } from 'zod';

export const ROLES = ['admin', 'manager', 'operator', 'technician', 'owner', 'viewer'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const ACTIONS = [
  /** See buildings, the 3D view, dashboard, alerts, early warnings, incidents and work orders. */
  'view',
  /** Acknowledge, comment on, hold and resolve alerts. */
  'alerts.act',
  /** Open, merge, edit and close incidents. */
  'incidents.manage',
  /** Send an incident to the maintenance system as a new work order. */
  'workorders.dispatch',
  /**
   * Add notes, an ETA, labour hours, photos and status to a work order. For a
   * technician the feature additionally limits this to work orders assigned to them.
   */
  'workorders.update',
  /** Create, edit and delete building configurations. */
  'buildings.edit',
  /** Add and configure data sources and outgoing connectors, including credentials. */
  'integrations.manage',
  /** Edit tariffs and cost assumptions. */
  'costs.edit',
  /** Invite, edit and deactivate users; change roles. */
  'users.manage',
  /** See dollar figures: cost estimates, savings, tariffs. */
  'financials.view',
  /** Run a "what if" analysis on a building (read-only: nothing is injected). */
  'whatif.run',
  /** Start and stop fault scenarios in the simulator (injects test faults). */
  'simulator.run',
  /** Read the audit trail. */
  'audit.view',
] as const;
export const ActionSchema = z.enum(ACTIONS);
export type Action = z.infer<typeof ActionSchema>;

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  manager: 'Property manager',
  operator: 'Operator',
  technician: 'Technician',
  owner: 'Owner',
  viewer: 'Viewer',
};

export const ACTION_LABELS: Record<Action, string> = {
  view: 'View buildings, alerts and reports',
  'alerts.act': 'Acknowledge and resolve alerts',
  'incidents.manage': 'Manage incidents',
  'workorders.dispatch': 'Dispatch work orders',
  'workorders.update': 'Update work orders',
  'buildings.edit': 'Edit buildings',
  'integrations.manage': 'Manage integrations',
  'costs.edit': 'Edit tariffs and cost assumptions',
  'users.manage': 'Manage users',
  'financials.view': 'View financial figures',
  'whatif.run': 'Run "what if" analyses',
  'simulator.run': 'Run the fault simulator',
  'audit.view': 'View the audit trail',
};

/** What each role may do. `admin` may do everything. */
export const PERMISSIONS: Record<Role, readonly Action[]> = {
  admin: ACTIONS,
  // Property manager: sees everything including money, runs the response to a
  // problem, but changes no configuration and injects no test faults.
  manager: [
    'view',
    'alerts.act',
    'incidents.manage',
    'workorders.dispatch',
    'workorders.update',
    'financials.view',
    'whatif.run',
    'audit.view',
  ],
  // Control-room operator: like the manager, plus the fault simulator; no audit trail.
  operator: [
    'view',
    'alerts.act',
    'incidents.manage',
    'workorders.dispatch',
    'workorders.update',
    'financials.view',
    'whatif.run',
    'simulator.run',
  ],
  // Technician: operational screens, their own work orders, acknowledging alerts. No money.
  technician: ['view', 'alerts.act', 'workorders.update'],
  // Building owner / asset manager: read-only, including money.
  owner: ['view', 'financials.view', 'whatif.run', 'audit.view'],
  viewer: ['view'],
};

const GRANTED = new Map<Role, ReadonlySet<Action>>(ROLES.map((r) => [r, new Set<Action>(PERMISSIONS[r])]));

/** Whether `role` may perform `action`. An unknown or missing role may do nothing. */
export function can(role: Role | null | undefined, action: Action): boolean {
  if (!role) return false;
  return GRANTED.get(role)?.has(action) ?? false;
}

/** Whether `role` may perform at least one of `actions`. */
export function canAny(role: Role | null | undefined, actions: readonly Action[]): boolean {
  return actions.some((a) => can(role, a));
}

/** The actions that open a section of the admin area; any one of them shows the Admin entry. */
export const ADMIN_AREA_ACTIONS = ['users.manage', 'integrations.manage', 'costs.edit'] as const satisfies readonly Action[];

/** Whether `role` sees the Admin area at all. */
export function canOpenAdmin(role: Role | null | undefined): boolean {
  return canAny(role, ADMIN_AREA_ACTIONS);
}
