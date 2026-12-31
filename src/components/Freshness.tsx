'use client';

/**
 * How up to date a displayed value is — one element, used the same way
 * everywhere a value is shown:
 *
 *   fresh  quiet gray text                      "updated 3 min ago"
 *   late   amber clock icon + label             "Late — updated 12 min ago"
 *   stale  a prominent label with a warning icon "STALE — last update 2 h ago"
 *
 * The state is always carried by an icon and words, never by colour alone.
 */
import { useAlerts, useNow } from '@/lib/monitoring/client';
import { FEEDS, type FeedSource } from '@/lib/integrations/connectors';
import { presentFreshness, sensorFreshnessInput, type FreshnessInput } from '@/lib/integrations/sensorFreshness';
import { useRealWorld } from '@/lib/realworld/client';
import type { RealWorldResponse } from '@/lib/realworld/types';

function ClockIcon({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.6V8l2.4 1.6" />
    </svg>
  );
}

/** A clock struck through: the value has stopped being updated. */
function StaleIcon({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.6V8" />
      <path d="M2.6 2.6l10.8 10.8" />
    </svg>
  );
}

export interface FreshnessProps extends FreshnessInput {
  /** The word before the age: "updated" (default), "checked", "observed". */
  verb?: string;
  /** Tight rows: "3 min ago" / "Late · 12 min ago" / "STALE · 2 h ago" (the full text stays in the tooltip). */
  compact?: boolean;
  /** Epoch ms to measure the age against; defaults to a shared clock that ticks every 15 s. */
  now?: number;
  className?: string;
}

/** "updated 3 min ago", flagged when late, prominent when stale. */
export function Freshness({ verb = 'updated', compact = false, now, className = '', ...input }: FreshnessProps) {
  const ticking = useNow();
  // The shared clock is 0 while the page is still server-rendered: show nothing rather than a wrong age.
  const at = now ?? ticking;
  if (!at) return null;
  const view = presentFreshness(input, at, verb);
  const label = compact ? view.short : view.text;
  const common = {
    'data-testid': 'freshness',
    'data-freshness': view.status,
    title: view.text,
  } as const;

  if (view.status === 'stale') {
    return (
      <span
        {...common}
        role="status"
        className={`inline-flex max-w-full items-center gap-1 rounded border border-amber-400/70 bg-amber-500/20 font-semibold text-amber-100 ${compact ? 'px-1 text-[10px]' : 'px-1.5 py-0.5 text-[11px]'} ${className}`}
      >
        <StaleIcon className="h-3 w-3 flex-shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  }
  if (view.status === 'late') {
    return (
      <span {...common} className={`inline-flex max-w-full items-center gap-1 text-amber-300 ${compact ? 'text-[10px]' : 'text-[11px]'} ${className}`}>
        <ClockIcon className="h-3 w-3 flex-shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <span {...common} className={`inline-block max-w-full truncate text-gray-500 ${compact ? 'text-[10px]' : 'text-[11px]'} ${className}`}>
      {label}
    </span>
  );
}

/**
 * The freshness of one sensor's value. Reads the shared alerts store
 * (`useAlerts` — no extra request): a sensor on stored readings shows the age
 * of its last reading and goes late → STALE when it stops reporting (STALE
 * from the moment the "sensor offline" alert would be raised); a generated
 * test sensor shows the age of its last sample on the 5-minute grid.
 */
export function SensorFreshness({
  buildingId, sensorId, compact = false, className = '',
}: {
  buildingId: string | null | undefined;
  sensorId: string;
  compact?: boolean;
  className?: string;
}) {
  const { data } = useAlerts(buildingId);
  if (!data) return null;
  return <Freshness {...sensorFreshnessInput(data, sensorId)} compact={compact} className={className} />;
}

/** When a public feed's value was observed (the weather station's own time) or last checked (the others). */
export function FeedFreshness({
  data, topic, compact = false, className = '',
}: {
  data: Pick<RealWorldResponse, FeedSource> | null | undefined;
  topic: FeedSource;
  compact?: boolean;
  className?: string;
}) {
  const result = data?.[topic];
  if (!result || result.status !== 'ok') return null;
  const feed = FEEDS[topic];
  const observed = topic === 'weather' ? (result.data as { observedAt?: string }).observedAt : undefined;
  return observed && feed.observedCadenceSeconds ? (
    <Freshness observedAt={observed} expectedCadenceSeconds={feed.observedCadenceSeconds} origin="real" verb="observed" compact={compact} className={className} />
  ) : (
    <Freshness observedAt={result.fetchedAt} expectedCadenceSeconds={feed.pollSeconds} origin="real" verb="checked" compact={compact} className={className} />
  );
}

/**
 * The plant model's weather input: when the outdoor temperature it runs on was
 * observed. (The model holds the newest observation up to "now", so the time
 * comes from the weather feed itself.) Nothing when the model runs on generated weather.
 */
export function ModelWeatherFreshness({
  buildingId, usesRealWeather, className = '',
}: {
  buildingId: string;
  usesRealWeather: boolean;
  className?: string;
}) {
  const { data } = useRealWorld(usesRealWeather ? buildingId : null);
  const weather = data?.weather;
  if (!usesRealWeather || !weather || weather.status !== 'ok') return null;
  return (
    <Freshness
      observedAt={weather.data.observedAt}
      expectedCadenceSeconds={FEEDS.weather.observedCadenceSeconds}
      origin="real"
      verb="weather observed"
      className={className}
    />
  );
}
