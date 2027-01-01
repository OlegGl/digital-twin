'use client';

import type { BuildingConfig } from '@/lib/buildingSchema';
import { useSimulation } from '@/lib/monitoring/client';
import { useBuildingIndex } from '@/lib/buildingStore';
import { SCENARIO_BUILDING_IDS, isRunning, runningAt, scenariosFor } from '@/lib/monitoring/scenarios';
import type { FaultBehaviour } from '@/lib/monitoring/types';
import { formatAgo, formatClock } from './format';
import { SeverityIcon } from './AlertBits';
import { SEVERITY_META } from './format';
import { OriginIcon } from '@/components/DataOrigin';

/**
 * Scenarios whose fault builds up for a while before its alert fires. For
 * these the simulator can also start the fault with a recent onset (minutes
 * ago) instead of the scenario's own backdate: late enough that the reading
 * has left its normal band, early enough that no alert has been raised — the
 * state in which an early warning shows. Only the start time differs; the
 * scenario, its sensor and its behaviour are the fixed ones.
 */
export const EARLY_ONSET_MINUTES: Partial<Record<FaultBehaviour, { minutesAgo: number; note: string }>> = {
  'chiller-degradation': { minutesAgo: 120, note: 'Onset 2 h ago: an early warning now, the alert in about 1–2 h.' },
  'water-leak': { minutesAgo: 40, note: 'Onset 40 min ago: an early warning now, the alert in about 15–20 min.' },
};

interface Props {
  buildingId: string | null;
  building: BuildingConfig | null;
  now: number;
  onClose: () => void;
  onSwitchBuilding: (buildingId: string) => void;
}

const btn =
  'inline-flex min-h-[36px] flex-1 items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Synthetic fault scenarios. Inline (not a modal) so the alert list stays
 * visible and usable while faults are started and repaired.
 */
