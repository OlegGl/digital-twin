'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OriginIcon, OriginLegend } from '@/components/DataOrigin';
import { unpackSeries } from '@/lib/simulations/aggregate';
import { getRun, getSimulation, listRuns, runSimulationNow } from '@/lib/simulations/client';
import type { RunHeader, SimulationRun, SimulationView } from '@/lib/simulations/types';
import { MAX_RUNS_KEPT } from '@/lib/simulations/types';
import { lengthInWords } from '@/lib/simulations/window';
import RunCharts from './RunCharts';
import RunCost from './RunCost';
import { Assumptions, Dependents, Export, Findings, Items, Limits, Sensors, Summary, WeatherLine, itemAnchor } from './RunReview';
import RunTable from './RunTable';
import {
  RESOLUTION_WORDS, SEVERITY_LABEL, countsInWords, failureOf, groupChips, mergeRuns, momentWords, type ChipLike, type Failure,
} from './logic';

const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center rounded-md bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300';
const SECONDARY = 'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md border border-gray-700 px-3 text-sm text-gray-200 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';
const PANEL = 'rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-300';
const WORST_TONE = { problem: 'text-red-400', watch: 'text-amber-300', info: 'text-gray-400' } as const;

interface Loaded {
  id: string;
  simulation: SimulationView | null;
  runs: RunHeader[];
  failure: Failure | null;
}

// ─── header ──────────────────────────────────────────────────────────────────

