import Link from 'next/link';
import { cookies } from 'next/headers';
import { can } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import { ADMIN_SECTIONS } from './sections';

// Landing page of the admin area: one card per section the user may open.
export default async function AdminHome() {
  const session = await getSession(await cookies());
  const sections = ADMIN_SECTIONS.filter((s) => can(session?.user.role, s.action));
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {sections.map((s) => (
        <Link
          key={s.href}
          href={s.href}
          data-testid="admin-section-card"
          className="rounded-lg border border-gray-800 bg-[#111118] p-5 transition-colors hover:border-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <h2 className="text-base font-semibold text-gray-100">{s.title}</h2>
          <p className="mt-1.5 text-sm text-gray-400">{s.description}</p>
          <p className="mt-4 text-xs font-medium uppercase tracking-wide text-gray-500">Coming soon</p>
        </Link>
      ))}
    </div>
  );
}
