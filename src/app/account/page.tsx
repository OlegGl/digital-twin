import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ROLE_LABELS } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import PasswordForm from './PasswordForm';

export const metadata: Metadata = { title: 'Your account — Digital Twin' };

// Your account: who you are signed in as, and changing your own password.
export default async function AccountPage() {
  const session = await getSession(await cookies());
  if (!session) redirect('/login?next=/account');
  return (
    <div className="relative h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-md space-y-4 px-4 py-8">
        <div>
          <h1 className="text-xl font-semibold text-gray-100">Your account</h1>
          <p className="mt-1 text-sm text-gray-400">
            {session.user.name} · {session.user.email} · {ROLE_LABELS[session.user.role]} · {session.tenantName}
          </p>
        </div>
        {session.demo ? (
          <p className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-300">
            This is a built-in demo account. It has no password and cannot be changed.
          </p>
        ) : (
          <PasswordForm />
        )}
      </div>
    </div>
  );
}
