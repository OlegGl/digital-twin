/** The browser client: one call per route, the right address and method, and errors the screens can show. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SimulationApiError, createSimulation, deleteSimulation, duplicateSimulation, exportUrl, getCatalog, getRun, getSimulation, listRuns,
  listSimulations, restoreStarters, runSimulationNow, updateSimulation,
} from '@/lib/simulations/client';
import { FROM_NOW_48H } from './simulations-helpers';

afterEach(() => vi.unstubAllGlobals());

function stub(status = 200, body: unknown = {}) {
  const calls: Array<{ url: string; method: string; body: unknown; contentType: string | null; cache: unknown; credentials: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({
      url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined,
      contentType: new Headers(init.headers).get('Content-Type'), cache: init.cache, credentials: init.credentials,
    });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }));
  return calls;
}

describe('the simulation client', () => {
  it('calls each route at its address with its method', async () => {
    const calls = stub();
    const input = { name: 'n', window: FROM_NOW_48H, items: [] };
    await listSimulations('b 1');
    await getCatalog('b 1');
    await createSimulation({ buildingId: 'b1', ...input });
    await restoreStarters('b1');
    await getSimulation('s/1');
    await updateSimulation('s1', input);
    await deleteSimulation('s1');
    await duplicateSimulation('s1');
    await listRuns('s1');
    await runSimulationNow('s1');
    await getRun('s1', 'r 1');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/simulations?buildingId=b%201',
      'GET /api/simulations/catalog?buildingId=b%201',
      'POST /api/simulations',
      'POST /api/simulations/restore-starters',
      'GET /api/simulations/s%2F1',
      'PUT /api/simulations/s1',
      'DELETE /api/simulations/s1',
      'POST /api/simulations/s1/duplicate',
      'GET /api/simulations/s1/runs',
      'POST /api/simulations/s1/runs',
      'GET /api/simulations/s1/runs/r%201',
    ]);
    expect(calls[2].body).toEqual({ buildingId: 'b1', ...input });
    expect(calls[3].body).toEqual({ buildingId: 'b1' });
    expect(calls[5].body).toEqual(input);
    expect(calls[9].body).toBeUndefined();
    // A body is JSON; nothing is cached; the session cookie goes along.
    expect(calls.map((c) => c.contentType)).toEqual([null, null, 'application/json', 'application/json', null, 'application/json', null, null, null, null, null]);
    expect(calls.every((c) => c.cache === 'no-store' && c.credentials === 'same-origin')).toBe(true);
    expect(exportUrl('s1', 'r 1', 'csv')).toBe('/api/simulations/s1/runs/r%201/export?format=csv');
    expect(exportUrl('s1', 'r1', 'json')).toBe('/api/simulations/s1/runs/r1/export?format=json');
  });

  it('returns what the server answered', async () => {
    stub(200, { buildingId: 'b1', simulations: [{ id: 's1' }] });
    expect(await listSimulations('b1')).toEqual({ buildingId: 'b1', simulations: [{ id: 's1' }] });
  });

  it('throws an error with the server’s sentence, its status and the issues to show next to the items', async () => {
    const issues = [{ itemId: 'a', field: 'units', message: 'Aria Roof Boilers B-1/2 has 2 boilers, not 3.' }];
    stub(400, { error: 'Aria Roof Boilers B-1/2 has 2 boilers, not 3.', issues });
    const err = await createSimulation({ buildingId: 'b1', name: 'n', window: FROM_NOW_48H, items: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulationApiError);
    expect(err).toMatchObject({ message: 'Aria Roof Boilers B-1/2 has 2 boilers, not 3.', status: 400, issues, notFound: false });
  });

  it('tells "no model for this building" (404) apart, and copes with an answer that is not JSON', async () => {
    stub(404, { error: 'No behaviour model is configured for this building' });
    expect(await listSimulations('b1').catch((e: unknown) => e)).toMatchObject({ status: 404, notFound: true, issues: [] });
    stub(502, '<html>Bad gateway</html>');
    expect(await getSimulation('s1').catch((e: unknown) => e)).toMatchObject({ status: 502, message: 'The server answered 502', notFound: false });
  });
});
