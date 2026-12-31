/** Small helpers shared by the identity route handlers. SERVER ONLY. */
import { NextResponse } from 'next/server';
import { sessionInfo } from '@/lib/platform/getSession';
import { toErrorResponse } from '@/lib/platform';
import { clearedSessionCookie, sessionCookie } from './cookie';
import { RateLimitedError, type StartedSession } from './service';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const badRequest = (message: string) => NextResponse.json({ error: message }, { status: 400, headers: NO_STORE });
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/** The answer to a successful sign-in: who is signed in, and the session cookie. The token is in the cookie only. */
export function signedInResponse(started: StartedSession, request: Request): NextResponse {
  const res = NextResponse.json(sessionInfo(started.session), { headers: NO_STORE });
  res.cookies.set(sessionCookie(started.token, request));
  return res;
}

export function signedOutResponse(request: Request): NextResponse {
  const res = NextResponse.json({ ok: true }, { headers: NO_STORE });
  res.cookies.set(clearedSessionCookie(request));
  return res;
}

/** Maps the identity errors to their status; anything else is logged and answered as 500 (or 503 without a database). */
export function authErrorResponse(err: unknown, what: string): Response {
  const known = toErrorResponse(err);
  if (known) {
    if (err instanceof RateLimitedError) known.headers.set('Retry-After', String(err.retryAfterSeconds));
    return known;
  }
  console.error(`${what} failed:`, err);
  return NextResponse.json({ error: 'Something went wrong. Try again in a moment.' }, { status: 500, headers: NO_STORE });
}
