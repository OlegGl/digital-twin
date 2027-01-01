/**
 * The request gate's decision, as a pure function (the Next.js part is
 * `src/proxy.ts`). Every request that is not exempt needs a valid session:
 * a page request without one goes to the sign-in page, an API request gets 401.
 */
export type GateDecision =
  | { kind: 'allow' }
  /** No valid session, API request: answer 401 JSON. */
  | { kind: 'unauthorized' }
  /** No valid session, page request: redirect to `location` (the sign-in page, with the return URL). */
  | { kind: 'redirect'; location: string }
  /** The session could not be checked (the database did not answer): 503 for an API, the sign-in page otherwise. */
  | { kind: 'unavailable'; api: boolean; location: string };

export interface GateRequest {
  method: string;
  pathname: string;
  /** Query string including the leading "?", or "". */
  search?: string;
}

export const LOGIN_PATH = '/login';

/** Paths that never need a session. */
export function isExempt({ method, pathname }: GateRequest): boolean {
  // The sign-in page, and the endpoints it talks to.
  if (pathname === LOGIN_PATH || pathname.startsWith('/api/auth/')) return true;
  // Answers "nobody" (200, session: null) for a signed-out caller — the sign-in page asks it.
  if (pathname === '/api/session') return true;
  // Machine-to-machine: gateways post readings with their API key, not a browser session.
  if (method.toUpperCase() === 'POST' && /^\/api\/ingest(\/|$)/.test(pathname)) return true;
  // Machine-to-machine: a maintenance system reports work-order changes with its own token.
  if (method.toUpperCase() === 'POST' && /^\/api\/workorders\/webhook\/[^/]+$/.test(pathname)) return true;
  // Framework assets, and the public images / fonts at the site root (never a page: pages are not files).
  if (pathname.startsWith('/_next/') || pathname === '/favicon.ico' || pathname === '/robots.txt') return true;
  if (/^\/[^/]+\.(svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf)$/i.test(pathname)) return true;
  return false;
}

/** Requests answered with a status code and JSON rather than a redirect. */
export function isApiRequest({ pathname }: GateRequest): boolean {
  return pathname.startsWith('/api/') || /\.json$/i.test(pathname);
}

/**
 * Where to send someone after signing in: only a path on this site.
 * Anything else (another origin, a scheme-relative URL, a backslash trick) becomes "/".
 */
export function safeReturnPath(next: unknown): string {
  if (typeof next !== 'string' || next.length > 2000) return '/';
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\') || /[\u0000-\u001f]/.test(next)) return '/';
  if (next === LOGIN_PATH || next.startsWith(`${LOGIN_PATH}?`) || next.startsWith('/api/')) return '/';
  return next;
}

export function loginLocation(req: GateRequest, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  const back = safeReturnPath(`${req.pathname}${req.search ?? ''}`);
  if (back !== '/') params.set('next', back);
  const query = params.toString();
  return query ? `${LOGIN_PATH}?${query}` : LOGIN_PATH;
}

/**
 * Decides one request. `hasValidSession` is only called when it matters;
 * it may throw when the session store does not answer.
 */
export async function decideGate(
  req: GateRequest,
  hasValidSession: () => Promise<boolean>,
  options: { enforced?: boolean } = {},
): Promise<GateDecision> {
  if (options.enforced === false) return { kind: 'allow' };
  if (isExempt(req)) return { kind: 'allow' };
  let ok: boolean;
  try {
    ok = await hasValidSession();
  } catch {
    return { kind: 'unavailable', api: isApiRequest(req), location: loginLocation(req, { error: 'unavailable' }) };
  }
  if (ok) return { kind: 'allow' };
  return isApiRequest(req) ? { kind: 'unauthorized' } : { kind: 'redirect', location: loginLocation(req) };
}