export default function SimulatorPanel({ buildingId, building, now, onClose, onSwitchBuilding }: Props) {
  const sim = useSimulation();
  const { index } = useBuildingIndex();
  const scenarios = scenariosFor(buildingId);
  const supported = scenarios.length > 0;
  const hasRuns = Object.keys(sim.state).length > 0;
  const nameOf = (id: string) => index.find((b) => b.id === id)?.name ?? id;
  // Faults running at the other locations: started from this browser, still shaping what those locations report.
  const elsewhere = SCENARIO_BUILDING_IDS.filter((id) => id !== buildingId)
    .map((id) => ({ id, running: runningAt(sim.state, id) }))
    .filter((b) => b.running > 0);

  const sensorName = (id: string) => {
    for (const f of building?.floors ?? []) {
      const s = f.sensors.find((x) => x.id === id);
      if (s) return s.name;
    }
    return id;
  };

  return (
    <section
      id="simulator-panel"
      data-testid="simulator-panel"
      aria-label="Fault simulator (synthetic test data)"
      className="rounded-lg border border-dashed border-violet-500/50 bg-violet-500/[0.04] p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-200">
              Synthetic test data
            </span>
            <h2 className="text-sm font-semibold text-white">Fault simulator</h2>
          </div>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-gray-400">
            Injects a fault into the simulated telemetry of one point so detection, alerting and the response workflow can be
            exercised. Nothing here touches real equipment. Faults are backdated so they are detected at once;
            “Mark repaired” returns the readings to normal. “Start early” (slow faults only) starts the fault recently
            instead, so its early warning shows before the alert is raised.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {supported && (
            <button
              type="button"
              data-testid="sim-reset"
              onClick={sim.reset}
              title={hasRuns ? 'Remove every simulated fault, at every location' : 'No simulated faults to remove'}
              className="inline-flex min-h-[36px] items-center rounded-md border border-gray-600 px-3 text-xs font-medium text-gray-200 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Reset all
            </button>
          )}
          <button
            type="button"
            data-testid="simulator-close"
            onClick={onClose}
            aria-label="Close simulator"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-gray-400 hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            ✕
          </button>
        </div>
      </div>

      {!supported ? (
        <div data-testid="simulator-unsupported" className="mt-3 rounded-md border border-gray-800 bg-[#111118] p-4 text-sm text-gray-300">
          <p>
            No fault scenarios are defined for <strong className="text-white">{building?.name ?? (buildingId ? nameOf(buildingId) : 'this building')}</strong>.
            They exist for the buildings below.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {SCENARIO_BUILDING_IDS.filter((id) => index.some((b) => b.id === id)).map((id) => (
              <button
                key={id}
                type="button"
                data-testid={`simulator-switch-building-${id}`}
                onClick={() => onSwitchBuilding(id)}
                className="inline-flex min-h-[36px] items-center rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
              >
                Switch to {nameOf(id)}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
        {elsewhere.length > 0 && (
          <p data-testid="simulator-elsewhere" className="mt-3 rounded-md border border-dashed border-violet-500/40 bg-violet-500/5 px-3 py-2 text-xs text-violet-200">
            Also running at{' '}
            {elsewhere.map((b, i) => (
              <span key={b.id}>
                {i > 0 && ', '}
                <button type="button" onClick={() => onSwitchBuilding(b.id)} className="font-medium text-white underline decoration-dotted underline-offset-2 hover:text-violet-100">
                  {nameOf(b.id)}
                </button>{' '}
                ({b.running} simulated fault{b.running === 1 ? '' : 's'})
              </span>
            ))}
            . The scenarios below are this building&apos;s.
          </p>
        )}
        <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
          {scenarios.map((sc) => {
            const run = sim.state[sc.id];
            const running = isRunning(sim.state, sc.id);
            const sev = SEVERITY_META[sc.expectedSeverity];
            const early = EARLY_ONSET_MINUTES[sc.behaviour];
            return (
              <li
                key={sc.id}
                data-testid={`sim-scenario-${sc.id}`}
                data-running={running ? 'true' : 'false'}
                className={`flex flex-col rounded-md border p-3 ${
                  running ? 'border-violet-400/70 bg-violet-500/10' : 'border-gray-800 bg-[#111118]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-medium leading-snug text-white">{sc.name}</h3>
                  <span className={`flex flex-shrink-0 items-center gap-1 text-[10px] font-semibold uppercase ${sev.text}`} title={`Raises a ${sev.label.toLowerCase()} alert`}>
                    <SeverityIcon severity={sc.expectedSeverity} className="h-3 w-3" />
                    {sev.label}
                  </span>
                </div>
                <p className="mt-1 flex-1 text-xs leading-snug text-gray-400">{sc.description}</p>
                <p className="mt-1.5 truncate text-[11px] text-gray-500" title={sc.sensorId}>
                  Point: <span className="text-gray-300">{sensorName(sc.sensorId)}</span>
                </p>
                <p className="mt-1 h-4 text-[11px]" aria-live="polite">
                  {running && run ? (
                    <span className="font-medium text-violet-200">
                      ● Fault running — onset {formatAgo(new Date(run.startedAt).toISOString(), now) || formatClock(run.startedAt)}
                    </span>
                  ) : run?.endedAt ? (
                    <span className="text-green-300">✓ Repaired at {formatClock(run.endedAt)}</span>
                  ) : (
                    <span className="text-gray-600">Not running</span>
                  )}
                </p>
                {early && (
                  <button
                    type="button"
                    data-testid={`sim-early-${sc.id}`}
                    onClick={() => sim.startRecent(sc.id, early.minutesAgo)}
                    disabled={running}
                    title={early.note}
                    className="mt-2 inline-flex min-h-[32px] items-center justify-center gap-1.5 rounded-md border border-dashed border-violet-400/60 px-2 text-[11px] font-medium text-violet-200 transition-colors hover:bg-violet-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <OriginIcon origin="test" className="!h-3 !w-3" detail="starts the simulated fault with a recent onset" />
                    Start early — warning before the alert
                  </button>
                )}
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    data-testid={`sim-start-${sc.id}`}
                    onClick={() => sim.start(sc.id)}
                    disabled={running}
                    className={`${btn} bg-violet-600 text-white hover:bg-violet-500`}
                  >
                    {run && !running ? 'Start again' : 'Start fault'}
                  </button>
                  <button
                    type="button"
                    data-testid={`sim-stop-${sc.id}`}
                    onClick={() => sim.stop(sc.id)}
                    disabled={!running}
                    className={`${btn} border border-gray-600 text-gray-100 hover:bg-white/5`}
                  >
                    Mark repaired
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        </>
      )}
    </section>
  );
}
