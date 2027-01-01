'use client';

/**
 * Saved simulations of the selected building: what each includes, its window,
 * its last run, and the actions on it — run, open results, edit, duplicate,
 * delete — plus "New simulation" and "Restore starter simulations".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { OriginIcon, OriginLegend } from '@/components/DataOrigin';
import { useSelectedBuildingId } from '@/lib/buildingStore';
import { SimulationApiError, deleteSimulation, duplicateSimulation, listSimulations, restoreStarters } from '@/lib/simulations/client';
import { STARTER_SIMULATIONS } from '@/lib/simulations/starters';
import type { SimulationView } from '@/lib/simulations/types';
import { BTN_DANGER, BTN_PLAIN, BTN_PRIMARY, FLASH_KEY, ITEM_TYPE_SHORT, ItemChipView, SeverityWord, groupChips, timeAgo } from '../shared';
import { editedSinceLastRun, missingStarters, namesInWords } from './starters';

type Load =
  | { status: 'loading' }
  | { status: 'ready'; simulations: SimulationView[] }
  | { status: 'unsupported' }
  | { status: 'error'; message: string };

const message = (err: unknown) => (err instanceof Error ? err.message : 'The server could not be reached');
const STARTER_NAME = new Map(STARTER_SIMULATIONS.map((s) => [s.starterKey, s.name]));

function Card({ simulation, nowMs, busy, confirming, onDuplicate, onAskDelete, onCancelDelete, onDelete }: {
  simulation: SimulationView;
  nowMs: number;
  busy: boolean;
  confirming: boolean;
  onDuplicate: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  const run = simulation.lastRun;
  const edited = editedSinceLastRun(simulation);
  const groups = groupChips(simulation.includes);
  const id = encodeURIComponent(simulation.id);
  return (
    <li
      data-testid="sim-card"
      data-sim-id={simulation.id}
      data-starter-key={simulation.starterKey ?? ''}
      aria-busy={busy}
      className={`rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4 ${busy ? 'opacity-60' : ''}`}
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <h2 data-testid="sim-card-name" className="text-base font-semibold text-white">{simulation.name}</h2>
          {simulation.description && <p className="mt-0.5 text-sm text-gray-400">{simulation.description}</p>}
          <p data-testid="sim-card-window" className="mt-1 text-xs text-gray-400">
            <span className="text-gray-500">Window:</span> {simulation.windowLabel}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/whatif/${id}?run=new`} data-testid="sim-run" className={BTN_PRIMARY} aria-label={`Run ${simulation.name}`}>Run</Link>
          {run && <Link href={`/whatif/${id}`} data-testid="sim-results" className={BTN_PLAIN} aria-label={`Open the results of ${simulation.name}`}>Open results</Link>}
          <Link href={`/whatif/${id}/edit`} data-testid="sim-edit" className={BTN_PLAIN} aria-label={`Edit ${simulation.name}`}>Edit</Link>
          <button type="button" data-testid="sim-duplicate" className={BTN_PLAIN} disabled={busy} onClick={onDuplicate} aria-label={`Duplicate ${simulation.name}`}>Duplicate</button>
          <button type="button" data-testid="sim-delete" className={BTN_PLAIN} disabled={busy || confirming} onClick={onAskDelete} aria-label={`Delete ${simulation.name}`}>Delete</button>
        </div>
      </div>

      <div data-testid="sim-card-includes" className="mt-3 space-y-1.5">
        {groups.length === 0 ? (
          <p className="text-xs text-gray-500">Nothing is changed: it runs the building as it is.</p>
        ) : (
          groups.map((group) => (
            <div key={group.type} className="flex flex-wrap items-center gap-1.5">
              <span className="w-20 flex-shrink-0 text-[10px] font-semibold uppercase tracking-wider text-gray-500">{ITEM_TYPE_SHORT[group.type]}</span>
              {group.chips.map((chip) => <ItemChipView key={chip.itemId} chip={chip} />)}
            </div>
          ))
        )}
      </div>

      <div data-testid="sim-last-run" data-worst={run?.worst ?? ''} data-run-id={run?.id ?? ''} className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-gray-800 pt-2 text-xs text-gray-400">
        {run ? (
          <>
            <span>Last run <time dateTime={run.startedAt} title={new Date(run.startedAt).toLocaleString()}>{timeAgo(run.startedAt, nowMs)}</time> by {run.ranBy}:</span>
            <SeverityWord severity={run.worst} />
            <span className="text-gray-200">{run.headline}</span>
            <OriginIcon origin="test" detail="worked out by the behaviour model, not a measurement" />
            {edited && (
              <span data-testid="sim-edited-since" className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-200">
                Edited since the last run — run it again for results of what is saved now
              </span>
            )}
          </>
        ) : (
          <span>Not run yet.</span>
        )}
      </div>

      {confirming && (
        <div data-testid="sim-delete-panel" role="alertdialog" aria-label={`Delete ${simulation.name}?`} className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-orange-500/40 bg-orange-500/10 p-3 text-sm text-orange-100">
          <span className="min-w-0 flex-1 basis-56">
            Delete “{simulation.name}”{run ? ' and its stored runs' : ''}? This cannot be undone.
          </span>
          <button type="button" data-testid="sim-delete-confirm" className={BTN_DANGER} disabled={busy} onClick={onDelete} autoFocus>Delete</button>
          <button type="button" data-testid="sim-delete-cancel" className={BTN_PLAIN} disabled={busy} onClick={onCancelDelete}>Keep it</button>
        </div>
      )}
    </li>
  );
}

/** Starts afresh for each building, so one building's list is never shown under another's name. */
export default function SimulationList() {
  const [buildingId] = useSelectedBuildingId();
  return <ListOf key={buildingId ?? ''} buildingId={buildingId} />;
}

