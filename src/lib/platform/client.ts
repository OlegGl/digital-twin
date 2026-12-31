'use client';

/**
 * Who is signed in, for client components. One request per page load, shared
 * by every component that asks.
 *
 * Hiding a control with `can()` is a convenience only — the server checks
 * every action again with `requirePermission`.
 */
import { useEffect, useState } from 'react';
import { can as roleCan, type Action, type Role } from './roles';
import type { Session, SessionInfo } from './session';

let pending: Promise<SessionInfo> | null = null;
let cached: SessionInfo | null = null;

async function load(): Promise<SessionInfo> {
  const res = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new Error(`GET /api/session → ${res.status}`);
  return (await res.json()) as SessionInfo;
}

/** Fetches the session once and remembers it for the life of the page. */
export function fetchSessionInfo(): Promise<SessionInfo> {
  if (!pending) {
    pending = load()
      .then((info) => (cached = info))
      .catch((err) => {
        pending = null;
        throw err;
      });
  }
  return pending;
}

/** Forget the remembered session (after sign-in or sign-out) so the next `useSession` asks again. */
export function resetSessionCache(): void {
  pending = null;
  cached = null;
}

export interface UseSession {
  /** null while loading, when signed out, or when the request failed. */
  session: Session | null;
  role: Role | null;
  /** True until the first answer (or failure) is in. */
  loading: boolean;
  /** Whether the signed-in user may perform `action`. False while loading. */
  can(action: Action): boolean;
}

export function useSession(): UseSession {
  const [info, setInfo] = useState<SessionInfo | null>(cached);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetchSessionInfo().then(
      (i) => live && setInfo(i),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  const session = info?.session ?? null;
  const role = session?.user.role ?? null;
  return { session, role, loading: !info && !failed, can: (action) => roleCan(role, action) };
}