function Includes({ chips, title }: { chips: ChipLike[]; title: string }) {
  const groups = groupChips(chips);
  return (
    <div data-testid="simres-includes" data-count={chips.length} className="mt-3">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">{title}</p>
      {groups.length === 0 ? (
        <p className="mt-1 text-xs text-gray-400">Nothing — the baseline alone.</p>
      ) : (
        <dl className="mt-1 space-y-1.5">
          {groups.map((g) => (
            <div key={g.type} data-testid="simres-include-group" data-type={g.type} className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5">
              <dt className="w-20 flex-shrink-0 text-xs text-gray-500">{g.label}</dt>
              <dd className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                {g.chips.map((c) => (
                  <a
                    key={c.itemId} href={`#${itemAnchor(c.itemId)}`} data-testid="simres-chip" data-type={c.type} data-item-id={c.itemId}
                    className="inline-flex min-h-[28px] items-center rounded-full border border-blue-500/40 bg-blue-600/10 px-3 text-xs text-gray-100 hover:border-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  >
                    {c.label}
                    {c.when && <span className="ml-1.5 text-gray-400">· {c.when}</span>}
                  </a>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function RunToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  if (count === 0) return null;
  return (
    <button type="button" data-testid="simres-runs-toggle" aria-expanded={open} aria-controls="simres-runs" onClick={onToggle} className={SECONDARY}>
      Earlier runs ({count})
      <span aria-hidden="true" className="text-gray-500">{open ? '▴' : '▾'}</span>
    </button>
  );
}

/** The stored runs, newest first: when, who, and the worst finding of each. Opens in the flow of the page, so it fits any width. */
function RunList({ id, runs, currentId, onPick }: { id: string; runs: RunHeader[]; currentId: string | null; onPick: () => void }) {
  return (
    <div id="simres-runs" data-testid="simres-runs" data-count={runs.length} className="mt-3 rounded-lg border border-gray-700 bg-[#0d0d14] p-1">
      <p className="px-3 py-2 text-[11px] text-gray-500">Runs of this simulation, newest first · Seattle time · the newest {MAX_RUNS_KEPT} are kept</p>
      <ul className="max-h-80 overflow-y-auto">
        {runs.map((h, i) => {
          const current = h.id === currentId;
          return (
            <li key={h.id}>
              <Link
                href={`/whatif/${id}?run=${h.id}`} scroll={false} onClick={onPick} aria-current={current ? 'true' : undefined}
                data-testid="simres-run-option" data-run-id={h.id} data-current={current} data-worst={h.worst}
                className={`block rounded-md px-3 py-2 text-xs hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${current ? 'bg-blue-600/15' : ''}`}
              >
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium text-gray-100">{momentWords(Date.parse(h.startedAt))}</span>
                  <span className="text-gray-400">by {h.ranBy}</span>
                  {i === 0 && <span className="text-gray-500">· latest</span>}
                  {current && <span className="text-blue-300">· shown</span>}
                </span>
                <span className="mt-0.5 block text-gray-400">
                  <span className={`font-semibold ${WORST_TONE[h.worst]}`}>{SEVERITY_LABEL[h.worst]}:</span> {h.headline}
                </span>
                <span className="block text-[11px] text-gray-500">{countsInWords(h.findingCounts)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Issues({ failure, id }: { failure: Failure; id: string }) {
  return (
    <div data-testid="simres-error" data-kind={failure.kind} role="alert" className="rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-xs leading-relaxed text-orange-100">
      <p>
        <strong className="font-semibold">{failure.kind === 'invalid' ? 'This simulation cannot be run as it is saved.' : 'This run could not be worked out.'}</strong>{' '}
        {failure.issues.length === 0 && failure.message}
      </p>
      {failure.issues.length > 0 && (
        <ul data-testid="simres-issues" className="mt-1 list-disc space-y-0.5 pl-4">
          {failure.issues.map((issue, i) => <li key={i} data-testid="simres-issue" data-item-id={issue.itemId ?? ''}>{issue.message}</li>)}
        </ul>
      )}
      {failure.kind === 'invalid' && (
        <p className="mt-1.5">
          The building no longer has what it names, or allows it.{' '}
          <Link data-testid="simres-error-edit" href={`/whatif/${id}/edit`} className="font-semibold underline underline-offset-2 hover:text-white">Edit the simulation</Link> to put it right. Nothing was stored.
        </p>
      )}
    </div>
  );
}

// ─── the results of one run ──────────────────────────────────────────────────

function RunResults({ run, busy }: { run: SimulationRun; busy: boolean }) {
  const { result } = run;
  const rows = useMemo(() => unpackSeries(result.series), [result.series]);
  return (
    <div data-testid="simres-results" data-run-id={run.header.id} className={`min-w-0 space-y-4 transition-opacity ${busy ? 'opacity-60' : ''}`} aria-busy={busy}>
      <p data-testid="simres-banner" className="flex items-start gap-2 rounded-lg border border-gray-800 bg-[#111118] px-3 py-2 text-xs leading-relaxed text-gray-300">
        <span className="mt-0.5"><OriginIcon origin="test" detail={result.outputDetail} /></span>
        <span>
          <strong className="font-semibold text-gray-100">A simulation of a hypothetical, not a measurement.</strong> Every figure below is modelled. Running it changed neither the building nor its alerts.
        </span>
      </p>
      <Findings result={result} />
      <Summary result={result} />
      <RunCost result={result} />
      <RunCharts result={result} rows={rows} />
      <WeatherLine result={result} />
      <Items result={result} />
      <Sensors result={result} />
      <Dependents result={result} />
      <Limits result={result} />
      <RunTable key={run.header.id} result={result} rows={rows} />
      <Export run={run} />
      <Assumptions result={result} />
    </div>
  );
}

// ─── the screen ──────────────────────────────────────────────────────────────

/**
 * Run a saved simulation and review its results.
 *
 *   /whatif/<id>            the latest stored run, or an invitation to run when there is none
 *   /whatif/<id>?run=<id>   that stored run
 *   /whatif/<id>?run=new    runs now, once, then becomes ?run=<the new run> (a reload or Back does not run again)
 *
 * The only thing this screen ever writes is the run itself (POST /api/simulations/<id>/runs).
 */
export default function SimulationResults({ id }: { id: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const runParam = searchParams.get('run');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [added, setAdded] = useState<RunHeader[]>([]);
  const [shown, setShown] = useState<SimulationRun | null>(null);
  const [missing, setMissing] = useState<{ runId: string; failure: Failure } | null>(null);
  const [running, setRunning] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [runFailure, setRunFailure] = useState<Failure | null>(null);
  /** The simulation a `?run=new` has already been started for — so it is started once, whatever re-renders. */
  const started = useRef<string | null>(null);

  // The simulation and the headers of its stored runs.
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([getSimulation(id, controller.signal), listRuns(id, controller.signal)])
      .then(([s, r]) => setLoaded({ id, simulation: s.simulation, runs: r.runs, failure: null }))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoaded({ id, simulation: null, runs: [], failure: failureOf(err) });
      });
    return () => controller.abort();
  }, [id]);

  const runNow = useCallback(async (how: 'replace' | 'push') => {
    setRunning(true);
    setRunFailure(null);
    try {
      const { run } = await runSimulationNow(id);
      setShown(run);
      setAdded((list) => [run.header, ...list]);
      router[how](`/whatif/${id}?run=${run.header.id}`, { scroll: false });
    } catch (err) {
      setRunFailure(failureOf(err));
      // Leave "?run=new" behind, so a reload does not try again by itself.
      if (how === 'replace') router.replace(`/whatif/${id}`, { scroll: false });
    } finally {
      setRunning(false);
    }
  }, [id, router]);

  const ready = loaded && loaded.id === id && !loaded.failure ? loaded : null;
  const runs = useMemo(() => mergeRuns(added, ready?.runs ?? []).slice(0, MAX_RUNS_KEPT), [added, ready]);
  const wanted = runParam === 'new' ? null : runParam ?? runs[0]?.id ?? null;
  const shownId = shown && shown.simulationId === id ? shown.header.id : null;

  // "?run=new": run now, once.
  useEffect(() => {
    if (runParam !== 'new') {
      started.current = null;
      return;
    }
    if (started.current === id) return;
    started.current = id;
    void runNow('replace');
  }, [id, runParam, runNow]);

  // Otherwise: the run the address names, or the latest one.
  useEffect(() => {
    if (!ready || running || !wanted || wanted === shownId) return;
    const controller = new AbortController();
    getRun(id, wanted, controller.signal)
      .then(({ run }) => setShown(run))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setMissing({ runId: wanted, failure: failureOf(err) });
      });
    return () => controller.abort();
  }, [id, ready, running, wanted, shownId]);

  const simulation = ready?.simulation ?? null;
  const loadFailure = loaded && loaded.id === id ? loaded.failure : null;
  const runMissing = missing && missing.runId === wanted ? missing.failure : null;
  // While another run is being fetched or worked out, the one on screen stays, dimmed.
  const run = shown && shown.simulationId === id ? shown : null;
  const fetching = !!ready && !running && !!wanted && wanted !== shownId && !runMissing;
  const busy = running || fetching;
  const edited = !!(run && simulation && run.header.configUpdatedAt !== simulation.updatedAt);
  const noModel = runFailure?.kind === 'no-model';
  const state = loadFailure ? (loadFailure.kind === 'not-found' ? 'not-found' : 'error')
    : !ready ? 'loading'
    : running ? 'running'
    : fetching ? 'loading'
    : run ? 'ready'
    : runParam === 'new' ? 'running'
    : 'empty';

  const chips: ChipLike[] = run
    ? run.result.items.map((i) => ({ itemId: i.itemId, type: i.type, label: i.label, when: i.when }))
    : simulation?.includes ?? [];

  return (
    <div
      data-testid="simres-page" data-state={state} data-run-id={run?.header.id ?? ''} data-resolution={run?.result.resolution ?? ''}
      className="relative h-full overflow-y-auto"
    >
      {/*
        The page is the one scroller, as wide as the window, so its scroll bar sits at the window's edge. `relative`
        keeps anything absolutely positioned inside (the table's visually hidden caption) within this scroller:
        laid out against `main` instead, it made `main` scroll as well, a second scroll bar with blank space under it.
      */}
      <div className="mx-auto max-w-7xl p-4 md:p-6">
        <nav aria-label="Where this is" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
          <Link data-testid="simres-back" href="/whatif" className="inline-flex min-h-[32px] items-center gap-1 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
            <span aria-hidden="true">←</span> Saved simulations
          </Link>
          <OriginLegend className="ml-auto" />
        </nav>

        {loadFailure?.kind === 'not-found' ? (
          <div data-testid="simres-not-found" role="alert" className={PANEL}>
            <h1 className="text-lg font-semibold text-white">No such simulation</h1>
            <p className="mt-1 text-gray-400">It may have been deleted, or the link is not complete.</p>
            <Link href="/whatif" className={`${SECONDARY} mt-3`}>Back to the saved simulations</Link>
          </div>
        ) : loadFailure ? (
          <div data-testid="simres-load-error" role="alert" className={PANEL}>
            <h1 className="text-lg font-semibold text-white">This simulation could not be opened</h1>
            <p className="mt-1 text-gray-400">{loadFailure.message}</p>
            <button type="button" className={`${SECONDARY} mt-3`} onClick={() => window.location.reload()}>Try again</button>
          </div>
        ) : !simulation ? (
          <p data-testid="simres-loading" role="status" className={`${PANEL} animate-pulse text-gray-500`}>Opening the simulation…</p>
        ) : (
          <>
            <header className="mb-4 rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                <div className="min-w-0 flex-1 basis-72">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Simulation</p>
                  <h1 data-testid="simres-name" className="text-lg font-semibold leading-snug text-white">{simulation.name}</h1>
                  {simulation.description && <p data-testid="simres-description" className="mt-0.5 text-xs leading-relaxed text-gray-400">{simulation.description}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <RunToggle count={runs.length} open={runsOpen} onToggle={() => setRunsOpen((v) => !v)} />
                  <Link data-testid="simres-edit" href={`/whatif/${id}/edit`} className={SECONDARY}>Edit</Link>
                  <button type="button" data-testid="simres-run" disabled={running} onClick={() => void runNow('push')} className={PRIMARY}>
                    {running ? 'Running…' : runs.length > 0 ? 'Run again' : 'Run'}
                  </button>
                </div>
              </div>
              {runsOpen && runs.length > 0 && <RunList id={id} runs={runs} currentId={run?.header.id ?? null} onPick={() => setRunsOpen(false)} />}

              <p data-testid="simres-window" className="mt-3 text-xs text-gray-300">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">Window </span>
                {run ? (
                  <>
                    <span className="font-medium text-gray-100">{run.result.window.label}</span>
                    {' — '}{momentWords(run.result.window.from)} to {momentWords(run.result.window.to)}, Seattle time ({lengthInWords(run.result.window.hours)})
                  </>
                ) : (
                  <span className="font-medium text-gray-100">{simulation.windowLabel}</span>
                )}
              </p>
              <Includes chips={chips} title={run ? 'This run included' : 'Includes'} />

              {run && (
                <p data-testid="simres-run-when" className="mt-3 border-t border-gray-800 pt-2 text-xs text-gray-400">
                  Showing the run of <span className="text-gray-200">{momentWords(Date.parse(run.header.startedAt))}</span> by <span className="text-gray-200">{run.header.ranBy}</span>
                  {run.header.id === runs[0]?.id ? ' — the latest' : ` — an earlier one; the latest is from ${runs[0] ? momentWords(Date.parse(runs[0].startedAt)) : 'later'}`}
                  {' · '}{RESOLUTION_WORDS[run.result.resolution].row} a row · {countsInWords(run.header.findingCounts)}
                </p>
              )}
              {edited && run && (
                <p data-testid="simres-stale" className="mt-2 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-100">
                  <strong className="font-semibold">The simulation has been edited since this run.</strong> What is shown here is what that run included
                  {run.simulationName !== simulation.name ? ` (it was then called “${run.simulationName}”)` : ''} — not the simulation as it is saved now. Run again to see the current one.
                </p>
              )}
            </header>

            {running && (
              <p data-testid="simres-running" role="status" className={`${PANEL} mb-4 animate-pulse`}>
                Running the model: the baseline and the scenario, every 15 minutes over its window ({simulation.windowLabel}). This usually takes a second or two; the run is stored when it is done.
              </p>
            )}
            {noModel ? (
              <p data-testid="simres-no-model" role="alert" className={`${PANEL} mb-4`}>
                Simulations need a behaviour model of the plant, and this building has none, so this simulation cannot be run. Runs stored earlier can still be opened.
              </p>
            ) : runFailure ? (
              <div className="mb-4"><Issues failure={runFailure} id={id} /></div>
            ) : null}
            {runMissing && (
              <p data-testid="simres-run-missing" role="alert" className={`${PANEL} mb-4`}>
                {runMissing.kind === 'not-found'
                  ? `That run is no longer stored — the newest ${MAX_RUNS_KEPT} runs of a simulation are kept.`
                  : `That run could not be opened: ${runMissing.message}`}{' '}
                <Link href={`/whatif/${id}`} scroll={false} className="font-semibold text-blue-300 underline underline-offset-2 hover:text-white">Show the latest run</Link>
              </p>
            )}

            {run ? (
              <RunResults run={run} busy={busy} />
            ) : fetching ? (
              <p data-testid="simres-loading" role="status" className={`${PANEL} animate-pulse text-gray-500`}>Opening the run…</p>
            ) : !running && !runMissing && runs.length === 0 ? (
              <div data-testid="simres-invite" className={PANEL}>
                <p className="font-medium text-gray-100">This simulation has not been run yet.</p>
                <p className="mt-1 text-xs leading-relaxed text-gray-400">
                  Running it works out the building with and without what it includes, over its window, and stores the result here. It is a calculation only: it changes neither the building nor its alerts.
                </p>
                <button type="button" data-testid="simres-invite-run" onClick={() => void runNow('push')} className={`${PRIMARY} mt-3`}>Run it now</button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
