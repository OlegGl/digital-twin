import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { can, canOpenAdmin } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import AdminTabs from './AdminTabs';
import { ADMIN_SECTIONS } from './sections';

export const metadata: Metadata = { title: 'Admin — Digital Twin' };

/**
 * Shell of the admin area: the access check and the section tabs. Sections
 * come from `./sections.ts`; each section's page is owned by its team.
 * A section page still checks its own permission (a user may open the area
 * for one section and not another).
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession(await cookies());
  const role = session?.user.role ?? null;

  if (!canOpenAdmin(role)) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div data-testid="admin-denied" className="max-w-md text-center">
          <h1 className="text-lg font-semibold text-gray-100">Administrators only</h1>
          <p className="mt-2 text-sm text-gray-400">
            {session ? 'Your account does not have access to the admin area.' : 'Sign in to open the admin area.'}
          </p>
        </div>
      </div>
    );
  }

  const sections = ADMIN_SECTIONS.filter((s) => can(role, s.action)).map(({ href, title }) => ({ href, title }));
  return (
    <div className="flex h-full flex-col" data-testid="admin-shell">
      <header className="px-4 pt-5 md:px-6">
        <h1 className="text-xl font-semibold text-gray-100">Admin</h1>
        <p className="mt-1 text-sm text-gray-400">
          {session?.tenantName} · signed in as {session?.user.name}
        </p>
      </header>
      <div className="mt-3">
        <AdminTabs sections={sections} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">{children}</div>
    </div>
  );
}
