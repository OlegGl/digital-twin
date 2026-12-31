/**
 * The request gate (Next.js 16 "proxy", formerly middleware): runs before every
 * page and API route. Without a valid session a page request is sent to the
 * sign-in page (with the URL to come back to) and an API request gets 401 JSON.
 * The decision itself is `decideGate` in `src/lib/auth/gate.ts`.
 *
 * Route handlers check again (`guarded` / `requirePermission`) — the gate is
 * about being signed in at all, the handlers about what the user may do.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { auth, authEnforced } from '@/lib/auth';
import { decideGate } from '@/lib/auth/gate';
import { SESSION_COOKIE } from '@/lib/platform';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const decision = await decideGate(
    { method: request.method, pathname, search },
    async () => {
      const token = request.cookies.get(SESSION_COOKIE)?.value;
      return !!token && (await auth().resolveSession(token, { allowCached: true })) !== null;
    },
    { enforced: authEnforced() },
  );
  switch (decision.kind) {
    case 'allow':
      return NextResponse.next();
    case 'unauthorized':
      return NextResponse.json({ error: 'Sign in to continue', code: 'not-signed-in' }, { status: 401, headers: NO_STORE });
    case 'redirect':
      return NextResponse.redirect(new URL(decision.location, request.url));
    case 'unavailable':
      return decision.api
        ? NextResponse.json({ error: 'Sign-in is temporarily unavailable', code: 'auth-unavailable' }, { status: 503, headers: NO_STORE })
        : NextResponse.redirect(new URL(decision.location, request.url));
  }
}

export const config = {
  // Everything except the framework's own static files; the exemptions that
  // depend on the method or the path are decided in `isExempt`.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
