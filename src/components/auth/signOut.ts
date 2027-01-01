'use client';

import { resetSessionCache } from '@/lib/platform/client';

/** Ends the session on the server, forgets it in the page, and shows the sign-in page. */
export async function signOut(): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    resetSessionCache();
    window.location.assign('/login');
  }
}
