'use client';

import { useSearchParams } from 'next/navigation';
import { useIncident, useIsLarge } from '@/lib/incidents/client';
import type { UseAlerts } from '@/lib/monitoring/client';
import IncidentDetail from './IncidentDetail';

interface Props {
  buildingId: string | null;
  alerts: UseAlerts;
  now: number;
  /**
   * The alerts page mounts this twice: in its detail column (wide screens) and
   * over the list (narrow screens, where that column is hidden). Each mount
   * renders only on its own kind of screen, so there is one detail at a time.
   */
  screen: 'wide' | 'narrow';
  onChanged?: () => Promise<void> | void;
}

/** The incident named in `?incident=`, loaded and kept up to date with the alerts poll. */
export default function IncidentPane({ buildingId, alerts, now, screen, onChanged }: Props) {
  const large = useIsLarge();
  const mine = large !== null && large === (screen === 'wide');
  const id = useSearchParams().get('incident');
  const refreshKey = alerts.data?.generatedAt ?? '';
  const loaded = useIncident(mine ? id : null, buildingId, refreshKey);
  const close = () => window.history.pushState(null, '', '/alerts');
  if (!id || !mine) return null;
  const incident = loaded.data?.incident;
  if (!incident) {
    return (
      <div data-testid="incident-detail-missing" className="rounded-lg border border-gray-800 bg-[#111118] p-8 text-center">
        {loaded.loading ? (
          <p className="animate-pulse text-sm text-gray-500">Loading incident…</p>
        ) : (
          <>
            <div className="text-base font-semibold text-white">This incident is not available</div>
            <p className="mx-auto mt-1 max-w-md text-sm text-gray-400">
              It may belong to another building, or to a simulated fault that was started in another browser or has been reset.
            </p>
            <button type="button" onClick={close} className="mt-4 inline-flex min-h-[40px] items-center rounded-md border border-gray-600 px-4 text-sm text-gray-100 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
              Back to the list
            </button>
          </>
        )}
      </div>
    );
  }
  const refresh = async () => {
    await Promise.all([loaded.refresh(), onChanged?.()]);
  };
  return <IncidentDetail key={incident.id} incident={incident} alerts={alerts} now={now} refreshKey={refreshKey} onBack={close} onChanged={refresh} />;
}
