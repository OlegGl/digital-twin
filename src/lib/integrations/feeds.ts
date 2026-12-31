/**
 * Reading the built-in public feeds on request, for the admin screen.
 * SERVER ONLY (it calls the outside sources).
 */
import { ageSeconds, type Integration } from '@/lib/platform';
import { getRealWorldSite, type RealWorldSite } from '@/lib/realworld/site';
import { fetchEarthquakes, fetchEnergy, fetchIncidents, fetchOutages, fetchPermits, fetchWeather } from '@/lib/realworld/sources';
import type { SourceResult } from '@/lib/realworld/types';
import type { FeedSource } from './connectors';
import { feedSourceOf } from './feedStatus';

const FETCHERS: Record<FeedSource, (site: RealWorldSite) => Promise<SourceResult<unknown>>> = {
  weather: fetchWeather,
  incidents: fetchIncidents,
  outages: fetchOutages,
  earthquakes: fetchEarthquakes,
  energy: fetchEnergy,
  permits: fetchPermits,
};

/** The admin list waits this long for slow publishers; whatever arrives later is recorded for the next look. */
export const REFRESH_WAIT_MS = 3500;

function readFeed(integration: Integration): Promise<SourceResult<unknown>> | null {
  const source = feedSourceOf(integration);
  const site = integration.buildingId ? getRealWorldSite(integration.buildingId) : null;
  return source && site ? FETCHERS[source](site) : null;
}

/**
 * Lazy refresh: re-reads every public feed whose stored copy is older than
 * its cadence (the fetchers themselves are cached, so this costs nothing when
 * a page has just read them). Each read records its own result. Never throws.
 */
export async function refreshStaleFeeds(integrations: Integration[], now: number = Date.now()): Promise<void> {
  const due = integrations.filter((i) => {
    if (i.kind !== 'public-feed' || i.status === 'disabled') return false;
    const age = ageSeconds(i.lastReceivedAt, now);
    return age === null || i.status === 'error' || age > (i.expectedCadenceSeconds ?? 300);
  });
  const reads = due.map(readFeed).filter((p): p is Promise<SourceResult<unknown>> => p !== null);
  if (reads.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(reads),
    new Promise((resolve) => {
      timer = setTimeout(resolve, REFRESH_WAIT_MS);
    }),
  ]);
  if (timer) clearTimeout(timer);
}

/** "Send test message" for a public feed: read it now and say what came back. */
export async function testFeed(integration: Integration): Promise<{ ok: boolean; detail: string }> {
  const read = readFeed(integration);
  if (!read) return { ok: false, detail: 'This feed is not configured for a known site.' };
  const result = await read;
  return result.status === 'ok'
    ? { ok: true, detail: `${result.source.name} answered. Read at ${result.fetchedAt}.` }
    : { ok: false, detail: `${result.source.name} did not answer: ${result.error}` };
}
