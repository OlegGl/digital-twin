import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { DEMO_PERSONAS, demoSignInEnabled } from '@/lib/auth';
import { safeReturnPath } from '@/lib/auth/gate';
import { ROLE_LABELS } from '@/lib/platform';
import { getSession } from '@/lib/platform/server';
import LoginForm from './LoginForm';

export const metadata: Metadata = { title: 'Sign in — Digital Twin' };

type Search = Promise<{ next?: string | string[]; error?: string | string[] }>;

// The sign-in page: email + password, and — on the public demo — one button per demo persona.
// Opened by someone who is already signed in, it says who they are and offers "Continue",
// "Sign out / switch account" and — on the demo — switching straight to another persona.
export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const params = await searchParams;
  const next = safeReturnPath(Array.isArray(params.next) ? params.next[0] : params.next);
  let unavailable = params.error === 'unavailable';
  let current: { name: string; role: string; demo: boolean; personaKey: string | null } | null = null;
  try {
    const session = await getSession(await cookies());
    if (session) {
      current = {
        name: session.user.name,
        role: ROLE_LABELS[session.user.role],
        demo: session.demo,
        personaKey: (session.demo && DEMO_PERSONAS.find((p) => p.userId === session.user.id)?.key) || null,
      };
    }
  } catch {
    unavailable = true;
  }
  const personas = demoSignInEnabled() ? DEMO_PERSONAS.map(({ key, label, description }) => ({ key, label, description })) : [];
  return <LoginForm next={next} personas={personas} unavailable={unavailable} current={current} />;
}
