/**
 * The sections of the admin area — the ONE list the admin layout, its landing
 * page and the section tabs are built from. A team that owns a section edits
 * only its own page under `src/app/admin/<section>/`; to add a section, add one
 * entry here.
 */
import type { Action } from '@/lib/platform';

export interface AdminSection {
  href: string;
  title: string;
  description: string;
  /** The permission that opens the section. */
  action: Action;
  /** The team that builds it (see docs/PLATFORM.md). */
  owner: string;
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  {
    href: '/admin/users',
    title: 'Users',
    description: 'Who can sign in, their roles, and the audit trail of what was done.',
    action: 'users.manage',
    owner: 'Team A — Identity',
  },
  {
    href: '/admin/audit',
    title: 'Audit log',
    description: 'Who did what, and when: sign-ins, user changes, alert actions, building edits, test faults.',
    action: 'audit.view',
    owner: 'Team A — Identity',
  },
  {
    href: '/admin/integrations',
    title: 'Integrations',
    description: 'Data sources and connected systems: health, credentials, expected cadence, point mapping.',
    action: 'integrations.manage',
    owner: 'Team B — Integrations',
  },
  {
    href: '/admin/costs',
    title: 'Costs & tariffs',
    description: 'Utility tariffs and the cost assumptions behind every dollar estimate.',
    action: 'costs.edit',
    owner: 'Team D — Dollars',
  },
];
