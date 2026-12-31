/** The session cookie's attributes — one place. SERVER ONLY. */
import { SESSION_COOKIE } from '@/lib/platform';
import { SESSION_ABSOLUTE_MS } from './service';

export interface SessionCookie {
  name: string;
  value: string;
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
  maxAge: number;
}

/**
 * HttpOnly (scripts cannot read it), SameSite=Lax (not sent on cross-site
 * POSTs), Secure everywhere except plain-http local development — a browser
 * would otherwise refuse to send it to `http://localhost`-style test hosts.
 * The cookie outlives the server-side idle expiry on purpose: the `sessions`
 * row decides whether it is still valid.
 */
export function sessionCookie(token: string, request?: { url: string; headers: Headers }): SessionCookie {
  return {
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    secure: isSecureRequest(request),
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
  };
}

export function clearedSessionCookie(request?: { url: string; headers: Headers }): SessionCookie {
  return { ...sessionCookie('', request), maxAge: 0 };
}

function isSecureRequest(request?: { url: string; headers: Headers }): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  if (!request) return false;
  const forwarded = request.headers.get('x-forwarded-proto');
  if (forwarded) return forwarded.split(',')[0].trim() === 'https';
  return request.url.startsWith('https:');
}

/** The caller's address and browser, for the session row and the audit trail. */
export function requestContext(request: { headers: Headers }): { ip: string | null; userAgent: string | null } {
  const forwarded = request.headers.get('x-forwarded-for');
  const ip = forwarded ? forwarded.split(',')[0].trim() : request.headers.get('x-real-ip');
  return { ip: ip && ip.length <= 64 ? ip : null, userAgent: request.headers.get('user-agent') };
}
