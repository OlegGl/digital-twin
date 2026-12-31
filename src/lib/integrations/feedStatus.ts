/**
 * The built-in public feeds as integrations: every read of a source
 * (`src/lib/realworld/sources.ts`) reports here, and the feed's integration
 * row gets its `last_received_at` / `status` / `last_error`.
 *
 * There is no background worker: a feed is read when a page asks for it, and
 * its loader runs at most once per cache period — so this writes at most once
 * per cache period per server instance, never once per page view. Without a
 * database, or when the database is unreachable, it does nothing and the
 * feeds behave exactly as before.
 */
import type { Integration, IntegrationError } from '@/lib/platform';
import { FEED_SOURCES, feedIntegrationId, type FeedSource } from './connectors';
import type { IntegrationStore } from './store';

/** Prefixes of the cache keys in `sources.ts` → feed source. */
const KEY_SOURCE: Record<string, FeedSource> = {
  weather: 'weather',
  incidents: 'incidents',
  outages: 'outages',
  quakes: 'earthquakes',
  energy: 'energy',
  permits: 'permits',
};

/** `weather|2200-westlake` → the feed's integration id; null for anything else. */
export function feedIntegrationIdForKey(cacheKey: string): string | null {
  const [prefix, buildingId] = cacheKey.split('|');
  const source = KEY_SOURCE[prefix];
  return source && buildingId ? feedIntegrationId(buildingId, source) : null;
}

export type FeedOutcome = { status: 'ok'; fetchedAt: string } | { status: 'unavailable'; error: string };

/** A status write may take this long; after that the feed's own result is returned regardless. */
export const NOTE_TIMEOUT_MS = 1500;

type NoteStore = Pick<IntegrationStore, 'noteResult'>;
let storeOverride: NoteStore | null | undefined;

/** Tests: inject a store (or `null` for "no database"); `undefined` restores the default. */
export function setFeedStatusStore(store: NoteStore | null | undefined): void {
  storeOverride = store;
}

async function defaultStore(): Promise<NoteStore | null> {
  if (storeOverride !== undefined) return storeOverride;
  if (!process.env.DATABASE_URL) return null;
  return (await import('./pgStore')).pgIntegrationStore;
}

function errorCode(message: string): string | null {
  const http = /^HTTP (\d{3})/.exec(message);
  if (http) return http[1];
  return /timeout|timed out|aborted/i.test(message) ? 'timeout' : null;
}

/**
 * Records the result of one read of a public feed. Never throws, never
 * rejects, and gives up after `NOTE_TIMEOUT_MS`.
 */
export async function noteFeedResult(cacheKey: string, outcome: FeedOutcome, now: number = Date.now()): Promise<void> {
  const id = feedIntegrationIdForKey(cacheKey);
  if (!id) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async () => {
      const store = await defaultStore();
      if (!store) return;
      const at = new Date(now).toISOString();
      const error: IntegrationError | null =
        outcome.status === 'ok' ? null : { message: outcome.error.slice(0, 300), at, code: errorCode(outcome.error) };
      await store.noteResult(id, outcome.status === 'ok' ? outcome.fetchedAt : at, error);
    })();
    work.catch(() => undefined);
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, NOTE_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    console.warn('integrations: feed status not recorded:', err instanceof Error ? err.message : err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The feed source an integration row stands for. */
export function feedSourceOf(integration: Pick<Integration, 'kind' | 'config'>): FeedSource | null {
  const source = integration.config?.source;
  return integration.kind === 'public-feed' && typeof source === 'string' && (FEED_SOURCES as readonly string[]).includes(source)
    ? (source as FeedSource)
    : null;
}
