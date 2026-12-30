'use client';

import type { BuildingConfig } from '@/lib/buildingSchema';
import { useSimulation } from '@/lib/monitoring/client';
import { SCENARIOS, isRunning } from '@/lib/monitoring/scenarios';
import { formatAgo, formatClock } from './format';
import { SeverityIcon } from './AlertBits';
import { SEVERITY_META } from './format';

export const SIM_BUILDING_ID = SCENARIOS[0]?.buildingId ?? '2200-westlake';

interface Props {
  buildingId: string | null;
  building: BuildingConfig | null;
  now: number;
  onClose: () => void;
  onSwitchBuilding: () => void;
}

const btn =
  'inline-flex min-h-[36px] flex-1 items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Synthetic fault scenarios. Inline (not a modal) so the alert list stays
 * visible and usable while faults are started and repaired.
 */
export default function SimulatorPanel({ buildingId, building, now, onClose, onSwitchBuilding }: Props) {
  const sim = useSimulation();
  const supported = buildingId === SIM_BUILDING_ID;
  const hasRuns = Object.keys(sim.state).length > 0;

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
      className="rounded-lg border border-dashed border-fuchsia-500/50 bg-fuchsia-500/[0.04] p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-fuchsia-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-fuchsia-200">
              Synthetic test data
            </span>
            <h2 className="text-sm font-semibold text-white">Fault simulator</h2>
          </div>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-gray-400">
            Injects a fault into the simulated telemetry of one point so detection, alerting and the response workflow can be
            exercised. Nothing here touches real equipment. Faults are backdated so they are detected at once;
            “Mark repaired” returns the readings to normal.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {supported && (
            <button
              type="button"
              data-testid="sim-reset"
              onClick={sim.reset}
              title={hasRuns ? 'Remove every simulated fault' : 'No simulated faults to remove'}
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
            Fault scenarios are defined for the <strong className="text-white">2200 Westlake</strong> building only
            {buildingId ? <> — the selected building is <span className="font-mono text-gray-400">{buildingId}</span>.</> : '.'}
          </p>
          <button
            type="button"
            data-testid="simulator-switch-building"
            onClick={onSwitchBuilding}
            className="mt-3 inline-flex min-h-[36px] items-center rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
          >
            Switch to 2200 Westlake
          </button>
        </div>
      ) : (
        <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
          {SCENARIOS.map((sc) => {
            const run = sim.state[sc.id];
            const running = isRunning(sim.state, sc.id);
            const sev = SEVERITY_META[sc.expectedSeverity];
            return (
              <li
                key={sc.id}
                data-testid={`sim-scenario-${sc.id}`}
                data-running={running ? 'true' : 'false'}
                className={`flex flex-col rounded-md border p-3 ${
                  running ? 'border-fuchsia-400/70 bg-fuchsia-500/10' : 'border-gray-800 bg-[#111118]'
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
                    <span className="font-medium text-fuchsia-200">
                      ● Fault running — onset {formatAgo(new Date(run.startedAt).toISOString(), now) || formatClock(run.startedAt)}
                    </span>
                  ) : run?.endedAt ? (
                    <span className="text-green-300">✓ Repaired at {formatClock(run.endedAt)}</span>
                  ) : (
                    <span className="text-gray-600">Not running</span>
                  )}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    data-testid={`sim-start-${sc.id}`}
                    onClick={() => sim.start(sc.id)}
                    disabled={running}
                    className={`${btn} bg-fuchsia-600 text-white hover:bg-fuchsia-500`}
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
      )}
    </section>
  );
}
