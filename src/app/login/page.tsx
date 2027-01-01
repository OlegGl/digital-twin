import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { DEMO_PERSONAS, demoSignInEnabled } from '@/lib/auth';
import { safeReturnPath } from '@/lib/auth/gate';
import { getSession } from '@/lib/platform/server';
import LoginForm from './LoginForm';

export const metadata: Metadata = { title: 'Sign in — Digital Twin' };

type Search = Promise<{ next?: string | string[]; error?: string | string[] }>;

// The sign-in page: email + password, and — on the public demo — one button per demo persona.
export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const params = await searchParams;
  const next = safeReturnPath(Array.isArray(params.next) ? params.next[0] : params.next);
  let unavailable = params.error === 'unavailable';
  let signedIn = false;
  try {
    signedIn = (await getSession(await cookies())) !== null;
  } catch {
    unavailable = true;
  }
  if (signedIn) redirect(next);
  const personas = demoSignInEnabled() ? DEMO_PERSONAS.map(({ key, label, description }) => ({ key, label, description })) : [];
  return <LoginForm next={next} personas={personas} unavailable={unavailable} />;
}
