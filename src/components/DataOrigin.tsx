import type { AlertsResponse } from '@/lib/monitoring/types';

/**
 * Where a figure comes from. Two marks, used the same way everywhere:
 *  - real: a green plug — read from a connected, real-world source;
 *  - test: a violet lab flask — generated test data, not from the building.
 * Violet is reserved for this mark and used for nothing else in the app.
 */
export type DataOrigin = 'real' | 'test';

const META: Record<DataOrigin, { label: string; hint: string; tone: string }> = {
  real: {
    label: 'Real data',
    hint: 'Real data, read from a live source',
    tone: 'text-green-400',
  },
  test: {
    label: 'Test data',
    hint: 'Test data: generated for the demo, not read from the building',
    tone: 'text-violet-400',
  },
};

function Glyph({ origin }: { origin: DataOrigin }) {
  if (origin === 'real') {
    // A plug: connected to a real source.
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="h-full w-full" aria-hidden="true">
        <path d="M5.5 1.5v3M10.5 1.5v3" />
        <path d="M3.5 4.5h9v2.5a4.5 4.5 0 0 1-9 0V4.5z" fill="currentColor" fillOpacity={0.25} />
        <path d="M8 11.5v3" />
      </svg>
    );
  }
  // A lab flask: test data.
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="h-full w-full" aria-hidden="true">
      <path d="M5.5 1.5h5" />
      <path d="M6.5 1.5v4.2L2.9 12.3a1.5 1.5 0 0 0 1.3 2.2h7.6a1.5 1.5 0 0 0 1.3-2.2L9.5 5.7V1.5" />
      <path d="M4.6 10h6.8l1.4 2.6a1 1 0 0 1-.9 1.4H4.1a1 1 0 0 1-.9-1.4L4.6 10z" fill="currentColor" fillOpacity={0.35} stroke="none" />
    </svg>
  );
}

/** The small mark placed beside a title or figure. */
export function OriginIcon({ origin, className = '', detail }: { origin: DataOrigin; className?: string; detail?: string }) {
  const m = META[origin];
  const text = detail ? `${m.hint} — ${detail}` : m.hint;
  return (
    <span
      role="img"
      data-testid="data-origin"
      data-origin={origin}
      aria-label={text}
      title={text}
      className={`inline-block h-3.5 w-3.5 flex-shrink-0 align-[-2px] ${m.tone} ${className}`}
    >
      <Glyph origin={origin} />
    </span>
  );
}

/** The key to the two marks, shown once per page. */
export function OriginLegend({ className = '' }: { className?: string }) {
  return (
    <span data-testid="origin-legend" className={`inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-400 ${className}`}>
      {(['real', 'test'] as const).map((o) => (
        <span key={o} className="inline-flex items-center gap-1" title={META[o].hint}>
          <span className={`inline-block h-3.5 w-3.5 ${META[o].tone}`}><Glyph origin={o} /></span>
          {META[o].label}
        </span>
      ))}
    </span>
  );
}

/** A sensor's readings are real only when the building feeds them in; otherwise they are generated. */
export function sensorOrigin(data: Pick<AlertsResponse, 'realSensorIds'> | null | undefined, sensorId: string): DataOrigin {
  return data?.realSensorIds?.includes(sensorId) ? 'real' : 'test';
}

/** The marks for a group of sensors: one when they agree, both when the group is mixed. */
export function SensorsOrigin({
  data, sensorIds, className = '',
}: {
  data: Pick<AlertsResponse, 'realSensorIds'> | null | undefined;
  sensorIds: Iterable<string>;
  className?: string;
}) {
  const real = new Set(data?.realSensorIds ?? []);
  let anyReal = false;
  let anyTest = false;
  for (const id of sensorIds) {
    if (real.has(id)) anyReal = true;
    else anyTest = true;
  }
  if (!anyReal && !anyTest) anyTest = true;
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      {anyReal && <OriginIcon origin="real" detail={anyTest ? 'some points here are fed by the building' : 'readings fed by the building'} />}
      {anyTest && <OriginIcon origin="test" detail={anyReal ? 'the other points here are generated' : undefined} />}
    </span>
  );
}
