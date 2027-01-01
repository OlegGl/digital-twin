'use client';

import { useSelectedBuildingId } from '@/lib/buildingStore';
import { usePortfolio } from '@/lib/portfolio/client';
import { openLabel, otherLocationsNeedingAttention } from '@/lib/portfolio/summary';
import type { LocationStatus } from '@/lib/portfolio/types';

const TONE: Record<LocationStatus, { box: string; dot: string }> = {
  critical: { box: 'border-red-500/60 bg-red-500/[0.07]', dot: 'bg-red-500' },
  warning: { box: 'border-amber-400/50 bg-amber-400/[0.06]', dot: 'bg-amber-400' },
  unknown: { box: 'border-orange-400/50 bg-orange-400/[0.06]', dot: 'bg-orange-400' },
  normal: { box: 'border-gray-800 bg-[#111118]', dot: 'bg-green-500' },
};

export const STATUS_DOT: Record<LocationStatus, string> = { critical: TONE.critical.dot, warning: TONE.warning.dot, unknown: TONE.unknown.dot, normal: TONE.normal.dot };

/**
 * What needs attention at the locations that are not on screen. Every page
 * shows one building; this is the line that says another one has a problem,
 * with one click to go there. Renders nothing when the others are all normal.
 */
export default function OtherLocations({ className = '' }: { className?: string }) {
  const [buildingId, setBuildingId] = useSelectedBuildingId();
  const { data } = usePortfolio();
  const others = otherLocationsNeedingAttention(data, buildingId);
  if (others.length === 0) return null;
  return (
    <section data-testid="other-locations" aria-label="Other locations that need attention" className={`space-y-2 ${className}`}>
      {others.map((l) => (
        <div
          key={l.buildingId}
          data-testid={`other-location-${l.buildingId}`}
          data-status={l.status}
          role={l.status === 'critical' ? 'alert' : 'status'}
          className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 text-sm ${TONE[l.status].box}`}
        >
          <span className={`h-2.5 w-2.5 flex-shrink-0 rounded-full ${TONE[l.status].dot}`} aria-hidden="true" />
          <p className="min-w-0 flex-1 text-gray-200">
            <span className="font-semibold text-white">{l.name}</span>
            <span className="text-gray-400"> · another location · </span>
            <span className="font-medium">{openLabel(l)}</span>
            {l.top && <span className="text-gray-300"> — {l.top.title}</span>}
            {l.status === 'unknown' && <span className="text-gray-300"> — {l.error ?? 'it could not be evaluated'}; do not read this as all clear</span>}
          </p>
          <button
            type="button"
            data-testid={`other-location-switch-${l.buildingId}`}
            onClick={() => setBuildingId(l.buildingId)}
            className="inline-flex min-h-[36px] flex-shrink-0 items-center rounded-md border border-gray-600 px-3 text-xs font-medium text-gray-100 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            Go to {l.name}
          </button>
        </div>
      ))}
    </section>
  );
}
