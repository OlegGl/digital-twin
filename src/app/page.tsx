'use client';

import { Suspense, useState, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { Sensor, SensorType, SystemNode } from '@/types';
import { useSelectedBuildingId } from '@/lib/buildingStore';
import { useAlerts } from '@/lib/monitoring/client';
import type { Alert } from '@/lib/monitoring/types';
import SceneAlertsOverlay from '@/components/monitoring/SceneAlertsOverlay';
import { sensorPlace, sensorsFromConfig } from '@/components/building/sceneData';
import { sensorLimits } from '@/components/monitoring/sensorLimits';
import type { BuildingConfig } from '@/lib/buildingSchema';
import Legend from '@/components/building/Legend';
import SensorPanel from '@/components/building/SensorPanel';
import SystemNodePanel from '@/components/building/SystemNodePanel';
import Configurator from '@/components/building/Configurator';
import type { CameraGoal } from '@/components/building/BuildingScene';
import ContextWindow from '@/components/scene/ContextWindow';
import { SiteLine } from '@/components/realworld/RealWorld';
import { useRealWorld } from '@/lib/realworld/client';
import { useModel } from '@/lib/model/client';
import { sensorOrigin } from '@/components/DataOrigin';
import SceneBreadcrumb, { type Crumb } from '@/components/scene/SceneBreadcrumb';
import { buildSceneIndex, groupHealth, writeSelection, type SceneSelection } from '@/components/scene/sceneNav';
import type { GroupState } from '@/components/monitoring/HealthOverview';
import { usePredictions } from '@/lib/predict/client';
import { useSession } from '@/lib/platform/client';
import { applyFocus, equipmentOfSensor, focusKey, focusSentence, menuActions, parseFocus, ROLE_LABEL, type FocusSubject, type MenuActionId } from '@/lib/faultFocus';
import { useFaultFocus } from '@/components/scene/fault/useFaultFocus';
import FaultFocusPanel from '@/components/scene/fault/FaultFocusPanel';
import FaultContextMenu from '@/components/scene/fault/FaultContextMenu';
import FocusBar from '@/components/scene/fault/FocusBar';
import FocusChip from '@/components/scene/fault/FocusChip';
import { ROLE_STYLE, SEVERITY_HEX, itemKey, type ItemRef } from '@/components/scene/fault/focusStyle';

const BuildingScene = dynamic(() => import('@/components/building/BuildingScene'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-[#0a0a0f]">
      <div className="text-gray-500 text-sm animate-pulse">Loading 3D Scene...</div>
    </div>
  ),
});

const ALL_TYPES = Object.values(SensorType);

function useMedia(query: string) {
  return useSyncExternalStore(
    (listener) => {
      const mq = window.matchMedia(query);
      mq.addEventListener('change', listener);
      return () => mq.removeEventListener('change', listener);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
const useIsPhone = () => useMedia('(max-width: 639px)');
/** Too narrow for the context window and the sensor panel side by side. */
const useIsNarrow = () => useMedia('(max-width: 1179px)');

const SENSOR_PANEL_PX = 384;
const WINDOW_PX = 336;
const GAP_PX = 16;

/** The operator is typing: keys belong to the field, not to the scene. */
function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

interface LoadedBuilding {
  id: string;
  config: BuildingConfig | null;
}

function HomeInner() {
  const searchParams = useSearchParams();
  const sensorParam = searchParams.get('sensor');
  const structureParam = searchParams.get('structure');
  const floorParam = searchParams.get('floor');
  // Site › Structure › Floor › Point, mirrored in the address:
  // `/?sensor=<id>` selects that sensor on load and points the camera at it;
  // `/?structure=<id>&floor=<id>` opens that structure (and floor).
  const [selection, setSelection] = useState<SceneSelection>({
    structureId: structureParam,
    floorId: structureParam ? floorParam : null,
    sensorId: sensorParam,
  });
  const selectedSensorId = selection.sensorId;
  const [focus, setFocus] = useState<CameraGoal | null>(
    sensorParam
      ? { kind: 'sensor', sensorId: sensorParam, nonce: 0 }
      : structureParam
        ? { kind: 'structure', structureId: structureParam, floorId: floorParam, nonce: 0 }
        : null,
  );
  // null = automatic: folded while a point's own panel is open.
  const [windowFolded, setWindowFolded] = useState<boolean | null>(null);
  // ── Fault focus: one problem, and only what is relevant to it ─────────────
  // `/?alert=`, `/?warning=`, `/?incident=`, `/?node=&focus=1`, `/?sensor=&focus=1` (src/lib/faultFocus/url.ts).
  // A stack, so "show what it feeds" from inside a fault can be stepped back out of with Esc.
  const urlSubject = parseFocus(searchParams);
  const urlKey = focusKey(urlSubject);
  const [focusStack, setFocusStack] = useState<FocusSubject[]>(() => (urlSubject ? [urlSubject] : []));
  const focusSubject = focusStack[focusStack.length - 1] ?? null;
  // A navigation to this page with another subject in the address (a link from an alert, the back button).
  const [seenUrlKey, setSeenUrlKey] = useState(urlKey);
  if (urlKey !== seenUrlKey) {
    setSeenUrlKey(urlKey);
    if (urlKey !== focusKey(focusSubject)) setFocusStack(urlSubject ? [urlSubject] : []);
  }
  const [focusShowAll, setFocusShowAll] = useState(false);
  const [focusStep, setFocusStep] = useState<{ key: string; item: ItemRef | null; nonce: number }>({ key: '', item: null, nonce: 0 });
  const [focusMenu, setFocusMenu] = useState<{ item: ItemRef; at: { x: number; y: number } } | null>(null);
  const [focusPanelFolded, setFocusPanelFolded] = useState<boolean | null>(null);
  const [trendSensor, setTrendSensor] = useState<{ key: string; id: string } | null>(null);
  const [labelsShown, setLabelsShown] = useState<number | null>(null);
  const lastPointer = useRef({ x: 0, y: 0 });
  const [showKeys, setShowKeys] = useState(false);
  const [selectedNode, setSelectedNode] = useState<SystemNode | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [wireframeMode, setWireframeMode] = useState(false);
  const [visibleSystems, setVisibleSystems] = useState<Set<SensorType>>(new Set(ALL_TYPES));
  const [selectedId] = useSelectedBuildingId();
  const [loadedBuilding, setLoadedBuilding] = useState<LoadedBuilding | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const isPhone = useIsPhone();
  const isNarrow = useIsNarrow();
  const alerts = useAlerts(selectedId);
  const realWorld = useRealWorld(selectedId);
  const model = useModel(selectedId);
  const predictions = usePredictions(focusSubject ? selectedId : null, alerts.data?.generatedAt ?? '');
  const { can } = useSession();
  const sensorStatus = alerts.data?.sensorStatus;
  const alertSensorCount = sensorStatus ? Object.keys(sensorStatus).length : 0;

  // Only ever the selected building's own configuration: while it loads (or if it
  // fails) nothing else is drawn in its place.
  const buildingState = loadedBuilding && loadedBuilding.id === selectedId ? loadedBuilding : null;
  const buildingConfig = buildingState?.config ?? null;
  const buildingFailed = !!buildingState && !buildingState.config;

  const sensors = useMemo(() => (buildingConfig ? sensorsFromConfig(buildingConfig) : []), [buildingConfig]);
  const selectedSensor = useMemo(
    () => (selectedSensorId ? sensors.find((s) => s.id === selectedSensorId) ?? null : null),
    [sensors, selectedSensorId],
  );
  // The open alert of the selected point — one whose fault is present before one that has returned to normal.
  const selectedOpen = selectedSensor ? alerts.open.filter((a) => a.sensorId === selectedSensor.id) : [];
  const selectedAlert = selectedOpen.find((a) => a.condition === 'active') ?? selectedOpen[0] ?? null;

  // ── Navigation: Site › Structure › Floor › Point ──────────────────────────
  const sceneIndex = useMemo(() => buildSceneIndex(buildingConfig), [buildingConfig]);
  // A point always sits in its structure: selecting one (or a deep link to one) focuses that structure.
  const sensorPlaceIds = selectedSensor ? sceneIndex.placeOf.get(selectedSensor.id) ?? null : null;
  const focusedEntry =
    sceneIndex.byId.get(selection.structureId ?? '') ?? sceneIndex.byId.get(sensorPlaceIds?.structureId ?? '') ?? null;
  const focusedFloor =
    focusedEntry && selection.floorId ? focusedEntry.floors.find((f) => f.floor.id === selection.floorId) ?? null : null;
  const structureId = focusedEntry?.structure.id ?? null;
  const floorId = focusedFloor?.floor.id ?? null;

  const navigate = useCallback((next: SceneSelection, camera?: (nonce: number) => CameraGoal) => {
    setSelection(next);
    writeSelection(next);
    if (camera) setFocus((prev) => camera((prev?.nonce ?? 0) + 1));
  }, []);

  const selectSensor = useCallback(
    (sensor: Sensor | null) => {
      if (!sensor) {
        navigate({ structureId, floorId, sensorId: null });
        return;
      }
      setSelectedNode(null);
      setWindowFolded(null);
      const place = sceneIndex.placeOf.get(sensor.id);
      navigate({
        structureId: place?.structureId ?? structureId,
        // Stay on the picked floor only if the point is on it.
        floorId: place && place.floorId === floorId ? floorId : null,
        sensorId: sensor.id,
      });
    },
    [navigate, sceneIndex, structureId, floorId],
  );

  /** Select a point and fly to it (alert lists, off-screen indicators, the context window). */
  const showPoint = useCallback(
    (sensorId: string) => {
      setSelectedNode(null);
      setWindowFolded(null);
      const place = sceneIndex.placeOf.get(sensorId);
      navigate(
        {
          structureId: place?.structureId ?? null,
          floorId: place && place.floorId === floorId ? floorId : null,
          sensorId,
        },
        (nonce) => ({ kind: 'sensor', sensorId, nonce }),
      );
    },
    [navigate, sceneIndex, floorId],
  );

  // ── Fault focus ───────────────────────────────────────────────────────────
  const resolvedFocus = useFaultFocus(focusSubject, buildingConfig, alerts, predictions);
  const faultFocus = resolvedFocus?.state === 'ready' ? resolvedFocus.focus : null;
  const inFocus = !!focusSubject;
  const focusKeyNow = resolvedFocus?.key ?? '';
  const currentItem = focusStep.key === focusKeyNow ? focusStep.item : null;

  /** The address follows the focus; the point selection underneath is kept for the way back. */
  const writeFocus = useCallback(
    (subject: FocusSubject | null) => {
      const url = new URL(window.location.href);
      applyFocus(url.searchParams, subject);
      if (subject?.kind !== 'point') {
        if (selectedSensorId) url.searchParams.set('sensor', selectedSensorId);
        else url.searchParams.delete('sensor');
      }
      const next = `${url.pathname}${url.search}`;
      if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, '', next);
    },
    [selectedSensorId],
  );
  const setFocusTo = useCallback(
    (stack: FocusSubject[]) => {
      setFocusStack(stack);
      setFocusMenu(null);
      setSelectedNode(null);
      if (stack.length === 0) setFocusShowAll(false);
      writeFocus(stack[stack.length - 1] ?? null);
    },
    [writeFocus],
  );
  /** Put a problem in focus (from the alerts overlay, a link, a context menu). */
  const enterFocus = useCallback((subject: FocusSubject) => setFocusTo([subject]), [setFocusTo]);
  /** Re-run the focus from inside it ("show what it feeds"): Esc comes back here. */
  const pushFocus = useCallback(
    (subject: FocusSubject) => {
      if (focusKey(subject) === focusKey(focusSubject)) return;
      setFocusTo([...focusStack, subject]);
    },
    [focusStack, focusSubject, setFocusTo],
  );
  /** Esc: one level back — out of a trace into the fault it came from, then out to where the operator was. */
  const leaveFocus = useCallback(() => setFocusTo(focusStack.slice(0, -1)), [focusStack, setFocusTo]);
  const closeFocus = useCallback(() => setFocusTo([]), [setFocusTo]);
  const focusAlert = useCallback((alert: Alert) => enterFocus({ kind: 'alert', id: alert.id }), [enterFocus]);

  const goToItem = useCallback(
    (item: ItemRef) => setFocusStep((prev) => ({ key: focusKeyNow, item, nonce: prev.nonce + 1 })),
    [focusKeyNow],
  );
  const stepFocus = useCallback(
    (delta: number) => {
      const steps = faultFocus?.steps ?? [];
      if (steps.length === 0) return;
      const at = currentItem ? steps.findIndex((st) => st.kind === currentItem.kind && st.id === currentItem.id) : -1;
      const next = at < 0 ? (delta > 0 ? 0 : steps.length - 1) : (at + delta + steps.length) % steps.length;
      goToItem({ kind: steps[next].kind, id: steps[next].id });
    },
    [faultFocus, currentItem, goToItem],
  );
  const openFocusMenu = useCallback((item: ItemRef, at?: { x: number; y: number }) => {
    setFocusMenu({ item, at: at ?? { ...lastPointer.current } });
  }, []);

  const goSite = useCallback(() => {
    navigate({ structureId: null, floorId: null, sensorId: null }, (nonce) => ({ kind: 'home', nonce }));
  }, [navigate]);

  const goStructure = useCallback(
    (id: string, floor: string | null = null) => {
      setWindowFolded(null);
      navigate({ structureId: id, floorId: floor, sensorId: null }, (nonce) => ({ kind: 'structure', structureId: id, floorId: floor, nonce }));
    },
    [navigate],
  );

  /** A marker or a structure's volume was clicked: into it — or, if it already has the focus, back out. */
  const toggleStructure = useCallback(
    (id: string) => {
      if (id === structureId && !floorId && !selectedSensorId) goSite();
      else goStructure(id);
    },
    [structureId, floorId, selectedSensorId, goSite, goStructure],
  );

  const stepFloor = useCallback(
    (delta: number) => {
      if (!focusedEntry || focusedEntry.floors.length < 2) return;
      const floors = focusedEntry.floors;
      const at = focusedFloor ? floors.indexOf(focusedFloor) : -1;
      const next = at < 0 ? (delta > 0 ? 0 : floors.length - 1) : at + delta;
      goStructure(focusedEntry.structure.id, next < 0 || next >= floors.length ? null : floors[next].floor.id);
    },
    [focusedEntry, focusedFloor, goStructure],
  );

  /** One level up: point → floor → structure → site. */
  const goUp = useCallback(() => {
    if (selectedSensorId) navigate({ structureId, floorId, sensorId: null });
    else if (structureId && floorId) goStructure(structureId);
    else if (structureId) goSite();
  }, [selectedSensorId, structureId, floorId, navigate, goStructure, goSite]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (inFocus) {
        // Fault focus has its own keys: Esc back out, `,` and `.` along the chain.
        if (e.key === 'Escape') {
          if (focusMenu) setFocusMenu(null);
          else if (showConfig) setShowConfig(false);
          else leaveFocus();
        } else if (showConfig) return;
        else if (e.key === ',') stepFocus(-1);
        else if (e.key === '.') stepFocus(1);
        else return;
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape') {
        if (showConfig) setShowConfig(false);
        else if (selectedNode) setSelectedNode(null);
        else goUp();
      } else if (showConfig) {
        return;
      } else if (e.key === '[') stepFloor(-1);
      else if (e.key === ']') stepFloor(1);
      else if (e.key === '0') goSite();
      else if (e.key === '?') setShowKeys((v) => !v);
      else if (/^[1-9]$/.test(e.key)) {
        const entry = sceneIndex.structures[Number(e.key) - 1];
        if (entry) goStructure(entry.structure.id);
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goUp, goSite, goStructure, stepFloor, sceneIndex, showConfig, selectedNode, inFocus, focusMenu, leaveFocus, stepFocus]);

  const structureHealth = useMemo(() => {
    const map = new Map<string, GroupState>();
    for (const entry of sceneIndex.structures) map.set(entry.structure.id, groupHealth(alerts.data, alerts.open, entry.sensorIds));
    return map;
  }, [sceneIndex, alerts.data, alerts.open]);

  // Load building config when selection changes
  useEffect(() => {
    if (!selectedId) return;
    // Ignore a response that arrives after the selection has changed again.
    let stale = false;
    fetch(`/api/buildings/${selectedId}`)
      .then((r) => (r.ok ? (r.json() as Promise<BuildingConfig>) : null))
      .then((data) => { if (!stale) setLoadedBuilding({ id: selectedId, config: data }); })
      .catch(() => { if (!stale) setLoadedBuilding({ id: selectedId, config: null }); });
    return () => { stale = true; };
  }, [selectedId, reloadNonce]);

  const selectedConfig = useMemo(() => {
    if (!buildingConfig || !selectedSensor) return null;
    for (const f of buildingConfig.floors) {
      const found = f.sensors.find((x) => x.id === selectedSensor.id);
      if (found) return found;
    }
    return null;
  }, [buildingConfig, selectedSensor]);
  const selectedLimits = useMemo(() => (selectedConfig ? sensorLimits(selectedConfig) : []), [selectedConfig]);
  // Still in alarm but its alert was resolved: keep the link to that alert.
  const resolvedActiveAlert =
    selectedSensor && selectedAlert?.condition !== 'active' && sensorStatus?.[selectedSensor.id]
      ? alerts.data?.alerts.find(
          (a) => a.sensorId === selectedSensor.id && a.workflow === 'resolved' && a.condition === 'active',
        ) ?? null
      : null;

  const toggleWireframe = useCallback(() => {
    setWireframeMode((prev) => !prev);
    setSelectedNode(null);
  }, []);

  const toggleSystem = useCallback((type: SensorType) => {
    setVisibleSystems((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }, []);

  const handleNodeSelect = useCallback(
    (node: SystemNode) => {
      setSelectedNode(node);
      navigate({ structureId, floorId, sensorId: null });
    },
    [navigate, structureId, floorId],
  );

  // One floating window beside (never under) the point's panel; on small screens the panel takes its place.
  // In fault focus the focus panel takes the place of both.
  const sensorPanelShown = !!selectedSensor && !inFocus;
  const windowShown = !inFocus && !!focusedEntry && !(selectedSensor && (isPhone || isNarrow)) && !(selectedNode && wireframeMode);
  const windowCollapsed = windowFolded ?? !!selectedSensor;
  // On a phone the sheet starts folded: the scene is the point of the exercise.
  const focusPanelCollapsed = focusPanelFolded ?? false;
  const focusPanelShown = !!faultFocus && !!resolvedFocus;
  const rightPanelPx = inFocus
    ? focusPanelShown && !focusPanelCollapsed && !isPhone
      ? WINDOW_PX + GAP_PX
      : 0
    : selectedSensor
      ? SENSOR_PANEL_PX
      : windowShown && !windowCollapsed && !isPhone
        ? WINDOW_PX + GAP_PX
        : 0;
  const scenePanel: 'right' | 'bottom' | null = isPhone
    ? (inFocus ? focusPanelShown && !focusPanelCollapsed : selectedSensor || (windowShown && !windowCollapsed))
      ? 'bottom'
      : null
    : rightPanelPx
      ? 'right'
      : null;

  // The context menu of one mark, label or list row.
  const menuItem = focusMenu?.item ?? null;
  const menuSensor = menuItem?.kind === 'sensor' ? sensors.find((sn) => sn.id === menuItem.id) ?? null : null;
  const menuNode = menuItem?.kind === 'node' ? buildingConfig?.systems.flatMap((sy) => sy.nodes).find((n) => n.id === menuItem.id) ?? null : null;
  const menuInSet = menuItem
    ? menuItem.kind === 'sensor'
      ? faultFocus?.sensors.find((sn) => sn.id === menuItem.id)
      : faultFocus?.nodes.find((n) => n.id === menuItem.id)
    : undefined;
  const menuEquipment =
    menuItem?.kind === 'sensor' && buildingConfig
      ? faultFocus?.ties.find((t) => t.sensorId === menuItem.id)?.nodeId ?? equipmentOfSensor(buildingConfig, menuItem.id)
      : null;
  const realIncident = resolvedFocus?.incident && !resolvedFocus.incident.derived ? resolvedFocus.incident : null;
  const onMenuAction = (id: MenuActionId) => {
    if (!menuItem) return;
    const equipment = menuItem.kind === 'node' ? menuItem.id : menuEquipment;
    if (id === 'focus') {
      // In the set: look at it. Outside it ("show everything"): put it in focus — as its own fault when it has one.
      const ownAlert = menuItem.kind === 'sensor' ? alerts.open.find((a) => a.sensorId === menuItem.id) : undefined;
      if (menuInSet) goToItem(menuItem);
      else if (ownAlert) pushFocus({ kind: 'alert', id: ownAlert.id });
      else pushFocus(menuItem.kind === 'node' ? { kind: 'node', id: menuItem.id, trace: 'both' } : { kind: 'point', id: menuItem.id });
    } else if (id === 'feeds' && equipment) pushFocus({ kind: 'node', id: equipment, trace: 'feeds' });
    else if (id === 'fed-by' && equipment) pushFocus({ kind: 'node', id: equipment, trace: 'fedby' });
    else if (id === 'related') pushFocus(menuItem.kind === 'node' ? { kind: 'node', id: menuItem.id, trace: 'both' } : { kind: 'point', id: menuItem.id });
    else if (id === 'trend' && menuItem.kind === 'sensor') {
      setTrendSensor({ key: focusKeyNow, id: menuItem.id });
      setFocusPanelFolded(false);
    }
  };
  const causeColour = resolvedFocus?.severity ? SEVERITY_HEX[resolvedFocus.severity] : ROLE_STYLE.subject.hex;

  const crumbs: Crumb[] = [
    { key: 'site', label: buildingConfig?.name ?? 'Site', title: 'Whole site (0)', onClick: goSite },
  ];
  if (focusedEntry) {
    const id = focusedEntry.structure.id;
    crumbs.push({ key: 'structure', label: focusedEntry.shortName, title: focusedEntry.structure.name, onClick: () => goStructure(id) });
    if (focusedFloor) {
      const fid = focusedFloor.floor.id;
      crumbs.push({ key: 'floor', label: focusedFloor.short, title: focusedFloor.floor.name, onClick: () => goStructure(id, fid) });
    }
  }
  if (selectedSensor) crumbs.push({ key: 'point', label: selectedSensor.name });

  return (
    <div
      data-testid="scene-root"
      data-alert-sensor-count={alertSensorCount}
      data-selected-sensor={selectedSensor?.id ?? ''}
      data-focus-structure={structureId ?? ''}
      data-focus-floor={floorId ?? ''}
      data-monitoring={alerts.data ? 'ok' : alerts.error ? 'unavailable' : 'loading'}
      onPointerDownCapture={(e) => {
        lastPointer.current = { x: e.clientX, y: e.clientY };
      }}
      className="relative w-full h-full overflow-hidden"
    >
      {!buildingConfig ? (
        <div className="flex h-full w-full items-center justify-center bg-[#0a0a0f] p-6 text-center">
          {buildingFailed ? (
            <div data-testid="scene-building-error" role="alert">
              <div className="text-sm font-semibold text-white">This building could not be loaded</div>
              <p className="mt-1 text-sm text-gray-400">The 3D view is not shown rather than showing a different building.</p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="mt-3 inline-flex min-h-[40px] items-center rounded-md border border-gray-600 px-4 text-sm text-gray-100 hover:bg-white/5"
              >
                Try again
              </button>
            </div>
          ) : (
            <div className="text-sm text-gray-500 animate-pulse">Loading building…</div>
          )}
        </div>
      ) : (
      <BuildingScene
        panel={scenePanel}
        panelWidth={rightPanelPx || SENSOR_PANEL_PX}
        sceneIndex={sceneIndex}
        focusStructureId={structureId}
        focusFloorId={floorId}
        onStructureSelect={toggleStructure}
        structureHealth={structureHealth}
        latestValues={alerts.data?.latestValues}
        onFaultFocus={showPoint}
        onSensorSelect={inFocus ? (sensor) => openFocusMenu({ kind: 'sensor', id: sensor.id }) : selectSensor}
        fault={
          faultFocus && resolvedFocus
            ? {
                focus: faultFocus,
                key: focusKeyNow,
                severity: resolvedFocus.severity,
                showAll: focusShowAll,
                current: currentItem,
                stepNonce: focusStep.key === focusKeyNow ? focusStep.nonce : 0,
                maxLabels: isPhone ? 3 : 6,
                topInset: isPhone ? 56 : 0,
                onMenu: openFocusMenu,
                onGo: goToItem,
                onLabelsShown: setLabelsShown,
              }
            : null
        }
        wireframeMode={wireframeMode}
        visibleSystems={visibleSystems}
        onNodeSelect={handleNodeSelect}
        buildingConfig={buildingConfig}
        sensorStatus={sensorStatus}
        selectedSensorId={inFocus ? null : selectedSensor?.id ?? null}
        focus={focus}
      />
      )}

      {buildingConfig && inFocus && resolvedFocus && (
        <FocusChip
          subject={resolvedFocus.subject}
          state={resolvedFocus.state}
          title={faultFocus?.title ?? (resolvedFocus.state === 'loading' ? 'Loading…' : 'Not found')}
          sentence={faultFocus ? focusSentence(faultFocus) : resolvedFocus.message ?? ''}
          relevantCount={faultFocus?.relevantCount ?? 0}
          depth={focusStack.length}
          siteName={buildingConfig.name}
          message={resolvedFocus.message}
          shownAs={faultFocus?.subject.kind}
          onBack={leaveFocus}
          onClose={closeFocus}
        />
      )}

      {buildingConfig && !inFocus && (
        <SceneBreadcrumb
          crumbs={crumbs}
          className={sensorPanelShown && !isPhone ? 'max-w-[calc(100vw-26rem)]' : 'max-w-[calc(100vw-9.5rem)]'}
        />
      )}

      {/* On a phone in fault focus the row belongs to the focus bar; the alert count stays in the navigation. */}
      {!(inFocus && isPhone) && <SceneAlertsOverlay
        alerts={alerts}
        selectedSensorId={inFocus ? resolvedFocus?.alert?.sensorId ?? null : selectedSensor?.id ?? null}
        onSelect={focusAlert}
        compact={inFocus}
      />}

      {faultFocus && resolvedFocus && buildingConfig && (
        <>
          <FaultFocusPanel
            focus={faultFocus}
            subject={resolvedFocus.subject}
            building={buildingConfig}
            alerts={alerts}
            alert={resolvedFocus.alert}
            prediction={resolvedFocus.prediction}
            incident={resolvedFocus.incident}
            incidentsAvailable={resolvedFocus.incidentsAvailable}
            cost={resolvedFocus.cost}
            severity={resolvedFocus.severity}
            current={currentItem}
            trendSensorId={trendSensor?.key === focusKeyNow ? trendSensor.id : null}
            onGo={goToItem}
            onMenu={openFocusMenu}
            onClose={closeFocus}
            collapsed={focusPanelCollapsed}
            onToggleCollapsed={() => setFocusPanelFolded(!focusPanelCollapsed)}
            layout={isPhone ? 'sheet' : 'card'}
          />
          <FocusBar
            focus={faultFocus}
            causeColour={causeColour}
            showAll={focusShowAll}
            onToggleShowAll={() => setFocusShowAll((v) => !v)}
            stepIndex={currentItem ? faultFocus.steps.findIndex((st) => st.kind === currentItem.kind && st.id === currentItem.id) + 1 : 0}
            onStep={stepFocus}
            labelsShown={labelsShown}
            compact={isPhone}
          />
        </>
      )}

      {focusMenu && menuItem && (menuSensor || menuNode) && (
        <FaultContextMenu
          key={`${itemKey(menuItem)}|${focusMenu.at.x}|${focusMenu.at.y}`}
          at={focusMenu.at}
          title={menuSensor?.name ?? menuNode?.name ?? ''}
          subtitle={menuInSet ? `${ROLE_LABEL[menuInSet.role]} · ${menuInSet.reason}` : 'Not part of this problem'}
          glyph={menuInSet ? ROLE_STYLE[menuInSet.role].glyph : undefined}
          colour={menuInSet && (menuInSet.role === 'cause' || menuInSet.role === 'affected') ? causeColour : menuInSet ? ROLE_STYLE[menuInSet.role].hex : undefined}
          actions={menuActions({
            can,
            item: menuItem,
            equipmentId: menuEquipment,
            alertId: menuItem.kind === 'sensor' ? alerts.open.find((a) => a.sensorId === menuItem.id)?.id ?? null : null,
            incidentId: realIncident?.id ?? null,
            incidentsAvailable: resolvedFocus?.incidentsAvailable ?? false,
          })}
          onAction={onMenuAction}
          onClose={() => setFocusMenu(null)}
        />
      )}

      {windowShown && focusedEntry && (
        <ContextWindow
          entry={focusedEntry}
          floor={focusedFloor}
          alerts={alerts}
          realWorld={realWorld.data}
          model={model.data}
          selectedSensorId={selectedSensor?.id ?? null}
          collapsed={windowCollapsed}
          onToggleCollapsed={() => setWindowFolded(!windowCollapsed)}
          onClose={goSite}
          onFloor={(id) => goStructure(focusedEntry.structure.id, id)}
          onShowPoint={showPoint}
          layout={isPhone ? 'sheet' : 'card'}
          rightPx={selectedSensor ? SENSOR_PANEL_PX + GAP_PX : GAP_PX}
        />
      )}

      {/* Shortcuts: one quiet line, spelled out on demand */}
      {buildingConfig && sceneIndex.structures.length > 0 && !inFocus && (
        <div className="absolute bottom-4 left-[19rem] z-10 hidden text-[10px] text-gray-500 lg:block" data-testid="scene-keys" data-hud="keys">
          <button
            type="button"
            onClick={() => setShowKeys((v) => !v)}
            aria-expanded={showKeys}
            className="rounded border border-gray-800 bg-[#111118]/80 px-2 py-1 hover:text-gray-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            {showKeys ? (
              <span className="flex flex-wrap gap-x-3">
                <span><kbd className="text-gray-300">1</kbd>–<kbd className="text-gray-300">{sceneIndex.structures.length}</kbd> structure</span>
                <span><kbd className="text-gray-300">[</kbd> <kbd className="text-gray-300">]</kbd> floor down / up</span>
                <span><kbd className="text-gray-300">Esc</kbd> back one level</span>
                <span><kbd className="text-gray-300">0</kbd> whole site</span>
              </span>
            ) : (
              <span>
                {focusedEntry ? 'Esc back · [ ] floors' : 'Click a structure to open it'} · <kbd className="text-gray-300">?</kbd> keys
              </span>
            )}
          </button>
        </div>
      )}

      {!faultFocus && <Legend
        wireframeMode={wireframeMode}
        visibleSystems={visibleSystems}
        onToggleSystem={toggleSystem}
        site={realWorld.data ? <SiteLine data={realWorld.data} /> : undefined}
        hint={
          !wireframeMode && sceneIndex.structures.length > 0 && !focusedEntry
            ? 'Open a structure to see its points'
            : undefined
        }
      />}

      {sensorPanelShown && selectedSensor && (
        <SensorPanel
          sensor={selectedSensor}
          onClose={() => selectSensor(null)}
          status={alerts.data ? alerts.data.sensorStatus[selectedSensor.id] ?? 'normal' : null}
          alert={selectedAlert}
          resolvedActiveAlert={resolvedActiveAlert}
          limits={selectedLimits}
          latestValue={alerts.data?.latestValues ? alerts.data.latestValues[selectedSensor.id] : undefined}
          place={sensorPlace(buildingConfig, selectedSensor.floorId)}
          refreshKey={alerts.data?.generatedAt ?? ''}
          origin={sensorOrigin(alerts.data, selectedSensor.id)}
          realWorld={realWorld.data}
          buildingId={selectedId}
        />
      )}

      {selectedNode && wireframeMode && !selectedSensor && !inFocus && (
        <SystemNodePanel node={selectedNode} onClose={() => setSelectedNode(null)} />
      )}

      {!inFocus && <button
        onClick={toggleWireframe}
        data-hud="xray"
        className={`absolute top-4 right-16 z-20 min-w-[44px] min-h-[44px] px-3 flex items-center gap-2 rounded-lg border transition-all ${
          wireframeMode
            ? 'bg-blue-600/20 border-blue-500/50 text-blue-400'
            : 'bg-[#111118] border-gray-700 text-gray-400 hover:bg-[#1a1a28]'
        }`}
        title={wireframeMode ? 'Exit X-Ray view' : 'X-Ray: View MEP Systems'}
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
        <span className="text-xs font-medium hidden sm:inline">X-Ray</span>
      </button>}

      <button
        onClick={() => setShowConfig(!showConfig)}
        data-hud="config"
        className="absolute top-4 right-4 z-20 w-11 h-11 min-w-[44px] min-h-[44px] bg-[#111118] border border-gray-700 rounded-lg flex items-center justify-center hover:bg-[#1a1a28] transition-colors"
        title="Building Configuration"
      >
        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
      </button>

      {showConfig && <Configurator onClose={() => setShowConfig(false)} config={buildingConfig} />}
    </div>
  );
}

export default function Home() {
  return (
    <Suspense
      fallback={
        <div className="w-full h-full flex items-center justify-center bg-[#0a0a0f]">
          <div className="text-gray-500 text-sm animate-pulse">Loading 3D Scene...</div>
        </div>
      }
    >
      <HomeInner />
    </Suspense>
  );
}
