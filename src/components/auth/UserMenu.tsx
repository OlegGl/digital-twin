'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ROLE_LABELS } from '@/lib/platform';
import { useSession } from '@/lib/platform/client';
import { OriginIcon } from '@/components/DataOrigin';
import { signOut } from './signOut';

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(-2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';

/**
 * Who is signed in, and Sign out.
 *  - `bar` (default): a compact button for the top bar — initials always, the name
 *    and role beside it only where the bar has room (≥ 1280 px) — opening a small menu.
 *    The bar is full between 768 and about 860 px, so the button is at its smallest there;
 *  - `panel`: the same information laid out for the mobile menu.
 */
export default function UserMenu({ variant = 'bar', onNavigate }: { variant?: 'bar' | 'panel'; onNavigate?: () => void }) {
  const { session } = useSession();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  if (!session) return null;
  const { user } = session;
  const role = ROLE_LABELS[user.role];
  const leave = () => {
    setLeaving(true);
    void signOut();
  };

  const identity = (
    <div className="min-w-0">
      <p data-testid="user-name" className="flex items-center gap-1.5 truncate text-sm font-medium text-gray-100">
        <span className="truncate">{user.name}</span>
        {session.demo && <OriginIcon origin="test" detail="a built-in demo account" />}
      </p>
      <p data-testid="user-role" className="truncate text-xs text-gray-400">
        {role} · {session.tenantName}
      </p>
    </div>
  );
  const signOutButton = (
    <button
      type="button"
      data-testid="sign-out"
      onClick={leave}
      disabled={leaving}
      className="flex min-h-[44px] w-full items-center gap-2 rounded-md px-3 text-left text-sm font-medium text-gray-200 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
    >
      <svg className="h-4 w-4 text-gray-400" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
      </svg>
      {leaving ? 'Signing out…' : 'Sign out'}
    </button>
  );
  const passwordLink = !session.demo && (
    <Link
      href="/account"
      onClick={() => {
        setOpen(false);
        onNavigate?.();
      }}
      className="flex min-h-[44px] items-center rounded-md px-3 text-sm font-medium text-gray-200 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
    >
      Change password
    </Link>
  );

  // Demo visitors move between the personas often: one step to the page that switches directly.
  const switchLink = session.demo && (
    <a
      href="/login"
      data-testid="switch-demo-account"
      className="flex min-h-[44px] items-center gap-2 rounded-md px-3 text-sm font-medium text-gray-200 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
    >
      <OriginIcon origin="test" detail="built-in demo accounts" />
      Switch demo account
    </a>
  );

  if (variant === 'panel') {
    return (
      <div data-testid="user-panel" className="border-t border-gray-800/50 p-2">
        <div className="px-4 py-2">{identity}</div>
        {passwordLink}
        {switchLink}
        {signOutButton}
      </div>
    );
  }

  return (
    <div ref={root} className="relative flex-shrink-0">
      <button
        type="button"
        data-testid="user-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${user.name}, ${role}`}
        title={`${user.name} — ${role}`}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-md p-0 text-left lg:p-1 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
      >
        <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border border-gray-700 bg-[#1a1a28] text-[11px] font-semibold text-gray-200 lg:h-8 lg:w-8 lg:text-xs" aria-hidden="true">
          {initials(user.name)}
        </span>
        <span className="hidden max-w-[11rem] leading-tight xl:block">
          <span data-testid="nav-user-name" className="block truncate text-xs font-medium text-gray-200">{user.name}</span>
          <span data-testid="nav-user-role" className="block truncate text-[11px] text-gray-400">{role}</span>
        </span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-50 mt-2 w-64 rounded-lg border border-gray-800 bg-[#111118] p-2 shadow-xl">
          <div className="border-b border-gray-800/60 px-3 pb-2 pt-1">
            {identity}
            <p className="mt-0.5 truncate text-xs text-gray-500">{user.email}</p>
          </div>
          <div className="pt-1">
            {passwordLink}
            {switchLink}
            {signOutButton}
          </div>
        </div>
      )}
    </div>
  );
}
