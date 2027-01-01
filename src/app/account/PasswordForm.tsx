'use client';

import { useState } from 'react';
import { MIN_PASSWORD_LENGTH } from '@/lib/auth/passwordRules';

const field =
  'mt-1 block w-full rounded-md border border-gray-700 bg-[#0a0a0f] px-3 py-2.5 text-sm text-gray-100 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400';

export default function PasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== again) return setMessage({ ok: false, text: 'The two new passwords are not the same.' });
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ current, next }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.ok) {
        setCurrent('');
        setNext('');
        setAgain('');
        setMessage({ ok: true, text: 'Password changed. Your other devices were signed out.' });
      } else setMessage({ ok: false, text: data.error ?? 'The password was not changed.' });
    } catch {
      setMessage({ ok: false, text: 'Could not reach the server.' });
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="rounded-lg border border-gray-800 bg-[#111118] p-4 sm:p-5" data-testid="password-form">
      <h2 className="text-sm font-semibold text-gray-100">Change password</h2>
      {message && (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={`mt-3 rounded-md border px-3 py-2 text-sm ${message.ok ? 'border-green-500/40 bg-green-500/10 text-green-200' : 'border-red-500/40 bg-red-500/10 text-red-200'}`}
        >
          {message.text}
        </p>
      )}
      <label className="mt-4 block text-sm font-medium text-gray-300">
        Current password
        <input type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={field} />
      </label>
      <label className="mt-4 block text-sm font-medium text-gray-300">
        New password (at least {MIN_PASSWORD_LENGTH} characters)
        <input type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={field} />
      </label>
      <label className="mt-4 block text-sm font-medium text-gray-300">
        New password again
        <input type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={field} />
      </label>
      <button
        type="submit"
        disabled={busy}
        className="mt-5 flex min-h-[44px] w-full items-center justify-center rounded-md bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:opacity-50"
      >
        {busy ? 'Saving…' : 'Change password'}
      </button>
    </form>
  );
}