function ListOf({ buildingId }: { buildingId: string | null }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const highlight = useRef<string | null>(null);

  useEffect(() => {
    if (!buildingId) return;
    const abort = new AbortController();
    listSimulations(buildingId, abort.signal)
      .then((res) => {
        setNowMs(Date.now());
        setLoad({ status: 'ready', simulations: res.simulations });
        // What the editor left on its way out: "Saved …", shown once, with that simulation brought into view.
        try {
          const flash = JSON.parse(window.sessionStorage.getItem(FLASH_KEY) ?? 'null') as { id?: string; text?: string } | null;
          window.sessionStorage.removeItem(FLASH_KEY);
          if (flash?.text) {
            setNotice(flash.text);
            highlight.current = flash.id ?? null;
          }
        } catch {
          /* no storage, or not ours: nothing to show */
        }
      })
      .catch((err) => {
        if (abort.signal.aborted) return;
        setLoad(err instanceof SimulationApiError && err.notFound ? { status: 'unsupported' } : { status: 'error', message: message(err) });
      });
    return () => abort.abort();
  }, [buildingId, reload]);

  // A copy is added at the end of the list: bring it into view.
  useEffect(() => {
    if (load.status !== 'ready' || !highlight.current) return;
    document.querySelector(`[data-sim-id="${CSS.escape(highlight.current)}"]`)?.scrollIntoView({ block: 'nearest' });
    highlight.current = null;
  }, [load]);

  const act = useCallback(async (work: () => Promise<void>) => {
    setActionError(null);
    setNotice(null);
    try {
      await work();
    } catch (err) {
      setActionError(message(err));
    }
  }, []);

  const simulations = load.status === 'ready' ? load.simulations : [];
  const missing = load.status === 'ready' ? missingStarters(simulations) : [];
  const setList = (next: SimulationView[]) => {
    setNowMs(Date.now());
    setLoad({ status: 'ready', simulations: next });
  };

  const duplicate = (simulation: SimulationView) => act(async () => {
    setBusyId(simulation.id);
    try {
      const { simulation: copy } = await duplicateSimulation(simulation.id);
      highlight.current = copy.id;
      setList([...simulations, copy]);
      setNotice(`Copied as “${copy.name}”.`);
    } finally {
      setBusyId(null);
    }
  });

  const remove = (simulation: SimulationView) => act(async () => {
    setBusyId(simulation.id);
    try {
      await deleteSimulation(simulation.id).catch((err) => {
        // Already gone (deleted in another tab): the outcome the person asked for.
        if (!(err instanceof SimulationApiError && err.notFound)) throw err;
      });
      setList(simulations.filter((s) => s.id !== simulation.id));
      setConfirmId(null);
      setNotice(`Deleted “${simulation.name}”.`);
    } finally {
      setBusyId(null);
    }
  });

  const restore = () => act(async () => {
    if (!buildingId) return;
    setRestoring(true);
    try {
      const res = await restoreStarters(buildingId);
      setList(res.simulations);
      const names = res.restored.map((key) => STARTER_NAME.get(key) ?? key);
      setNotice(names.length > 0 ? `Restored ${names.length === 1 ? 'the starter simulation' : `${names.length} starter simulations`}: ${namesInWords(names)}.` : 'All the starter simulations were already here.');
    } finally {
      setRestoring(false);
    }
  });

  const loading = !!buildingId && load.status === 'loading';

  return (
    <div data-testid="sim-list-page" data-loading={loading} className="mx-auto max-w-5xl p-4 md:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="text-lg font-semibold text-white">Saved simulations</h1>
          <p className="text-xs text-gray-500">
            Each is a saved set-up — weather, equipment, utilities, sensors, controls, over a window of time — that you can run as often as you need.
            Running one changes neither the building nor its alerts.
          </p>
        </div>
        <OriginLegend />
        {load.status === 'ready' && (
          <div className="flex flex-wrap items-center gap-2">
            {missing.length > 0 && (
              <button
                type="button" data-testid="sim-restore" className={BTN_PLAIN} disabled={restoring} onClick={restore}
                title={`Adds back: ${namesInWords(missing.map((m) => m.name))}`}
              >
                {restoring ? 'Restoring…' : `Restore starter simulations (${missing.length})`}
              </button>
            )}
            <Link href="/whatif/new" data-testid="sim-new" className={BTN_PRIMARY}>New simulation</Link>
          </div>
        )}
      </div>

      {notice && (
        <p data-testid="sim-notice" role="status" className="mb-3 rounded-lg border border-gray-700 bg-[#111118] px-3 py-2 text-sm text-gray-200">{notice}</p>
      )}
      {actionError && (
        <p data-testid="sim-action-error" role="alert" className="mb-3 rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-sm text-orange-200">
          That did not work: {actionError}
        </p>
      )}

      {!buildingId ? (
        <p data-testid="sim-no-building" className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-400">Select a building to see its simulations.</p>
      ) : load.status === 'loading' ? (
        <ul data-testid="sim-loading" aria-label="Loading the saved simulations" className="space-y-3">
          {[0, 1, 2].map((i) => <li key={i} className="h-32 animate-pulse rounded-lg border border-gray-800 bg-[#111118]" />)}
        </ul>
      ) : load.status === 'unsupported' ? (
        <p data-testid="whatif-unsupported" className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-400">
          Simulations need a behaviour model of the plant, and this building has none. Select 2200 Westlake to try one.
        </p>
      ) : load.status === 'error' ? (
        <div data-testid="sim-error" role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-orange-500/40 bg-orange-500/10 p-4 text-sm text-orange-200">
          <span className="min-w-0 flex-1 basis-56">The saved simulations could not be loaded: {load.message}</span>
          <button type="button" data-testid="sim-retry" className={BTN_PLAIN} onClick={() => { setLoad({ status: 'loading' }); setReload((n) => n + 1); }}>Try again</button>
        </div>
      ) : simulations.length === 0 ? (
        <div data-testid="sim-empty" className="rounded-lg border border-dashed border-gray-700 bg-[#111118] p-6 text-center">
          <p className="text-sm text-gray-300">No saved simulations yet.</p>
          <p className="mt-1 text-xs text-gray-500">Make one from scratch, or bring back the starter simulations to begin from.</p>
        </div>
      ) : (
        <ul data-testid="sim-list" data-count={simulations.length} className="space-y-3">
          {simulations.map((simulation) => (
            <Card
              key={simulation.id}
              simulation={simulation}
              nowMs={nowMs}
              busy={busyId === simulation.id}
              confirming={confirmId === simulation.id}
              onDuplicate={() => duplicate(simulation)}
              onAskDelete={() => { setConfirmId(simulation.id); setNotice(null); }}
              onCancelDelete={() => setConfirmId(null)}
              onDelete={() => remove(simulation)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
