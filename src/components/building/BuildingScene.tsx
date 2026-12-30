'use client';

import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { OrbitControls } from '@react-three/drei';
import { Sensor, SensorType, SystemNode, MEPSystem } from '@/types';
import { distanceToOutline, sensorPlaceParts, sensorsFromConfig } from './sceneData';
import { getMEPSystems } from '@/data/mepSystems';
import type { BuildingConfig } from '@/lib/buildingSchema';
import BuildingModel from './BuildingModel';
import SensorCube from './SensorCube';
import WireframeBuilding from './WireframeBuilding';
import MEPSystemsLayer from './MEPSystemsLayer';
import ConfigBuildingModel, { OCCLUDE, isOpaqueFloor, placeFloors } from './ConfigBuildingModel';
import StructureMarker from '@/components/scene/StructureMarker';
import { FaultIndicators, FaultTracker, type FaultPoint } from '@/components/scene/OffscreenFaults';
import type { SceneIndex } from '@/components/scene/sceneNav';
import type { GroupState } from '@/components/monitoring/HealthOverview';

/** Where the camera should go. Change `nonce` to repeat a move. */
export type CameraGoal =
  | { kind: 'sensor'; sensorId: string; nonce: number }
  | { kind: 'structure'; structureId: string; floorId: string | null; nonce: number }
  | { kind: 'home'; nonce: number };

// The retired Cascade Commons demo had a hand-built model (kept for databases that still hold it);
// every other building is extruded from its config.
const LEGACY_MODEL_ID = 'cascade-commons';

interface Props {
  onSensorSelect: (sensor: Sensor) => void;
  wireframeMode: boolean;
  visibleSystems: Set<SensorType>;
  onNodeSelect: (node: SystemNode) => void;
  buildingConfig?: BuildingConfig | null;
  /** Computed live status per sensor id (only sensors that are not normal). */
  sensorStatus?: Record<string, 'warning' | 'alert'>;
  selectedSensorId?: string | null;
  /** Move the camera to a point, a structure / floor, or back to the site view. */
  focus?: CameraGoal | null;
  /** A panel covering part of the canvas: the view is re-centred on what stays visible. */
  panel?: 'right' | 'bottom' | null;
  /** Width of the right-hand panel(s) in px. */
  panelWidth?: number;
  /** Structures and floors of the building (see sceneNav). */
  sceneIndex?: SceneIndex;
  /** The structure — and optionally one floor of it — the view is focused on. */
  focusStructureId?: string | null;
  focusFloorId?: string | null;
  /** A structure's marker or volume was clicked. */
  onStructureSelect?: (structureId: string) => void;
  structureHealth?: Map<string, GroupState>;
  /** Latest reading per sensor (null = offline), for hover tooltips. */
  latestValues?: Record<string, number | null>;
  /** An off-screen fault indicator was clicked. */
  onFaultFocus?: (sensorId: string) => void;
}

/** Sensors further than this from the façade are "deep inside" and get a leader to the roof. */
const DEEP_INTERIOR_FT = 45;
/** Width of the desktop side panel and share of the screen taken by the phone sheet at peek height. */
const SIDE_PANEL_PX = 384;
const SHEET_PEEK = 0.42;
const NAV_PX = 56;

