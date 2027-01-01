import Link from 'next/link';
import { ROLE_LABELS, type Role } from '@/lib/platform';

/**
 * The page a signed-in user sees instead of a screen their role may not open.
 * No hooks: usable from server and client components.
 */
export default function NoAccess({ what, role }: { what: string; role?: Role | null }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div data-testid="no-access" role="alert" className="max-w-md rounded-lg border border-gray-800 bg-[#111118] p-6 text-center">
        <svg className="mx-auto h-8 w-8 text-gray-500" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
        </svg>
        <h1 className="mt-3 text-lg font-semibold text-gray-100">No access</h1>
        <p className="mt-2 text-sm text-gray-400">
          {role ? `Your role (${ROLE_LABELS[role]}) does not include ${what}.` : `Your account does not include ${what}.`} Ask an
          administrator if you need it.
        </p>
        <Link
          href="/"
          className="mt-4 inline-flex min-h-[40px] items-center rounded-md border border-gray-700 px-4 text-sm font-medium text-gray-200 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          Back to the building
        </Link>
      </div>
    </div>
  );
}
