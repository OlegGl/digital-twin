/**
 * The public feeds as integrations: every read of a source updates the feed's
 * integration (once per cache period), and the feeds keep working exactly as
 * before when there is no database or it is unreachable. Network mocked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEEDS, feedIntegrationId } from '@/lib/integrations/connectors';
import { feedIntegrationIdForKey, noteFeedResult, setFeedStatusStore } from '@/lib/integrations/feedStatus';
import { refreshStaleFeeds } from '@/lib/integrations/feeds';
import { createMemoryIntegrationStore } from '@/lib/integrations/memoryStore';
import { getRealWorldSite, type RealWorldSite } from '@/lib/realworld/site';
import { fetchEarthquakes, fetchEnergy, fetchOutages } from '@/lib/realworld/sources';
import { feedRow } from './integrations-helpers';

const base = getRealWorldSite('2200-westlake')!;
let n = 0;
// Each test uses its own building id so the sources' in-memory cache never carries over.
const site = (): RealWorldSite => ({ ...base, buildingId: `feed-test-${++n}` });

function mockFetch(handler: (url: string) => unknown) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const body = handler(url);
    if (body instanceof Error) throw body;
    if (body === undefined) return new Response('nope', { status: 503 });
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setFeedStatusStore(undefined);
});

describe('feed ↔ integration', () => {
  it('maps the sources\' cache keys to the seeded integration ids', () => {
    expect(feedIntegrationIdForKey('weather|2200-westlake')).toBe('feed-2200-westlake-weather');
    expect(feedIntegrationIdForKey('quakes|2200-westlake')).toBe(feedIntegrationId('2200-westlake', 'earthquakes'));
    expect(feedIntegrationIdForKey('nonsense|2200-westlake')).toBeNull();
    expect(Object.values(FEEDS).every((f) => f.pollSeconds >= 600)).toBe(true);
  });
});

describe('a successful read', () => {
  it('sets last_received_at and status ok, clears an earlier error, and counts a message', async () => {
    const s = site();
    const id = feedIntegrationId(s.buildingId, 'earthquakes');
    const store = createMemoryIntegrationStore([feedRow(id, { status: 'error', lastError: { message: 'HTTP 503', at: '2026-05-01T00:00:00.000Z', code: '503' } })]);
    setFeedStatusStore(store);
    mockFetch(() => ({ features: [] }));

    const result = await fetchEarthquakes(s);
    expect(result.status).toBe('ok');
    const row = store.integrations.get(id)!;
    expect(row.status).toBe('ok');
    expect(row.lastError).toBeNull();
    expect(row.lastReceivedAt).toBe(result.status === 'ok' ? result.fetchedAt : null);
    expect((await store.messageCounts('tenant-demo', Date.now()))[id]).toEqual({ lastHour: 1, lastDay: 1 });
  });

  it('writes at most once per cache period, however many pages ask', async () => {
    const s = site();
    const id = feedIntegrationId(s.buildingId, 'outages');
    const store = createMemoryIntegrationStore([feedRow(id)]);
    const note = vi.spyOn(store, 'noteResult');
    setFeedStatusStore(store);
    const calls = mockFetch(() => []);
    await Promise.all([fetchOutages(s), fetchOutages(s), fetchOutages(s)]);
    await fetchOutages(s);
    expect(calls).toHaveLength(1);
    expect(note).toHaveBeenCalledTimes(1);
  });
});

describe('a failed read', () => {
  it('records status error with the message and a code, and keeps the time of the last good read', async () => {
    const s = site();
    const id = feedIntegrationId(s.buildingId, 'energy');
    const store = createMemoryIntegrationStore([feedRow(id, { status: 'ok', lastReceivedAt: '2026-05-01T10:00:00.000Z' })]);
    setFeedStatusStore(store);
    mockFetch(() => undefined);

    const result = await fetchEnergy(s);
    expect(result).toMatchObject({ status: 'unavailable', error: 'HTTP 503' });
    const row = store.integrations.get(id)!;
    expect(row.status).toBe('error');
    expect(row.lastError).toMatchObject({ message: 'HTTP 503', code: '503' });
    expect(row.lastReceivedAt).toBe('2026-05-01T10:00:00.000Z');
  });
});

describe('without a database the feeds work exactly as before', () => {
  it('no database configured: the result is returned, nothing is attempted', async () => {
    setFeedStatusStore(null);
    mockFetch(() => ({ features: [] }));
    await expect(fetchEarthquakes(site())).resolves.toMatchObject({ status: 'ok', data: { items: [] } });
  });

  it('database unreachable: a good read is still returned as good, a failed one as failed', async () => {
    const store = createMemoryIntegrationStore([]);
    store.failing = true;
    setFeedStatusStore(store);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockFetch((url) => (url.includes('earthquake') ? { features: [] } : undefined));
    await expect(fetchEarthquakes(site())).resolves.toMatchObject({ status: 'ok' });
    await expect(fetchEnergy(site())).resolves.toMatchObject({ status: 'unavailable', error: 'HTTP 503' });
    warn.mockRestore();
  });

  it('a hanging database does not hold the feed back for long, and never rejects', async () => {
    setFeedStatusStore({ noteResult: () => new Promise(() => undefined) });
    vi.useFakeTimers();
    try {
      const done = noteFeedResult('weather|2200-westlake', { status: 'ok', fetchedAt: '2026-05-01T10:00:00.000Z' });
      await vi.advanceTimersByTimeAsync(2000);
      await expect(done).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a result for a key that is not a feed is ignored', async () => {
    const store = createMemoryIntegrationStore([]);
    const note = vi.spyOn(store, 'noteResult');
    setFeedStatusStore(store);
    await noteFeedResult('something|else', { status: 'ok', fetchedAt: '2026-05-01T10:00:00.000Z' });
    expect(note).not.toHaveBeenCalled();
  });

  it('a disabled row is left alone', async () => {
    const store = createMemoryIntegrationStore([feedRow('feed-b-weather', { status: 'disabled' })]);
    setFeedStatusStore(store);
    await noteFeedResult('weather|b', { status: 'ok', fetchedAt: '2026-05-01T10:00:00.000Z' });
    expect(store.integrations.get('feed-b-weather')).toMatchObject({ status: 'disabled', lastReceivedAt: null });
  });
});

describe('lazy refresh for the admin screen', () => {
  it('reads only the feeds whose copy is older than their cadence (or that failed)', async () => {
    const now = Date.parse('2026-05-01T12:00:00.000Z');
    const calls = mockFetch((url) => (url.includes('earthquake') ? { features: [] } : []));
    setFeedStatusStore(null);
    await refreshStaleFeeds([
      feedRow('a', { config: { source: 'earthquakes' }, expectedCadenceSeconds: 1200, lastReceivedAt: '2026-05-01T11:55:00.000Z', status: 'ok' }), // fresh: skipped
      feedRow('b', { config: { source: 'outages' }, expectedCadenceSeconds: 600, lastReceivedAt: '2026-05-01T11:00:00.000Z', status: 'ok' }), // old: read
      feedRow('c', { config: { source: 'nothing-known' } }), // unknown source: skipped
      feedRow('d', { kind: 'lorawan-webhook', config: {} }), // not a feed: skipped
    ], now);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('scl');
  });
});
