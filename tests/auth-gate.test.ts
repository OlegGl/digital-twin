/** The request gate's decisions (src/lib/auth/gate.ts, used by src/proxy.ts). */
import { describe, expect, it, vi } from 'vitest';
import { decideGate, isApiRequest, isExempt, loginLocation, safeReturnPath } from '@/lib/auth/gate';

const signedOut = async () => false;
const signedIn = async () => true;
const get = (pathname: string, search = '') => ({ method: 'GET', pathname, search });

describe('request gate', () => {
  it('sends an unauthenticated page request to /login, keeping where it was going', async () => {
    expect(await decideGate(get('/'), signedOut)).toEqual({ kind: 'redirect', location: '/login' });
    expect(await decideGate(get('/dashboard'), signedOut)).toEqual({ kind: 'redirect', location: '/login?next=%2Fdashboard' });
    expect(await decideGate(get('/alerts', '?alert=a-1'), signedOut)).toEqual({ kind: 'redirect', location: '/login?next=%2Falerts%3Falert%3Da-1' });
    expect(await decideGate(get('/admin/users'), signedOut)).toEqual({ kind: 'redirect', location: '/login?next=%2Fadmin%2Fusers' });
    expect(await decideGate(get('/buildings/b-1/edit'), signedOut)).toMatchObject({ kind: 'redirect' });
  });

  it('answers an unauthenticated API request with 401, never a redirect', async () => {
    const requests = [
      ['GET', '/api/alerts'],
      ['POST', '/api/alerts/actions'],
      ['GET', '/api/buildings'],
      ['PUT', '/api/buildings/b-1'],
      ['DELETE', '/api/buildings/b-1'],
      ['POST', '/api/whatif'],
      ['GET', '/api/users'],
      ['GET', '/api/audit'],
      ['GET', '/api/telemetry'],
      ['POST', '/api/simulator'],
      ['GET', '/api/incidents'],
      ['POST', '/api/workorders'],
      ['GET', '/api/integrations'],
      ['GET', '/api/costs'],
      ['GET', '/buildings/2200-westlake.json'],
    ] as const;
    for (const [method, pathname] of requests) {
      expect(await decideGate({ method, pathname }, signedOut), `${method} ${pathname}`).toEqual({ kind: 'unauthorized' });
    }
  });

  it('lets a signed-in request through', async () => {
    for (const pathname of ['/', '/dashboard', '/admin', '/api/alerts', '/api/users']) {
      expect(await decideGate(get(pathname), signedIn)).toEqual({ kind: 'allow' });
    }
  });

  it('exempts the sign-in page, the auth endpoints, the session probe and static assets — without checking a session', async () => {
    const check = vi.fn(signedOut);
    const requests = [
      ['GET', '/login'],
      ['POST', '/api/auth/login'],
      ['POST', '/api/auth/demo'],
      ['POST', '/api/auth/logout'],
      ['GET', '/api/session'],
      ['GET', '/_next/static/chunks/app.js'],
      ['GET', '/favicon.ico'],
      ['GET', '/next.svg'],
    ] as const;
    for (const [method, pathname] of requests) {
      expect(await decideGate({ method, pathname }, check), `${method} ${pathname}`).toEqual({ kind: 'allow' });
    }
    expect(check).not.toHaveBeenCalled();
  });

  it('exempts machine-to-machine ingestion (POST only — it keeps its own API-key check)', async () => {
    expect(isExempt({ method: 'POST', pathname: '/api/ingest' })).toBe(true);
    expect(isExempt({ method: 'POST', pathname: '/api/ingest/lorawan' })).toBe(true);
    expect(isExempt({ method: 'post', pathname: '/api/ingest' })).toBe(true);
    expect(isExempt({ method: 'GET', pathname: '/api/ingest' })).toBe(false);
    expect(isExempt({ method: 'GET', pathname: '/api/ingest/status' })).toBe(false);
    expect(isExempt({ method: 'POST', pathname: '/api/workorders/webhook/mock' })).toBe(true);
    expect(isExempt({ method: 'GET', pathname: '/api/workorders/webhook/mock' })).toBe(false);
    expect(isExempt({ method: 'POST', pathname: '/api/workorders' })).toBe(false);
    expect(isExempt({ method: 'POST', pathname: '/api/ingestion-other' })).toBe(false);
    expect(await decideGate({ method: 'GET', pathname: '/api/ingest/status' }, signedOut)).toEqual({ kind: 'unauthorized' });
  });

  it('does not exempt look-alikes', () => {
    const paths = ['/login/other', '/loginx', '/api/authx', '/api/auth', '/api/session/other', '/incidents/a.png', '/admin/logo.svg', '/api/files/x.png'];
    for (const pathname of paths) {
      expect(isExempt({ method: 'GET', pathname }), pathname).toBe(false);
    }
  });

  it('when the session cannot be checked: 503 for an API, the sign-in page for a page', async () => {
    const broken = async () => {
      throw new Error('database unreachable');
    };
    expect(await decideGate(get('/api/alerts'), broken)).toMatchObject({ kind: 'unavailable', api: true });
    expect(await decideGate(get('/dashboard'), broken)).toEqual({ kind: 'unavailable', api: false, location: '/login?error=unavailable&next=%2Fdashboard' });
  });

  it('is off only where sign-in is not enforced (a development process without a database)', async () => {
    expect(await decideGate(get('/api/alerts'), signedOut, { enforced: false })).toEqual({ kind: 'allow' });
    expect(await decideGate(get('/api/alerts'), signedOut, { enforced: true })).toEqual({ kind: 'unauthorized' });
  });

  it('classifies API requests', () => {
    expect(isApiRequest(get('/api/x'))).toBe(true);
    expect(isApiRequest(get('/buildings/index.json'))).toBe(true);
    expect(isApiRequest(get('/buildings'))).toBe(false);
  });

  it('only ever returns to a path on this site', () => {
    expect(safeReturnPath('/alerts?alert=1')).toBe('/alerts?alert=1');
    const backslash = String.fromCharCode(92);
    const bad = [
      'https://evil.example/',
      '//evil.example',
      `/${backslash}evil.example`,
      'javascript:alert(1)',
      'dashboard',
      '',
      undefined,
      null,
      5,
      '/login',
      '/login?next=/x',
      '/api/auth/logout',
      `/${'a'.repeat(3000)}`,
      `/a${String.fromCharCode(10)}b`,
    ];
    for (const value of bad) expect(safeReturnPath(value), String(value)).toBe('/');
    expect(loginLocation(get('/login'))).toBe('/login');
  });
});
