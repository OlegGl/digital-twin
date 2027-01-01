'use client';

import { useCallback, useEffect, useState } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import { ACTION_LABELS, PERMISSIONS, ROLES, ROLE_LABELS, type Role } from '@/lib/platform';
import type { UserSummary } from '@/lib/auth/service';

const input =
  'mt-1 block w-full rounded-md border border-gray-700 bg-[#0a0a0f] px-3 py-2 text-sm text-gray-100 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400';
const smallButton =
  'inline-flex min-h-[36px] items-center justify-center rounded-md border border-gray-700 px-2.5 text-xs font-medium text-gray-200 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-40';

const STATUS: Record<UserSummary['status'], { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'border-green-500/40 bg-green-500/10 text-green-300' },
  invited: { label: 'Invited — has not signed in yet', tone: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  disabled: { label: 'Disabled', tone: 'border-red-500/40 bg-red-500/10 text-red-300' },
};

function when(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

interface Secret {
  email: string;
  password: string;
  reason: 'created' | 'reset';
}

export default function UsersAdmin({ currentUserId }: { currentUserId: string }) {
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<{ name: string; email: string; role: Role }>({ name: '', email: '', role: 'viewer' });

  const load = useCallback(async () => {
    const { ok, data } = await call('/api/users', 'GET');
    if (ok) setUsers(data.users as UserSummary[]);
    else setError((data.error as string) ?? 'Could not load the users');
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load from the API
    void load();
  }, [load]);

  /** Runs one change, then reloads the list. */
  async function change(key: string, run: () => Promise<{ ok: boolean; data: Record<string, unknown> }>, done: (data: Record<string, unknown>) => void) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const { ok, data } = await run();
      if (ok) done(data);
      else setError((data.error as string) ?? 'The change was not saved');
      await load();
    } catch {
      setError('Could not reach the server');
    }
    setBusy(null);
  }

  const addUser = (e: React.FormEvent) => {
    e.preventDefault();
    void change('add', () => call('/api/users', 'POST', draft), (data) => {
      setSecret({ email: draft.email.trim().toLowerCase(), password: data.temporaryPassword as string, reason: 'created' });
      setDraft({ name: '', email: '', role: 'viewer' });
      setAdding(false);
    });
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4" data-testid="users-admin">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-100">Users</h2>
          <p className="mt-0.5 text-sm text-gray-400">Who can sign in to this organisation, and what each person may do.</p>
        </div>
        <button
          type="button"
          data-testid="add-user"
          onClick={() => setAdding((v) => !v)}
          aria-expanded={adding}
          className="inline-flex min-h-[40px] items-center rounded-md bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
        >
          {adding ? 'Cancel' : 'Add user'}
        </button>
      </div>

      {error && (
        <p role="alert" data-testid="users-error" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" data-testid="users-notice" className="rounded-md border border-gray-700 bg-[#111118] px-3 py-2 text-sm text-gray-200">
          {notice}
        </p>
      )}

      {secret && (
        <div role="status" data-testid="temporary-password" className="rounded-lg border border-gray-600 bg-[#111118] p-4">
          <p className="text-sm font-medium text-gray-100">
            {secret.reason === 'created' ? 'User created.' : 'Password reset.'} Temporary password for {secret.email}:
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-2">
            <code data-testid="temporary-password-value" className="select-all rounded bg-[#0a0a0f] px-3 py-2 font-mono text-sm text-gray-100">
              {secret.password}
            </code>
            <button type="button" className={smallButton} onClick={() => void navigator.clipboard?.writeText(secret.password)}>
              Copy
            </button>
            <button type="button" className={smallButton} onClick={() => setSecret(null)}>
              Done
            </button>
          </p>
          <p className="mt-2 text-xs text-gray-400">
            It is shown only this once — it is not stored and cannot be shown again. Pass it on privately; the person can change it after signing in
            (account menu → Change password).
          </p>
        </div>
      )}

      {adding && (
        <form onSubmit={addUser} data-testid="add-user-form" className="grid gap-3 rounded-lg border border-gray-800 bg-[#111118] p-4 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
          <label className="block text-sm font-medium text-gray-300">
            Name
            <input required maxLength={100} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={input} autoComplete="off" />
          </label>
          <label className="block text-sm font-medium text-gray-300">
            Email
            <input required type="email" maxLength={200} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} className={input} autoComplete="off" />
          </label>
          <label className="block text-sm font-medium text-gray-300">
            Role
            <select value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as Role })} className={input}>
              {ROLES.map((r) => (
                <option key={r} value={r}>{ROLE_LABELS[r]}</option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={busy !== null} className="inline-flex min-h-[40px] items-center justify-center rounded-md bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:opacity-50">
            {busy === 'add' ? 'Creating…' : 'Create'}
          </button>
          <p className="text-xs text-gray-400 sm:col-span-4">
            {ROLE_LABELS[draft.role]} may: {PERMISSIONS[draft.role].map((a) => ACTION_LABELS[a].toLowerCase()).join('; ')}. A temporary password is generated and shown once.
          </p>
        </form>
      )}

      {!users ? (
        !error && <p className="text-sm text-gray-400">Loading users…</p>
      ) : (
        <ul className="space-y-2" data-testid="users-list">
          {users.map((u) => {
            const self = u.id === currentUserId;
            const locked = u.builtIn || self;
            const lockedWhy = u.builtIn ? 'Built-in demo accounts cannot be changed' : self ? 'You cannot change your own role or status' : undefined;
            return (
              <li key={u.id} data-testid="user-row" data-user-email={u.email} className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-gray-100">
                      <span className="truncate">{u.name}</span>
                      {u.builtIn && (
                        <span className="inline-flex items-center gap-1 text-xs font-normal text-gray-400">
                          <OriginIcon origin="test" detail="a built-in demo account" /> Built-in demo account
                        </span>
                      )}
                      {self && <span className="text-xs font-normal text-gray-400">(you)</span>}
                    </p>
                    <p className="truncate text-xs text-gray-400">{u.email}</p>
                  </div>
                  <span data-testid="user-status" className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS[u.status].tone}`}>
                    {STATUS[u.status].label}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-3">
                  <label className="block text-xs text-gray-400">
                    Role
                    <select
                      data-testid="user-role-select"
                      value={u.role}
                      disabled={locked || busy !== null}
                      title={lockedWhy}
                      onChange={(e) => {
                        const role = e.target.value as Role;
                        void change(`role:${u.id}`, () => call(`/api/users/${u.id}`, 'PATCH', { role }), () => setNotice(`${u.name} is now ${ROLE_LABELS[role]}.`));
                      }}
                      className="mt-1 block min-h-[36px] rounded-md border border-gray-700 bg-[#0a0a0f] px-2 text-sm text-gray-100 focus:border-blue-400 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                      ))}
                    </select>
                  </label>
                  <p className="text-xs text-gray-400">
                    Last sign-in: <span className="text-gray-300">{when(u.lastLoginAt)}</span>
                    <br />
                    Open sessions: <span className="text-gray-300">{u.activeSessions}</span>
                  </p>
                  <div className="ml-auto flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={smallButton}
                      disabled={locked || busy !== null}
                      title={lockedWhy}
                      onClick={() =>
                        void change(`status:${u.id}`, () => call(`/api/users/${u.id}`, 'PATCH', { status: u.status === 'disabled' ? 'active' : 'disabled' }), () =>
                          setNotice(u.status === 'disabled' ? `${u.name} can sign in again.` : `${u.name} was disabled and signed out.`),
                        )
                      }
                    >
                      {u.status === 'disabled' ? 'Enable' : 'Disable'}
                    </button>
                    <button
                      type="button"
                      className={smallButton}
                      disabled={u.builtIn || busy !== null}
                      title={u.builtIn ? 'Built-in demo accounts have no password' : undefined}
                      onClick={() => {
                        if (!window.confirm(`Set a new temporary password for ${u.name}? Their current password stops working and they are signed out.`)) return;
                        void change(`reset:${u.id}`, () => call(`/api/users/${u.id}`, 'POST', { action: 'reset-password' }), (data) =>
                          setSecret({ email: u.email, password: data.temporaryPassword as string, reason: 'reset' }),
                        );
                      }}
                    >
                      Reset password
                    </button>
                    <button
                      type="button"
                      className={smallButton}
                      disabled={u.builtIn || busy !== null || u.activeSessions === 0}
                      title={u.builtIn ? 'Built-in demo accounts are shared by every visitor of the demo' : undefined}
                      onClick={() =>
                        void change(`revoke:${u.id}`, () => call(`/api/users/${u.id}`, 'POST', { action: 'revoke-sessions' }), (data) =>
                          setNotice(`${u.name}: ${data.revoked} ${data.revoked === 1 ? 'session' : 'sessions'} ended${self ? ' (not this one)' : ''}.`),
                        )
                      }
                    >
                      Sign out everywhere
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
