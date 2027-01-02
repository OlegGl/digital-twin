'use client';

import { useState } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import { resetSessionCache } from '@/lib/platform/client';

interface Persona {
  key: string;
  label: string;
  description: string;
}

const field =
  'mt-1 block w-full rounded-md border border-gray-700 bg-[#0a0a0f] px-3 py-2.5 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400';

/** Who is signed in already, when the page is opened with a session. */
interface Current {
  name: string;
  role: string;
  demo: boolean;
  /** The demo persona this session is, if it is one. */
  personaKey: string | null;
}

const LOGOUT = { method: 'POST', credentials: 'same-origin' } as const;

export default function LoginForm({ next, personas, unavailable, current = null }: { next: string; personas: Persona[]; unavailable: boolean; current?: Current | null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(unavailable ? 'Sign-in is temporarily unavailable. Try again in a moment.' : null);

  async function send(url: string, body: unknown, what: string) {
    setBusy(what);
    setError(null);
    try {
      // Switching account: the session in use is ended first, so it is revoked on the server, not just replaced.
      if (current) await fetch('/api/auth/logout', LOGOUT);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      if (res.ok) {
        resetSessionCache();
        // A full load, so every part of the app starts from the new session.
        window.location.assign(next);
        return;
      }
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      setError(data?.error ?? 'Sign-in failed. Try again.');
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    }
    // A switch that failed after the old session was ended: show the plain sign-in page.
    if (current) {
      resetSessionCache();
      window.location.assign('/login');
      return;
    }
    setBusy(null);
  }

  async function signOutHere() {
    setBusy('signout');
    try {
      await fetch('/api/auth/logout', LOGOUT);
    } finally {
      resetSessionCache();
      window.location.assign(next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
    }
  }

  return (
    <div className="relative h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-5 px-4 py-8">
        <div>
          <h1 className="text-xl font-semibold text-gray-100">{current ? 'You are signed in' : 'Sign in'}</h1>
          <p className="mt-1 text-sm text-gray-400">
            {current ? 'Carry on, or switch to another account.' : 'Use the email address and password of your account.'}
          </p>
        </div>

        {error && (
          <p role="alert" data-testid="login-error" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            {error}
          </p>
        )}

        {current && (
          <section data-testid="login-current" aria-label="Current account" className="rounded-lg border border-gray-800 bg-[#111118] p-4 sm:p-5">
            <p className="text-xs text-gray-400">Signed in as</p>
            <p className="mt-0.5 flex items-center gap-1.5 text-base font-semibold text-gray-100">
              <span data-testid="login-current-name" className="truncate">{current.name}</span>
              {current.demo && <OriginIcon origin="test" detail="a built-in demo account" />}
            </p>
            <p data-testid="login-current-role" className="text-sm text-gray-400">{current.role}</p>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <a
                href={next}
                data-testid="login-continue"
                className="flex min-h-[44px] items-center justify-center rounded-md bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
              >
                Continue
              </a>
              <button
                type="button"
                data-testid="login-sign-out"
                disabled={busy !== null}
                onClick={() => void signOutHere()}
                className="flex min-h-[44px] items-center justify-center rounded-md border border-gray-600 px-4 text-sm font-medium text-gray-100 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
              >
                {busy === 'signout' ? 'Signing out…' : 'Sign out / switch account'}
              </button>
            </div>
          </section>
        )}

        {!current && <form
          data-testid="login-form"
          className="rounded-lg border border-gray-800 bg-[#111118] p-4 sm:p-5"
          onSubmit={(e) => {
            e.preventDefault();
            void send('/api/auth/login', { email, password }, 'password');
          }}
        >
          <label htmlFor="login-email" className="block text-sm font-medium text-gray-300">
            Email
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={field}
          />
          <label htmlFor="login-password" className="mt-4 block text-sm font-medium text-gray-300">
            Password
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={field}
          />
          <button
            type="submit"
            disabled={busy !== null}
            className="mt-5 flex min-h-[44px] w-full items-center justify-center rounded-md bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:opacity-50"
          >
            {busy === 'password' ? 'Signing in…' : 'Sign in'}
          </button>
        </form>}

        {personas.length > 0 && (
          <section aria-labelledby="demo-heading" data-testid="demo-signin" className="rounded-lg border border-dashed border-violet-500/50 bg-violet-500/[0.04] p-4 sm:p-5">
            <h2 id="demo-heading" className="flex items-center gap-2 text-sm font-semibold text-gray-100">
              <OriginIcon origin="test" detail="demo accounts" />
              {current ? 'Switch demo account' : 'Try the demo'}
            </h2>
            <p className="mt-1 text-xs text-gray-400">
              Built-in demo accounts — no password needed. Each one shows the system as that role sees it.
            </p>
            <ul className="mt-3 space-y-2">
              {personas.map((p) => (
                <li key={p.key}>
                  <button
                    type="button"
                    data-testid={`demo-signin-${p.key}`}
                    disabled={busy !== null || current?.personaKey === p.key}
                    aria-current={current?.personaKey === p.key ? 'true' : undefined}
                    onClick={() => void send('/api/auth/demo', { persona: p.key }, p.key)}
                    className="flex min-h-[44px] w-full items-start gap-3 rounded-md border border-gray-700 bg-[#111118] px-3 py-2.5 text-left transition-colors hover:border-gray-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
                  >
                    <OriginIcon origin="test" detail="a demo account" className="mt-0.5" />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-gray-100">
                        {busy === p.key
                          ? current ? 'Switching…' : 'Signing in…'
                          : current?.personaKey === p.key
                            ? `Demo ${p.label} — signed in now`
                            : current ? `Switch to demo ${p.label}` : `Sign in as demo ${p.label}`}
                      </span>
                      <span className="mt-0.5 block text-xs text-gray-400">{p.description}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
