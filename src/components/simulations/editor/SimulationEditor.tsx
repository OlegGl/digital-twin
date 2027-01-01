'use client';

/**
 * Create or edit a saved simulation: its name, its window of time and its
 * items, with the building in 3D beside the list. What the simulation
 * includes is ringed and labelled in the 3D view; clicking equipment or a
 * sensor there offers to add it; choosing an item in the list moves the
 * camera to it.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { OriginLegend } from '@/components/DataOrigin';
import { useBuildingConfig, useSelectedBuildingId } from '@/lib/buildingStore';
import { SimulationApiError, createSimulation, getCatalog, getSimulation, updateSimulation } from '@/lib/simulations/client';
import { MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH, WINDOW_UNITS, type ItemType, type SimulationCatalog, type SimulationIssue, type WindowUnit } from '@/lib/simulations/types';
import { BTN_DANGER, BTN_PLAIN, BTN_PRIMARY, FIELD, FLASH_KEY, ItemTypeIcon } from '../shared';
import AddBar from './AddBar';
import ItemCard, { IssueList, NumberField } from './ItemCard';
import { draftIssues, draftOf, draftPayload, emptyDraft, newItem, placeIssues, placelessLabel, sameDraft, windowSummary, type Draft, type DraftItem, type NewItem } from './draft';
import { placeLabel, searchIndex, systemLabel, type SearchEntry } from './search';
import { boundsOf, catalogIndex, marksOfItem, sceneMarks } from './sceneMarks';
import { SCENE_HUD, type SceneGoal, type ScenePick } from './SimulationScene';

const SimulationScene = dynamic(() => import('./SimulationScene'), {
  ssr: false,
  loading: () => <div className="flex h-full w-full items-center justify-center bg-[#0a0a0f] text-sm text-gray-500"><span className="animate-pulse">Loading the 3D view…</span></div>,
});

type Load =
  | { status: 'loading' }
  | { status: 'ready'; buildingId: string; catalog: SimulationCatalog }
  | { status: 'no-building' }
  | { status: 'unsupported' }
  | { status: 'missing' }
  | { status: 'error'; message: string };

const message = (err: unknown) => (err instanceof Error ? err.message : 'The server could not be reached');

const DESKTOP = '(min-width: 1024px)';
function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(DESKTOP);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );
}

interface Props {
  /** The simulation to edit; null for a new one. */
  simulationId: string | null;
  /** A new simulation starts with this piece of equipment out of service. */
  startNodeId: string | null;
}

