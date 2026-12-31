'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import Nav from '@/components/Nav';
import { fetchSessionInfo } from '@/lib/platform/client';

/** How often an open page checks that it is still signed in (it also checks when the tab regains focus). */
const CHECK_EVERY_MS = 5 * 60_000;

/**
 * The top bar. On the sign-in page there is nobody to show a building or
 * alerts to, so only the product name is shown. Everywhere else it is the
 * normal bar, and the page goes back to sign-in when its session has ended
 * (expired, revoked, or signed out in another tab).
 */
export default function AppNav() {
  const pathname = usePathname();
  const onLogin = pathname === '/login';

  useEffect(() => {
    if (onLogin) return;
    let stopped = false;
    const toLogin = () => {
      if (stopped) return;
      const back = `${window.location.pathname}${window.location.search}`;
      window.location.assign(back === '/' ? '/login' : `/login?next=${encodeURIComponent(back)}`);
    };
    // On load: the answer every component shares (one request per page).
    fetchSessionInfo().then((info) => !info.session && toLogin(), () => {});
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
        if (!res.ok) return;
        const info = (await res.json()) as { session: unknown };
        if (!info.session) toLogin();
      } catch {
        // Offline or a server hiccup: say nothing; the next check decides.
      }
    };
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    window.addEventListener('focus', check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [onLogin]);

  if (onLogin) {
    return (
      <header className="flex h-14 items-center border-b border-gray-800 bg-[#111118] px-4 lg:px-6">
        <span className="text-lg font-bold tracking-tight text-white">
          <span className="text-blue-400">◆</span> Digital Twin
        </span>
      </header>
    );
  }
  return <Nav />;
}
