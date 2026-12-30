'use client';

import { Suspense, useState, useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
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

const BuildingScene = dynamic(() => import('@/components/building/BuildingScene'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-[#0a0a0f]">
      <div className="text-gray-500 text-sm animate-pulse">Loading 3D Scene...</div>
    </div>
  ),
});

const MEP_TYPES = new Set([SensorType.ELECTRICAL, SensorType.HVAC, SensorType.WATER, SensorType.GAS]);

function setSensorParam(sensorId: string | null) {
  // Keep the address shareable without a navigation (Next syncs useSearchParams).
  const url = new URL(window.location.href);
  if (sensorId) url.searchParams.set('sensor', sensorId);
  else url.searchParams.delete('sensor');
  window.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

const PHONE_QUERY = '(max-width: 639px)';
function subscribePhone(listener: () => void) {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener('change', listener);
  return () => mq.removeEventListener('change', listener);
}
const useIsPhone = () =>
  useSyncExternalStore(subscribePhone, () => window.matchMedia(PHONE_QUERY).matches, () => false);

interface LoadedBuilding {
  id: string;
  config: BuildingConfig | null;
}

function HomeInner() {
  const searchParams = useSearchParams();
  const sensorParam = searchParams.get('sensor');
  // `/?sensor=<id>` selects that sensor on load and points the camera at it.
  const [selectedSensorId, setSelectedSensorId] = useState<string | null>(sensorParam);
  const [focus, setFocus] = useState<{ sensorId: string; nonce: number } | null>(
    sensorParam ? { sensorId: sensorParam, nonce: 0 } : null,
  );
  const [selectedNode, setSelectedNode] = useState<SystemNode | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [wireframeMode, setWireframeMode] = useState(false);
  const [visibleSystems, setVisibleSystems] = useState<Set<SensorType>>(new Set(MEP_TYPES));
  const [selectedId] = useSelectedBuildingId();
  const [loadedBuilding, setLoadedBuilding] = useState<LoadedBuilding | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const isPhone = useIsPhone();
  const alerts = useAlerts(selectedId);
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

  const selectSensor = useCallback((sensor: Sensor | null) => {
    setSelectedSensorId(sensor ? sensor.id : null);
    if (sensor) setSelectedNode(null);
    setSensorParam(sensor ? sensor.id : null);
  }, []);

  const focusAlert = useCallback((alert: Alert) => {
    setSelectedSensorId(alert.sensorId);
    setSelectedNode(null);
    setFocus((prev) => ({ sensorId: alert.sensorId, nonce: (prev?.nonce ?? 0) + 1 }));
    setSensorParam(alert.sensorId);
  }, []);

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

  const handleNodeSelect = useCallback((node: SystemNode) => {
    setSelectedNode(node);
    setSelectedSensorId(null);
    setSensorParam(null);
  }, []);

  return (
    <div
      data-testid="scene-root"
      data-alert-sensor-count={alertSensorCount}
      data-selected-sensor={selectedSensor?.id ?? ''}
      data-monitoring={alerts.data ? 'ok' : alerts.error ? 'unavailable' : 'loading'}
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
        panel={selectedSensor ? (isPhone ? 'bottom' : 'right') : null}
        onSensorSelect={selectSensor}
        wireframeMode={wireframeMode}
        visibleSystems={visibleSystems}
        onNodeSelect={handleNodeSelect}
        buildingConfig={buildingConfig}
        sensorStatus={sensorStatus}
        selectedSensorId={selectedSensor?.id ?? null}
        focus={focus}
      />
      )}

      <SceneAlertsOverlay alerts={alerts} selectedSensorId={selectedSensor?.id ?? null} onSelect={focusAlert} />

      <Legend
        wireframeMode={wireframeMode}
        visibleSystems={visibleSystems}
        onToggleSystem={toggleSystem}
      />

      {selectedSensor && (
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
        />
      )}

      {selectedNode && wireframeMode && !selectedSensor && (
        <SystemNodePanel node={selectedNode} onClose={() => setSelectedNode(null)} />
      )}

      <button
        onClick={toggleWireframe}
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
      </button>

      <button
        onClick={() => setShowConfig(!showConfig)}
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