export default function SimulationEditor({ simulationId, startNodeId }: Props) {
  const router = useRouter();
  const [selectedBuildingId] = useSelectedBuildingId();
  const isDesktop = useIsDesktop();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reload, setReload] = useState(0);
  const [initial, setInitial] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<ScenePick | null>(null);
  const [goal, setGoal] = useState<SceneGoal | null>(null);
  const [showSensors, setShowSensors] = useState(true);
  const [sceneOpen, setSceneOpen] = useState(false);
  const [serverIssues, setServerIssues] = useState<SimulationIssue[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState<'save' | 'run' | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const nonce = useRef(1);
  const leaving = useRef(false);
  const scrollTo = useRef<string | null>(null);
  const sceneBox = useRef<HTMLDivElement>(null);
  const keepDraft = useRef(false);

  const buildingId = load.status === 'ready' ? load.buildingId : null;
  const catalog = load.status === 'ready' ? load.catalog : null;
  const { config: building, loading: buildingLoading } = useBuildingConfig(buildingId);

  // ── load: the simulation (when editing), then what its building can include ──
  useEffect(() => {
    if (!simulationId && !selectedBuildingId) return;
    // A new simulation that has been started stays with the building it was started for.
    if (keepDraft.current) return;
    const abort = new AbortController();
    (async () => {
      const simulation = simulationId ? (await getSimulation(simulationId, abort.signal)).simulation : null;
      const forBuilding = simulation?.buildingId ?? (selectedBuildingId as string);
      let found: SimulationCatalog;
      try {
        found = await getCatalog(forBuilding, abort.signal);
      } catch (err) {
        if (err instanceof SimulationApiError && err.notFound) {
          if (!abort.signal.aborted) setLoad({ status: 'unsupported' });
          return;
        }
        throw err;
      }
      if (abort.signal.aborted) return;
      const now = Date.now();
      const base = simulation ? draftOf(simulation, now) : emptyDraft(now);
      let first = base;
      if (!simulation && startNodeId) {
        const node = found.equipment.flatMap((g) => g.nodes).find((n) => n.id === startNodeId);
        if (node) {
          const item = newItem({ type: 'equipment', nodeId: node.id }, [], found);
          first = { ...base, name: `${node.name} out of service`.slice(0, MAX_NAME_LENGTH), items: [item] };
          setSelectedId(item.id);
        } else {
          setNotice(`The link names a piece of equipment this building does not have (“${startNodeId}”), so nothing was added.`);
        }
      }
      const marks = sceneMarks(first.items, found);
      const bounds = boundsOf(marks);
      if (bounds) setGoal({ kind: 'frame', bounds, nonce: nonce.current++ });
      setNowMs(now);
      setInitial(base);
      setDraft(first);
      setLoad({ status: 'ready', buildingId: forBuilding, catalog: found });
    })().catch((err) => {
      if (abort.signal.aborted) return;
      setLoad(err instanceof SimulationApiError && err.notFound ? { status: 'missing' } : { status: 'error', message: message(err) });
    });
    return () => abort.abort();
    // The building picked in the bar matters only for a new simulation; an existing one keeps its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simulationId, simulationId ? null : selectedBuildingId, startNodeId, reload]);

  // "Now" moves on: the window in words and the checks against it stay true while the page is open.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const index = useMemo(() => catalogIndex(catalog), [catalog]);
  const entries = useMemo(() => (catalog ? searchIndex(catalog) : []), [catalog]);
  const marks = useMemo(() => (draft ? sceneMarks(draft.items, catalog, index) : []), [draft, catalog, index]);
  const selectedKeys = useMemo(() => new Set(selectedId ? marksOfItem(marks, selectedId).map((m) => m.key) : []), [marks, selectedId]);
  const included = useMemo(() => {
    const keys = new Set<string>();
    for (const item of draft?.items ?? []) {
      if (item.type === 'equipment') keys.add(`equipment:${item.nodeId}`);
      if (item.type === 'sensor') keys.add(`sensor:${item.sensorId}`);
    }
    return keys;
  }, [draft]);

  const dirty = !!draft && !!initial && !sameDraft(draft, initial);
  useEffect(() => {
    keepDraft.current = dirty;
  }, [dirty]);
  const live = useMemo(() => (draft && nowMs ? draftIssues(draft, building, nowMs, catalog) : []), [draft, building, nowMs, catalog]);
  const placed = useMemo(() => {
    // Before the first attempt to save, an empty name is not yet a mistake.
    const shown = attempted ? live : live.filter((i) => !(i.itemId === null && i.field === 'name'));
    return placeIssues([...shown, ...serverIssues], (draft?.items ?? []).map((i) => i.id));
  }, [live, serverIssues, attempted, draft]);
  const summary = useMemo(() => (draft && nowMs ? windowSummary(draft, nowMs) : null), [draft, nowMs]);

  // ── leaving with unsaved changes: links inside the app ask first, in the page ──
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      if (leaving.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      e.preventDefault();
      setLeaveTo(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [dirty]);

  const go = useCallback((href: string) => {
    leaving.current = true;
    router.push(href);
  }, [router]);

  // ── bring a card into view after it was added or picked in 3D ──
  useEffect(() => {
    if (!scrollTo.current) return;
    document.querySelector(`[data-testid="sim-item"][data-item-id="${CSS.escape(scrollTo.current)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    scrollTo.current = null;
  });

  if (!simulationId && !selectedBuildingId) {
    return <Shell title="New simulation"><p data-testid="sim-no-building" className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-400">Select a building to set up a simulation for it.</p></Shell>;
  }
  if (load.status === 'unsupported') {
    return (
      <Shell title={simulationId ? 'Edit simulation' : 'New simulation'}>
        <p data-testid="whatif-unsupported" className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-400">
          Simulations need a behaviour model of the plant, and this building has none. Select 2200 Westlake to try one.
        </p>
      </Shell>
    );
  }
  if (load.status === 'missing') {
    return <Shell title="Edit simulation"><p data-testid="sim-missing" className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-400">This simulation no longer exists. It may have been deleted.</p></Shell>;
  }
  if (load.status === 'error') {
    return (
      <Shell title={simulationId ? 'Edit simulation' : 'New simulation'}>
        <div data-testid="sim-error" role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-orange-500/40 bg-orange-500/10 p-4 text-sm text-orange-200">
          <span className="min-w-0 flex-1 basis-56">This could not be loaded: {load.message}</span>
          <button type="button" className={BTN_PLAIN} onClick={() => { setLoad({ status: 'loading' }); setReload((n) => n + 1); }}>Try again</button>
        </div>
      </Shell>
    );
  }
  if (load.status !== 'ready' || !draft || !catalog) {
    return (
      <div data-testid="sim-editor" data-loading="true" className="flex h-full items-center justify-center text-sm text-gray-500">
        <span className="animate-pulse">Loading…</span>
      </div>
    );
  }

  // ── changing the draft ──
  const patch = (changes: Partial<Draft>) => {
    setDraft({ ...draft, ...changes });
    setServerIssues((issues) => issues.filter((i) => i.itemId !== null));
    setSaveError(null);
  };
  const changeItem = (next: DraftItem) => {
    setDraft({ ...draft, items: draft.items.map((i) => (i.id === next.id ? next : i)) });
    setServerIssues((issues) => issues.filter((i) => i.itemId !== next.id));
    setSaveError(null);
  };
  const flyTo = (itemId: string, items = draft.items) => {
    const mark = marksOfItem(sceneMarks(items, catalog, index), itemId)[0];
    if (mark) setGoal({ kind: 'point', x: mark.x, y: mark.y, z: mark.z, nonce: nonce.current++ });
  };
  const select = (itemId: string, fly: boolean) => {
    setSelectedId(itemId);
    setCandidate(null);
    if (fly) flyTo(itemId);
  };
  const add = (what: NewItem, fly: boolean) => {
    if (draft.items.length >= catalog.limits.maxItems) return;
    const item = newItem(what, draft.items, catalog);
    const items = [...draft.items, item];
    setDraft({ ...draft, items });
    setSelectedId(item.id);
    setCandidate(null);
    setSaveError(null);
    scrollTo.current = item.id;
    if (fly) flyTo(item.id, items);
  };
  const remove = (itemId: string) => {
    setDraft({ ...draft, items: draft.items.filter((i) => i.id !== itemId) });
    setServerIssues((issues) => issues.filter((i) => i.itemId !== itemId));
    if (selectedId === itemId) setSelectedId(null);
  };
  const itemOf = (pick: ScenePick): DraftItem | undefined =>
    draft.items.find((i) => (pick.kind === 'node' ? i.type === 'equipment' && i.nodeId === pick.id : i.type === 'sensor' && i.sensorId === pick.id))
    ?? draft.items.find((i) => marksOfItem(marks, i.id).some((m) => m.kind === pick.kind && m.id === pick.id));

  /** A click in the 3D view: its item when it is in the simulation, else an offer to add it. */
  const pick = (picked: ScenePick) => {
    const item = itemOf(picked);
    if (item) {
      setSelectedId(item.id);
      setCandidate(null);
      scrollTo.current = item.id;
    } else {
      setCandidate(picked);
    }
  };
  const entryItem = (entry: SearchEntry) => itemOf({ kind: entry.kind === 'equipment' ? 'node' : 'sensor', id: entry.id });

  const candidateNode = candidate?.kind === 'node' ? index.nodes.get(candidate.id) : undefined;
  const candidateSensor = candidate?.kind === 'sensor' ? index.sensors.get(candidate.id) : undefined;
  const candidatePlace = candidateNode ?? candidateSensor;
  const full = draft.items.length >= catalog.limits.maxItems;

  // ── saving ──
  const save = async (thenRun: boolean) => {
    setAttempted(true);
    setSaveError(null);
    const all = draftIssues(draft, building, Date.now(), catalog);
    const { payload } = draftPayload(draft);
    if (all.length > 0 || !payload) {
      setServerIssues([]);
      window.requestAnimationFrame(() => document.querySelector('[data-testid="sim-issue"], [data-testid="sim-item-issue"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      return;
    }
    setSaving(thenRun ? 'run' : 'save');
    try {
      const { simulation } = simulationId ? await updateSimulation(simulationId, payload) : await createSimulation({ buildingId: load.buildingId, ...payload });
      if (thenRun) {
        go(`/whatif/${encodeURIComponent(simulation.id)}?run=new`);
      } else {
        try {
          window.sessionStorage.setItem(FLASH_KEY, JSON.stringify({ id: simulation.id, text: `Saved “${simulation.name}”.` }));
        } catch {
          /* no storage: the list simply shows no note */
        }
        go('/whatif');
      }
    } catch (err) {
      setSaving(null);
      if (err instanceof SimulationApiError && err.issues.length > 0) {
        setServerIssues(err.issues);
        window.requestAnimationFrame(() => document.querySelector('[data-testid="sim-issue"], [data-testid="sim-item-issue"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      } else if (err instanceof SimulationApiError && err.notFound) {
        setSaveError(simulationId ? 'This simulation no longer exists — it may have been deleted. Nothing was saved.' : err.message);
      } else {
        setSaveError(message(err));
      }
    }
  };

  const title = simulationId ? 'Edit simulation' : 'New simulation';
  const sceneMounted = !!building && (isDesktop || sceneOpen);
  const showInScene = (itemId: string) => {
    select(itemId, true);
    if (!isDesktop) {
      setSceneOpen(true);
      window.requestAnimationFrame(() => sceneBox.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }
  };

  return (
    <div data-testid="sim-editor" data-loading="false" data-dirty={dirty} data-mode={simulationId ? 'edit' : 'new'} data-issues={placed.count} className="flex h-full min-h-0 flex-col">
      {/* ── title and actions ── */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-gray-800 bg-[#0d0d14] px-4 py-2">
        <div className="min-w-0 flex-1 basis-56">
          <Link href="/whatif" className="text-xs text-gray-400 hover:text-gray-200">← Saved simulations</Link>
          <h1 className="text-lg font-semibold leading-tight text-white">{title}</h1>
        </div>
        <OriginLegend />
        <span data-testid="sim-dirty" className="text-xs text-gray-500" aria-live="polite">{dirty ? 'Not saved yet' : simulationId ? 'No changes' : ''}</span>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" data-testid="sim-cancel" className={BTN_PLAIN} disabled={!!saving} onClick={() => (dirty ? setLeaveTo('/whatif') : go('/whatif'))}>Cancel</button>
          <button type="button" data-testid="sim-save" className={BTN_PLAIN} disabled={!!saving} onClick={() => save(false)}>{saving === 'save' ? 'Saving…' : 'Save'}</button>
          <button type="button" data-testid="sim-save-run" className={BTN_PRIMARY} disabled={!!saving} onClick={() => save(true)}>{saving === 'run' ? 'Saving…' : 'Save and run'}</button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(380px,30rem)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden">
        {/* ── the form ── */}
        <div data-testid="sim-form" className="relative space-y-4 p-4 lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-gray-800">
          {!simulationId && selectedBuildingId && selectedBuildingId !== load.buildingId && (
            <p data-testid="sim-other-building" role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
              This simulation is being set up for {building?.name ?? 'the building it was started for'}, not for the building now chosen in the bar. It will be saved there.
            </p>
          )}
          {notice && <p data-testid="sim-notice" role="status" className="rounded-lg border border-gray-700 bg-[#111118] px-3 py-2 text-sm text-gray-200">{notice}</p>}
          {attempted && placed.count > 0 && (
            <p data-testid="sim-save-blocked" role="alert" className="rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-sm text-orange-200">
              Not saved: {placed.count === 1 ? 'one thing needs' : `${placed.count} things need`} to be put right first. {placed.count === 1 ? 'It is' : 'They are'} marked below.
            </p>
          )}
          {saveError && <p data-testid="sim-save-error" role="alert" className="rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-sm text-orange-200">Not saved: {saveError}</p>}
          <IssueList messages={placed.form.general} testId="sim-issue" />

          <section className="space-y-3">
            <label className="block">
              <span className="mb-1 flex items-baseline justify-between text-xs text-gray-400"><span>Name</span><span className="tabular-nums text-gray-600">{draft.name.length}/{MAX_NAME_LENGTH}</span></span>
              <input
                type="text" data-testid="sim-name" value={draft.name} maxLength={MAX_NAME_LENGTH} aria-invalid={placed.form.name.length > 0 || undefined}
                onChange={(e) => patch({ name: e.target.value })} placeholder="For example: Cold snap with two boilers out" className={`${FIELD} h-10 w-full`}
              />
              <IssueList messages={placed.form.name} testId="sim-issue" />
            </label>
            <label className="block">
              <span className="mb-1 flex items-baseline justify-between text-xs text-gray-400"><span>Description (optional)</span><span className="tabular-nums text-gray-600">{draft.description.length}/{MAX_DESCRIPTION_LENGTH}</span></span>
              <textarea
                data-testid="sim-description" value={draft.description} maxLength={MAX_DESCRIPTION_LENGTH} rows={2} aria-invalid={placed.form.description.length > 0 || undefined}
                onChange={(e) => patch({ description: e.target.value })} placeholder="What this is meant to find out" className={`${FIELD} w-full py-2`}
              />
              <IssueList messages={placed.form.description} testId="sim-issue" />
            </label>
          </section>

          <section data-testid="sim-window" className="rounded-lg border border-gray-800 bg-[#111118] p-3">
            <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Window of time</h2>
            <fieldset>
              <legend className="mb-1 text-xs text-gray-400">Starts</legend>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <label className="flex min-h-[40px] items-center gap-2 text-sm text-gray-200">
                  <input type="radio" name="sim-start" data-testid="sim-start-now" checked={draft.start === 'now'} onChange={() => patch({ start: 'now' })} className="accent-blue-500" />
                  When it is run
                </label>
                <label className="flex min-h-[40px] items-center gap-2 text-sm text-gray-200">
                  <input type="radio" name="sim-start" data-testid="sim-start-date" checked={draft.start === 'date'} onChange={() => patch({ start: 'date' })} className="accent-blue-500" />
                  On a date
                </label>
                {draft.start === 'date' && (
                  <input
                    type="date" data-testid="sim-start-date-value" aria-label="Start date (midnight, Seattle time)" value={draft.date} min="2000-01-01" max="2100-12-31"
                    onChange={(e) => patch({ date: e.target.value })} className={`${FIELD} h-10 [color-scheme:dark]`}
                  />
                )}
              </div>
            </fieldset>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-gray-400">Length</span>
              <NumberField label="Length of the simulation" testId="sim-length-value" value={draft.lengthValue} min={1} step={1} invalid={placed.form.window.length > 0} onChange={(lengthValue) => patch({ lengthValue })} />
              <select data-testid="sim-length-unit" aria-label="Unit of the length" value={draft.lengthUnit} onChange={(e) => patch({ lengthUnit: e.target.value as WindowUnit })} className={`${FIELD} h-10`}>
                {WINDOW_UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
              </select>
              <span className="text-[11px] text-gray-500">at most {catalog.limits.maxWindowDays} days</span>
            </div>
            <IssueList messages={placed.form.window} testId="sim-issue" />
            {summary && placed.form.window.length === 0 && (
              <p data-testid="sim-window-summary" data-ok={summary.ok} className="mt-2 text-xs leading-snug text-gray-300">
                {summary.span}
                {summary.resolution && <span data-testid="sim-window-resolution" className="mt-0.5 block text-gray-500">{summary.resolution}</span>}
              </p>
            )}
            <p className="mt-1 text-[11px] leading-snug text-gray-500">
              Where there is no weather record or forecast for the window, the model uses a generated Seattle climate; the results say which it was.
            </p>
          </section>

          <section>
            <h2 className="mb-2 flex items-baseline justify-between text-[10px] font-semibold uppercase tracking-wider text-gray-500">
              <span>What the simulation includes</span>
              <span data-testid="sim-item-count" className="font-normal normal-case tracking-normal">{draft.items.length} of {catalog.limits.maxItems}</span>
            </h2>
            <AddBar
              index={entries}
              included={included}
              full={full}
              maxItems={catalog.limits.maxItems}
              onAddKind={(type: Extract<ItemType, 'weather' | 'utility' | 'control'>) => add({ type }, true)}
              onAddEntry={(entry) => add(entry.kind === 'equipment' ? { type: 'equipment', nodeId: entry.id } : { type: 'sensor', sensorId: entry.id }, true)}
              onSelectEntry={(entry) => {
                const item = entryItem(entry);
                if (!item) return;
                scrollTo.current = item.id;
                select(item.id, true);
              }}
            />
            {draft.items.length === 0 ? (
              <p data-testid="sim-items-empty" className="mt-3 rounded-lg border border-dashed border-gray-700 p-4 text-center text-xs text-gray-500">
                Nothing yet. With no items, the simulation runs the building as it is over the window.
              </p>
            ) : (
              <ul data-testid="sim-items" className="mt-3 space-y-3">
                {draft.items.map((item) => (
                  <ItemCard
                    key={item.id}
                    item={item}
                    catalog={catalog}
                    index={index}
                    selected={item.id === selectedId}
                    issues={placed.items.get(item.id)}
                    onChange={changeItem}
                    onRemove={() => remove(item.id)}
                    onSelect={() => { if (item.id !== selectedId) select(item.id, true); }}
                    onShow={() => showInScene(item.id)}
                  />
                ))}
              </ul>
            )}
          </section>

          {/* Below the desktop width the 3D view folds away under the form. */}
          {!isDesktop && (
            <button type="button" data-testid="sim-scene-toggle" aria-expanded={sceneOpen} onClick={() => setSceneOpen((open) => !open)} className={`${BTN_PLAIN} w-full`}>
              {sceneOpen ? 'Hide the building in 3D' : `Show the building in 3D${marks.length > 0 ? ` (${marks.length} marked)` : ''}`}
            </button>
          )}
        </div>

        {/* ── the building ── */}
        <div ref={sceneBox} data-testid="sim-scene-pane" className={`relative ${isDesktop ? 'min-h-0' : sceneOpen ? 'h-[70vh] border-t border-gray-800' : 'hidden'}`}>
          {sceneMounted && building ? (
            <SimulationScene
              building={building}
              marks={marks}
              selectedKeys={selectedKeys}
              candidate={candidatePlace && candidate ? { ...candidate, name: candidatePlace.name, ...candidatePlace.position } : null}
              showSensors={showSensors}
              goal={goal}
              maxLabels={isDesktop ? 14 : 6}
              onPick={pick}
            >
              <div {...SCENE_HUD} className="absolute left-2 top-2 z-20 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-1.5">
                <button
                  type="button" data-testid="sim-scene-sensors" aria-pressed={showSensors} onClick={() => setShowSensors((on) => !on)}
                  className="min-h-[36px] rounded-md border border-gray-700 bg-[#0d0d14]/90 px-2.5 text-xs text-gray-200 backdrop-blur-sm hover:bg-[#1a1a28] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  {showSensors ? `Hide the other sensors` : `Show all ${catalog.sensors.length} sensors`}
                </button>
                <button
                  type="button" data-testid="sim-scene-frame" disabled={marks.length === 0}
                  onClick={() => { const bounds = boundsOf(marks); if (bounds) setGoal({ kind: 'frame', bounds, nonce: nonce.current++ }); }}
                  className="min-h-[36px] rounded-md border border-gray-700 bg-[#0d0d14]/90 px-2.5 text-xs text-gray-200 backdrop-blur-sm hover:bg-[#1a1a28] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
                >
                  Show what is included ({marks.length})
                </button>
                <button
                  type="button" data-testid="sim-scene-home" onClick={() => setGoal({ kind: 'home', nonce: nonce.current++ })}
                  className="min-h-[36px] rounded-md border border-gray-700 bg-[#0d0d14]/90 px-2.5 text-xs text-gray-200 backdrop-blur-sm hover:bg-[#1a1a28] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  Whole building
                </button>
              </div>

              {/* Weather and controls have no place in the building: they are named here, so the view shows all that is included. */}
              {draft.items.some((i) => i.type === 'weather' || i.type === 'control') && (
                <div {...SCENE_HUD} data-testid="sim-scene-also" className="absolute right-2 top-2 z-20 flex max-w-[min(20rem,45%)] flex-col items-end gap-1 max-lg:top-24">
                  <span className="rounded bg-[#0d0d14]/80 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-gray-400 backdrop-blur-sm">Also in the simulation</span>
                  {draft.items.filter((i) => i.type === 'weather' || i.type === 'control').map((i) => (
                    <button
                      key={i.id} type="button" data-testid="sim-scene-also-item" data-item-id={i.id} data-selected={i.id === selectedId}
                      onClick={() => { scrollTo.current = i.id; select(i.id, false); }}
                      className={`inline-flex max-w-full items-center gap-1.5 rounded border bg-[#0d0d14]/95 px-1.5 py-0.5 text-left text-[11px] font-medium text-white shadow-lg backdrop-blur-sm hover:bg-[#1a1a28] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${i.id === selectedId ? 'border-white' : 'border-sky-500/70'}`}
                    >
                      <span className="text-sky-400"><ItemTypeIcon type={i.type} className="h-3 w-3" /></span>
                      <span className="truncate">{placelessLabel(i, catalog)}</span>
                    </button>
                  ))}
                </div>
              )}

              <div {...SCENE_HUD} className="absolute bottom-2 left-2 z-20 w-[min(26rem,calc(100%-1rem))]">
                {candidate && candidatePlace ? (
                  <div data-testid="sim-scene-offer" data-kind={candidate.kind} data-id={candidate.id} role="dialog" aria-label={`Add ${candidatePlace.name}?`} className="rounded-lg border border-gray-600 bg-[#0d0d14]/95 p-3 shadow-xl backdrop-blur-sm">
                    <div className="text-sm font-medium text-white">{candidatePlace.name}</div>
                    <div className="text-xs text-gray-400">
                      {candidateNode
                        ? ['Equipment', systemLabel(candidateNode.systemType), placeLabel(candidateNode.structureName, candidateNode.floorName)].filter(Boolean).join(' · ')
                        : candidateSensor
                          ? ['Sensor', systemLabel(candidateSensor.type), placeLabel(candidateSensor.structureName, candidateSensor.floorName)].filter(Boolean).join(' · ')
                          : ''}
                    </div>
                    {candidateNode && (
                      <div className="mt-1 text-[11px] leading-snug text-gray-500">
                        {candidateNode.modelKind ? 'The behaviour model follows it.' : 'The behaviour model has no counterpart for it: only the twin’s drawing answers.'}
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button" data-testid="sim-scene-offer-add" className={BTN_PRIMARY} disabled={full} autoFocus
                        onClick={() => add(candidate.kind === 'node' ? { type: 'equipment', nodeId: candidate.id } : { type: 'sensor', sensorId: candidate.id }, false)}
                      >
                        {candidate.kind === 'node' ? 'Take it out of service' : 'Set what it reads'}
                      </button>
                      <button type="button" data-testid="sim-scene-offer-dismiss" className={BTN_PLAIN} onClick={() => setCandidate(null)}>Not now</button>
                    </div>
                  </div>
                ) : (
                  <p data-testid="sim-scene-hint" className="pointer-events-none inline-block rounded-md bg-[#0d0d14]/80 px-2 py-1 text-[11px] leading-snug text-gray-400 backdrop-blur-sm">
                    <span className="text-sky-400">◯</span> in the simulation · <span className="text-white">◎</span> the item chosen in the list. Click equipment or a sensor to add it; drag to turn, scroll to zoom.
                  </p>
                )}
              </div>
            </SimulationScene>
          ) : (
            (isDesktop || sceneOpen) && (
              <div data-testid="sim-scene-waiting" className="flex h-full items-center justify-center p-4 text-center text-sm text-gray-500">
                {building || buildingLoading ? <span className="animate-pulse">Loading the 3D view…</span> : 'The 3D view could not be loaded. The simulation can still be set up and saved from the list on the left.'}
              </div>
            )
          )}
        </div>
      </div>

      {/* ── leaving with unsaved changes ── */}
      {leaveTo !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setLeaveTo(null)}>
          <div
            data-testid="sim-leave-dialog" role="alertdialog" aria-modal="true" aria-labelledby="sim-leave-title" onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Escape') setLeaveTo(null); }}
            className="w-full max-w-sm rounded-lg border border-gray-700 bg-[#111118] p-4 shadow-2xl"
          >
            <h2 id="sim-leave-title" className="text-base font-semibold text-white">Leave without saving?</h2>
            <p className="mt-1 text-sm text-gray-400">
              {simulationId ? 'Your changes to this simulation are not saved.' : 'This simulation is not saved yet.'} If you leave now they are lost.
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" data-testid="sim-leave-stay" className={BTN_PLAIN} autoFocus onClick={() => setLeaveTo(null)}>Stay here</button>
              <button type="button" data-testid="sim-leave-confirm" className={BTN_DANGER} onClick={() => go(leaveTo)}>Leave without saving</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div data-testid="sim-editor" data-loading="false" className="mx-auto max-w-3xl p-4 md:p-6">
      <Link href="/whatif" className="text-xs text-gray-400 hover:text-gray-200">← Saved simulations</Link>
      <h1 className="mb-3 text-lg font-semibold text-white">{title}</h1>
      {children}
    </div>
  );
}
