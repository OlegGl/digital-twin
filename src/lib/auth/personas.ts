/**
 * The three built-in demo personas. Pure — safe in client components.
 *
 * They live in the demo tenant, have NO password (so the email + password form
 * can never sign them in) and are reached only through the one-click demo
 * sign-in. They cannot be edited, disabled or given a password from the Users
 * page, so a visitor of the public demo cannot lock the next visitor out.
 */
import { DEMO_TENANT_ID, DEMO_USER_ID, type Role } from '@/lib/platform';

export const DEMO_PERSONA_KEYS = ['admin', 'manager', 'technician'] as const;
export type DemoPersonaKey = (typeof DEMO_PERSONA_KEYS)[number];

export interface DemoPersona {
  key: DemoPersonaKey;
  userId: string;
  tenantId: string;
  role: Role;
  name: string;
  email: string;
  /** Button label on the sign-in page. */
  label: string;
  /** One line: what this persona can do. */
  description: string;
}

export const DEMO_PERSONAS: readonly DemoPersona[] = [
  {
    key: 'admin',
    userId: DEMO_USER_ID,
    tenantId: DEMO_TENANT_ID,
    role: 'admin',
    name: 'Demo admin',
    email: 'demo-admin@example.invalid',
    label: 'Admin',
    description: 'Everything: users, integrations, costs, the building editor and the fault simulator.',
  },
  {
    key: 'manager',
    userId: 'user-demo-manager',
    tenantId: DEMO_TENANT_ID,
    role: 'manager',
    name: 'Demo property manager',
    email: 'demo-manager@example.invalid',
    label: 'Property manager',
    description: 'Dashboards, alerts, incidents, costs and simulations — no configuration, no test faults.',
  },
  {
    key: 'technician',
    userId: 'user-demo-technician',
    tenantId: DEMO_TENANT_ID,
    role: 'technician',
    name: 'Demo technician',
    email: 'demo-technician@example.invalid',
    label: 'Technician',
    description: 'The building, its alerts and assigned work — acknowledge and add notes. No money, no settings.',
  },
];

export const getDemoPersona = (key: unknown): DemoPersona | null => DEMO_PERSONAS.find((p) => p.key === key) ?? null;
export const isDemoPersonaUser = (userId: string): boolean => DEMO_PERSONAS.some((p) => p.userId === userId);