/** Shifts the projection so the orbit target sits in the middle of the uncovered part of the canvas. */
function ViewOffset({ panel, panelWidth }: { panel: 'right' | 'bottom' | null; panelWidth: number }) {
  const size = useThree((s) => s.size);
  const get = useThree((s) => s.get);
  useEffect(() => {
    const camera = get().camera as THREE.PerspectiveCamera;
    const dx = panel === 'right' ? Math.min(panelWidth, size.width * 0.6) / 2 : 0;
    const dy = panel === 'bottom' ? Math.min(size.height * 0.7, (size.height + NAV_PX) * SHEET_PEEK) / 2 : 0;
    if (dx || dy) camera.setViewOffset(size.width, size.height, dx, dy, size.width, size.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    get().invalidate();
    return () => {
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
    };
  }, [panel, panelWidth, size.width, size.height, get]);
  return null;
}

const NO_INDEX: SceneIndex = { structures: [], byId: new Map(), placeOf: new Map() };
const NO_HEALTH = new Map<string, GroupState>();
const MAX_INDICATORS = 6;

const NO_STATUS: Record<string, 'warning' | 'alert'> = {};

/** Glides the orbit target to a point and the camera to a close three-quarter view of it. */
function CameraFocus({
  x,
  y,
  z,
  nonce,
  distance,
  minPitch = 0.4,
  position,
}: {
  x: number;
  y: number;
  z: number;
  nonce: number;
  /** How far the camera stops from the point. */
  distance: number;
  /** Lowest allowed height of the viewing direction (0 = level, 1 = straight down). */
  minPitch?: number;
  /** An exact camera position instead of "the current direction, at `distance`". */
  position?: [number, number, number];
}) {
  const controls = useThree((s) => s.controls);
  const get = useThree((s) => s.get);
  const anim = useRef<{ target: THREE.Vector3; position: THREE.Vector3 } | null>(null);

  useEffect(() => {
    if (!controls) return;
    const { camera } = get();
    const orbit = controls as unknown as { target: THREE.Vector3 };
    const target = new THREE.Vector3(x, y, z);
    const offset = camera.position.clone().sub(orbit.target);
    offset.normalize();
    if (offset.y < minPitch) {
      offset.y = minPitch;
      offset.normalize();
    }
    anim.current = {
      target,
      position: position ? new THREE.Vector3(...position) : target.clone().add(offset.multiplyScalar(distance)),
    };
    // The operator takes over as soon as they touch the view.
    const cancel = () => {
      anim.current = null;
    };
    const events = controls as unknown as THREE.EventDispatcher<{ start: object }>;
    events.addEventListener('start', cancel);
    return () => events.removeEventListener('start', cancel);
    // `position` is read when the move starts; its identity is not a reason to restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controls, get, x, y, z, nonce, distance, minPitch]);

  useFrame((state, dt) => {
    const a = anim.current;
    const orbit = state.controls as unknown as { target: THREE.Vector3; update: () => void } | null;
    if (!a || !orbit) return;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 4.5);
    orbit.target.lerp(a.target, k);
    state.camera.position.lerp(a.position, k);
    orbit.update();
    if (state.camera.position.distanceTo(a.position) < 0.4) anim.current = null;
  });

  return null;
}

export default function BuildingScene({
  onSensorSelect,
  wireframeMode,
  visibleSystems,
  onNodeSelect,
  buildingConfig,
  sensorStatus = NO_STATUS,
  selectedSensorId = null,
  focus = null,
  panel = null,
  panelWidth = SIDE_PANEL_PX,
  sceneIndex = NO_INDEX,
  focusStructureId = null,
  focusFloorId = null,
  onStructureSelect,
  structureHealth = NO_HEALTH,
  latestValues,
  onFaultFocus,
}: Props) {
  const indicatorRefs = useRef(new Map<string, HTMLButtonElement>());
  // Convert BuildingConfig sensors to the Sensor[] format expected by existing components
  const allSensors: Sensor[] = useMemo(() => sensorsFromConfig(buildingConfig), [buildingConfig]);

  // Where each sensor sits relative to what can be seen from outside (data-driven models only).
  const sensorMeta = useMemo(() => {
    const meta = new Map<string, { hidden: boolean; leaderTop?: number; reach: number; note?: string; structureId?: string }>();
    if (!buildingConfig || buildingConfig.id === LEGACY_MODEL_ID) return meta;
    const placed = placeFloors(buildingConfig);
    const roof = new Map<string, number>();
    for (const p of placed) {
      const key = p.floor.structureId ?? '';
      roof.set(key, Math.max(roof.get(key) ?? 0, p.base + p.floor.height));
    }
    const labels = new Map((buildingConfig.structures ?? []).map((st) => [st.id, st.label]));
    for (const p of placed) {
      const key = p.floor.structureId ?? '';
      const top = Math.max(roof.get(key) ?? 0, 0) + 16;
      const label = labels.get(key);
      for (const sn of p.floor.sensors) {
        const hidden = isOpaqueFloor(p.floor) || p.base < 0 || sn.position.y < 0;
        const deep = distanceToOutline(p.floor.outline, sn.position.x, sn.position.z) > DEEP_INTERIOR_FT;
        const reach = label
          ? Math.hypot(label.x - sn.position.x, label.y - sn.position.y, label.z - sn.position.z)
          : top - sn.position.y;
        const belowGrade = p.base < 0 || sn.position.y < 0;
        const note = belowGrade ? 'Below grade' : isOpaqueFloor(p.floor) ? `Inside ${p.floor.type} level` : undefined;
        meta.set(sn.id, { hidden, leaderTop: hidden || deep ? top : undefined, reach, note, structureId: p.floor.structureId });
      }
    }
    return meta;
  }, [buildingConfig]);

  // The breadcrumb chip already names the selected point's structure: its floating label would only overlap.
  const selectedStructureId = selectedSensorId ? sensorMeta.get(selectedSensorId)?.structureId : undefined;

  const cube = (sensor: Sensor) => (
    <SensorCube
      key={sensor.id}
      sensor={sensor}
      onClick={onSensorSelect}
      status={sensorStatus[sensor.id] ?? 'normal'}
      selected={sensor.id === selectedSensorId}
      liveValue={latestValues ? latestValues[sensor.id] : undefined}
      leaderTop={sensorMeta.get(sensor.id)?.leaderTop}
      hiddenNote={sensorStatus[sensor.id] || sensor.id === selectedSensorId ? sensorMeta.get(sensor.id)?.note : undefined}
      breadcrumb={
        sensor.id === selectedSensorId ? [...sensorPlaceParts(buildingConfig, sensor.floorId), sensor.name] : undefined
      }
    />
  );

  // Convert BuildingConfig systems to MEPSystem[] format
  const mepSystems: MEPSystem[] = useMemo(() => {
    if (buildingConfig && buildingConfig.systems.length > 0) {
      return buildingConfig.systems.map((s) => ({
        type: s.type,
        nodes: s.nodes.map((n) => ({
          id: n.id,
          name: n.name,
          systemType: n.systemType,
          nodeType: n.nodeType as SystemNode['nodeType'],
          position: n.position,
          floor: n.floor,
          description: n.description,
          specs: n.specs as Record<string, string | number>,
          status: n.status,
        })),
        pipes: s.pipes.map((p) => ({
          id: p.id,
          systemType: p.systemType,
          fromNode: p.fromNode,
          toNode: p.toNode,
          waypoints: p.waypoints,
          diameter: p.diameter,
          label: p.label,
        })),
      })) as MEPSystem[];
    }
    return getMEPSystems();
  }, [buildingConfig]);

  const dataDriven = !!buildingConfig && buildingConfig.id !== LEGACY_MODEL_ID;
  const camPos = buildingConfig?.defaultView?.cameraPosition || [250, 150, 250];
  const camTarget = buildingConfig?.defaultView?.cameraTarget || [0, 40, 0];

  // ── Focus and level of detail ──────────────────────────────────────────────
  // Site overview: structures, their markers and only the points that need attention.
  // A focused structure (or floor) shows its ordinary points; everything else is ghosted.
  const focused = dataDriven ? sceneIndex.byId.get(focusStructureId ?? '') ?? null : null;
  const focusedFloor = focused && focusFloorId ? focused.floors.find((f) => f.floor.id === focusFloorId) ?? null : null;
  const layered = dataDriven && sceneIndex.structures.length > 0;
  const groundHidden = dataDriven && (wireframeMode || !!focused?.belowGrade);
  const isProminent = (sensor: Sensor) => !!sensorStatus[sensor.id] || sensor.id === selectedSensorId;
  const inFocus = (sensor: Sensor) => {
    if (!focused) return false;
    const place = sceneIndex.placeOf.get(sensor.id);
    if (!place || place.structureId !== focused.structure.id) return false;
    return !focusedFloor || place.floorId === focusedFloor.floor.id;
  };
  const shownSensors = allSensors.filter((sensor) => {
    if (isProminent(sensor)) return true;
    if (wireframeMode) {
      // X-ray adds the points the normal view cannot show (below grade, inside parking / plant levels).
      return !!sensorMeta.get(sensor.id)?.hidden && (!focused || inFocus(sensor));
    }
    if (!visibleSystems.has(sensor.type)) return false;
    return layered ? inFocus(sensor) : true;
  });

  const faultPoints: FaultPoint[] = allSensors
    .filter((sensor) => sensorStatus[sensor.id])
    .slice(0, MAX_INDICATORS)
    .map((sensor) => ({
      id: sensor.id,
      name: sensor.name,
      status: sensorStatus[sensor.id],
      x: sensor.position.x,
      y: sensor.position.y,
      z: sensor.position.z,
    }));

  // Resolve the camera goal to a point in the world.
  let goal: { x: number; y: number; z: number; distance: number; minPitch?: number; position?: [number, number, number] } | null = null;
  if (focus?.kind === 'sensor') {
    const target = allSensors.find((sn) => sn.id === focus.sensorId);
    if (target) {
      // Far enough that the structure's marker stays on screen: context before closeness.
      const reach = sensorMeta.get(target.id)?.reach ?? 120;
      goal = { ...target.position, distance: THREE.MathUtils.clamp(Math.max(300, reach * 2.7), 300, 760) };
    }
  } else if (focus?.kind === 'structure') {
    const entry = sceneIndex.byId.get(focus.structureId);
    const floor = entry && focus.floorId ? entry.floors.find((f) => f.floor.id === focus.floorId) : undefined;
    if (entry && floor) {
      const span = floor.floor.outline.reduce((m, [fx, fz]) => Math.max(m, Math.hypot(fx - entry.centre[0], fz - entry.centre[2])), 40);
      goal = {
        x: entry.centre[0],
        y: floor.base + floor.floor.height / 2,
        z: entry.centre[2],
        distance: THREE.MathUtils.clamp(span * 3, 190, 620),
        minPitch: 0.62,
      };
    } else if (entry) {
      goal = {
        x: entry.centre[0],
        y: entry.centre[1],
        z: entry.centre[2],
        distance: THREE.MathUtils.clamp(entry.radius * 2.9, 280, 950),
        minPitch: entry.belowGrade ? 0.6 : 0.4,
      };
    }
  } else if (focus?.kind === 'home') {
    goal = {
      x: camTarget[0],
      y: camTarget[1],
      z: camTarget[2],
      distance: 0,
      position: [camPos[0], camPos[1], camPos[2]],
    };
  }

  const model = (wireframe: boolean) =>
    dataDriven ? (
      <ConfigBuildingModel
        config={buildingConfig}
        wireframe={wireframe}
        hideLabelFor={selectedStructureId}
        focusStructureId={focused?.structure.id ?? null}
        focusFloorId={focusedFloor?.floor.id ?? null}
        ghostSite={!wireframe && groundHidden}
        onStructurePick={onStructureSelect}
        renderStructureLabel={(st) => {
          const entry = sceneIndex.byId.get(st.id);
          const health = structureHealth.get(st.id);
          if (!entry || !health || !onStructureSelect) return null;
          return (
            <StructureMarker
              entry={entry}
              health={health}
              focused={focused?.structure.id === st.id}
              dimmed={!!focused && focused.structure.id !== st.id}
              shortcut={sceneIndex.structures.indexOf(entry) + 1}
              onSelect={onStructureSelect}
            />
          );
        }}
      />
    ) : wireframe ? (
      <WireframeBuilding />
    ) : (
      <BuildingModel />
    );

  return (
    <>
    <Canvas
      // Remount per building so the camera and controls pick up its default view.
      key={buildingConfig?.id ?? 'default'}
      camera={{ position: [camPos[0], camPos[1], camPos[2]], fov: 50, near: 1, far: 4000 }}
      shadows={!wireframeMode}
      className="w-full h-full"
      style={{ background: '#0a0a0f' }}
    >
      <ambientLight intensity={wireframeMode ? 0.6 : 0.35} />
      <directionalLight
        position={[240, 400, 180]}
        intensity={wireframeMode ? 0.4 : 1.2}
        castShadow={!wireframeMode}
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-far={1400}
        shadow-camera-left={-450}
        shadow-camera-right={450}
        shadow-camera-top={450}
        shadow-camera-bottom={-450}
      />
      <pointLight position={[-100, 200, -100]} intensity={0.3} color="#4488ff" />

      {/* In X-ray mode the ground is hidden so below-grade levels stay visible. */}
      {!groundHidden && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.5, 0]} receiveShadow {...OCCLUDE}>
          <planeGeometry args={[2400, 2400]} />
          <meshStandardMaterial color="#0d0d1a" />
        </mesh>
      )}

      <gridHelper args={[1600, 80, '#1a1a2e', '#111122']} position={[0, -0.45, 0]} />

      {wireframeMode ? (
        <>
          {model(true)}
          <MEPSystemsLayer
            visibleSystems={visibleSystems}
            onNodeSelect={onNodeSelect}
            mepSystems={mepSystems}
          />
        </>
      ) : (
        model(false)
      )}
      {shownSensors.map(cube)}

      {goal && focus && (
        <CameraFocus
          key={focus.kind}
          x={goal.x}
          y={goal.y}
          z={goal.z}
          nonce={focus.nonce}
          distance={goal.distance}
          minPitch={goal.minPitch}
          position={goal.position}
        />
      )}
      <ViewOffset panel={panel} panelWidth={panelWidth} />
      {onFaultFocus && (
        <FaultTracker
          points={faultPoints}
          refs={indicatorRefs}
          inset={{
            top: 64,
            left: 12,
            right: (panel === 'right' ? panelWidth : 0) + 12,
            bottom: 12,
          }}
        />
      )}

      <OrbitControls
        makeDefault
        enablePan
        enableZoom
        enableRotate
        minDistance={20}
        maxDistance={1100}
        maxPolarAngle={Math.PI / 2.1}
        target={[camTarget[0], camTarget[1], camTarget[2]]}
      />
    </Canvas>
    {onFaultFocus && <FaultIndicators points={faultPoints} refs={indicatorRefs} onSelect={onFaultFocus} />}
    </>
  );
}
