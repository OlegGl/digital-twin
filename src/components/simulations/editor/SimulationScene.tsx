'use client';

/**
 * The building beside the simulation being set up: the X-ray systems view
 * (structure outlines, pipes, equipment, sensors) built from the same pieces
 * as the main 3D view. Everything the simulation includes carries a ring and
 * a label; a click on a piece of equipment or a sensor is handed to the
 * editor, which selects its item or offers to add it.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Billboard, Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { SENSOR_COLORS, SensorType, type MEPSystem, type Sensor, type SystemNode } from '@/types';
import type { BuildingConfig } from '@/lib/buildingSchema';
import ConfigBuildingModel from '@/components/building/ConfigBuildingModel';
import MEPSystemsLayer from '@/components/building/MEPSystemsLayer';
import { sensorsFromConfig } from '@/components/building/sceneData';
import { MODEL_EXTENT, markerMaterials, sensorGeometry } from '@/components/building/sensorModels';
import { FocusLabelTracker, type FocusLabel } from '@/components/scene/fault/FocusLabels';
import type { FocusBounds } from '@/components/scene/fault/focusStyle';
import { HUD_ATTR } from '@/components/scene/OffscreenFaults';
import { systemLabel } from './search';
import type { SceneMark } from './sceneMarks';

/** Where the camera should go; a new `nonce` repeats a move. */
export type SceneGoal =
  | { kind: 'frame'; bounds: FocusBounds; nonce: number }
  | { kind: 'point'; x: number; y: number; z: number; nonce: number }
  | { kind: 'home'; nonce: number };

export interface ScenePick {
  kind: 'node' | 'sensor';
  id: string;
}

interface Props {
  building: BuildingConfig;
  /** What the simulation includes. */
  marks: SceneMark[];
  /** Keys of the marks of the item selected in the list. */
  selectedKeys: ReadonlySet<string>;
  /** Something clicked or found that is not in the simulation yet. */
  candidate: (ScenePick & { name: string; x: number; y: number; z: number }) | null;
  /** Draw every sensor of the building; otherwise only the ones the simulation includes. */
  showSensors: boolean;
  goal: SceneGoal | null;
  maxLabels: number;
  /** A piece of equipment or a sensor was clicked. */
  onPick: (pick: ScenePick) => void;
  /** Toolbar and cards laid over the view. */
  children?: ReactNode;
}

const ALL_SYSTEMS = new Set(Object.values(SensorType));
const INCLUDED = '#38bdf8';
const SELECTED = '#ffffff';
const HIT_BOX = new THREE.BoxGeometry(MODEL_EXTENT, MODEL_EXTENT, MODEL_EXTENT);
const HIT_MATERIAL = new THREE.MeshBasicMaterial({ visible: false });
const noRaycast = () => null;

type Orbit = { target: THREE.Vector3; update: () => void };

/** One camera for the three moves: frame a set, go to a point, back to the site view. The operator takes over on touch. */
function SceneCamera({ goal, home, onMoving }: { goal: SceneGoal | null; home: { position: [number, number, number]; target: [number, number, number] }; onMoving: (moving: boolean) => void }) {
  const controls = useThree((s) => s.controls);
  const get = useThree((s) => s.get);
  const anim = useRef<{ target: THREE.Vector3; position: THREE.Vector3 } | null>(null);
  const handled = useRef(-1);
  const framed = useRef(420);

  useEffect(() => {
    if (!controls) return;
    const cancel = () => {
      if (anim.current) onMoving(false);
      anim.current = null;
    };
    const events = controls as unknown as THREE.EventDispatcher<{ start: object }>;
    events.addEventListener('start', cancel);
    return () => events.removeEventListener('start', cancel);
  }, [controls, onMoving]);

  useEffect(() => {
    if (!controls || !goal || handled.current === goal.nonce) return;
    handled.current = goal.nonce;
    const { camera, size } = get();
    const orbit = controls as unknown as Orbit;
    const cam = camera as THREE.PerspectiveCamera;
    if (goal.kind === 'home') {
      anim.current = { target: new THREE.Vector3(...home.target), position: new THREE.Vector3(...home.position) };
    } else if (goal.kind === 'frame') {
      const { bounds } = goal;
      const half = THREE.MathUtils.degToRad(cam.fov / 2);
      const vertical = Math.atan(Math.tan(half) * 0.74);
      const horizontal = Math.atan(Math.tan(half) * (size.width / size.height) * 0.74);
      const distance = THREE.MathUtils.clamp(bounds.radius / Math.sin(Math.min(vertical, horizontal)), 130, 1600);
      framed.current = distance;
      const target = new THREE.Vector3(...bounds.centre);
      // Look across the direction the set is spread in, from the side the camera is already on.
      const offset = cam.position.clone().sub(orbit.target);
      if (bounds.axis) {
        const [ax, az] = bounds.axis;
        const side = offset.x * -az + offset.z * ax >= 0 ? 1 : -1;
        offset.set(-az * side, 0, ax * side);
      } else {
        offset.y = 0;
        if (offset.lengthSq() < 1e-6) offset.set(1, 0, 1);
      }
      offset.normalize();
      offset.y = bounds.tall ? 0.34 : 0.62;
      offset.normalize();
      anim.current = { target, position: target.clone().add(offset.multiplyScalar(distance)) };
    } else {
      const target = new THREE.Vector3(goal.x, goal.y, goal.z);
      const offset = cam.position.clone().sub(orbit.target).normalize();
      offset.y = THREE.MathUtils.clamp(offset.y, 0.3, 0.7);
      offset.normalize();
      const distance = THREE.MathUtils.clamp(framed.current * 0.6, 150, 380);
      anim.current = { target, position: target.clone().add(offset.multiplyScalar(distance)) };
    }
    onMoving(true);
  }, [controls, get, goal, home, onMoving]);

  useFrame((state, dt) => {
    const a = anim.current;
    const orbit = state.controls as unknown as Orbit | null;
    if (!a || !orbit) return;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 4.5);
    orbit.target.lerp(a.target, k);
    state.camera.position.lerp(a.position, k);
    if (state.camera.position.distanceTo(a.position) < 0.4 && orbit.target.distanceTo(a.target) < 0.4) {
      orbit.target.copy(a.target);
      state.camera.position.copy(a.position);
      anim.current = null;
      onMoving(false);
    }
    orbit.update();
  });
  return null;
}

/** A ring that always faces the viewer and keeps a readable size: what the simulation includes. */
function Ring({ x, y, z, tone }: { x: number; y: number; z: number; tone: 'included' | 'selected' | 'candidate' }) {
  const ref = useRef<THREE.Group>(null);
  const world = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, clock }) => {
    const g = ref.current;
    if (!g) return;
    g.getWorldPosition(world);
    const pulse = tone === 'candidate' ? 1 + 0.12 * Math.sin(clock.elapsedTime * 5) : 1;
    g.scale.setScalar(pulse * THREE.MathUtils.clamp(camera.position.distanceTo(world) / 300, 0.75, 3.2));
  });
  const colour = tone === 'included' ? INCLUDED : SELECTED;
  return (
    <group ref={ref} position={[x, y, z]}>
      <Billboard>
        <mesh raycast={noRaycast} renderOrder={32}>
          <ringGeometry args={tone === 'candidate' ? [7, 7.6, 40] : [6.4, 7.8, 40]} />
          <meshBasicMaterial color={colour} depthTest={false} transparent opacity={0.95} side={THREE.DoubleSide} />
        </mesh>
        {/* The selected item has a second ring; something offered is a thin ring that pulses. Shape, not colour alone. */}
        {tone === 'selected' && (
          <mesh raycast={noRaycast} renderOrder={32}>
            <ringGeometry args={[9.6, 10.6, 40]} />
            <meshBasicMaterial color={colour} depthTest={false} transparent opacity={0.9} side={THREE.DoubleSide} />
          </mesh>
        )}
      </Billboard>
    </group>
  );
}

const SensorPoint = memo(function SensorPoint({ sensor, bright, scale }: { sensor: Sensor; bright: boolean; scale: number }) {
  const materials = markerMaterials(SENSOR_COLORS[sensor.type], bright ? 'hover' : 'normal');
  return (
    <group position={[sensor.position.x, sensor.position.y, sensor.position.z]} scale={scale}>
      <mesh geometry={HIT_BOX} material={HIT_MATERIAL} userData={{ sensorId: sensor.id }} />
      <mesh geometry={sensorGeometry(sensor.type)} material={materials} raycast={noRaycast} />
    </group>
  );
});

/** The sensors as the models of their type. One set of handlers on the group serves every point. */
function SensorPoints({ sensors, includedIds, candidateId, onPick }: { sensors: Sensor[]; includedIds: ReadonlySet<string>; candidateId: string | null; onPick: (id: string) => void }) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hovered = hoveredId ? sensors.find((s) => s.id === hoveredId) ?? null : null;
  useEffect(() => () => { document.body.style.cursor = 'auto'; }, []);
  const idOf = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.object.userData as { sensorId?: string }).sensorId ?? null;
  return (
    <group
      onPointerOver={(e) => {
        const id = idOf(e);
        if (!id) return;
        e.stopPropagation();
        setHoveredId(id);
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={(e) => {
        const id = idOf(e);
        setHoveredId((current) => (current === id ? null : current));
        document.body.style.cursor = 'auto';
      }}
      onClick={(e) => {
        const id = idOf(e);
        if (!id) return;
        e.stopPropagation();
        onPick(id);
      }}
    >
      {sensors.map((sensor) => {
        const marked = includedIds.has(sensor.id) || sensor.id === candidateId;
        return <SensorPoint key={sensor.id} sensor={sensor} bright={marked || sensor.id === hoveredId} scale={sensor.id === hoveredId ? 1.5 : marked ? 1.3 : 1} />;
      })}
      {hovered && (
        <Html position={[hovered.position.x, hovered.position.y, hovered.position.z]} zIndexRange={[16, 0]} style={{ pointerEvents: 'none', transform: 'translate(14px, -50%)' }}>
          <div data-testid="sim-scene-tooltip" className="whitespace-nowrap rounded border border-gray-700 bg-[#111118]/95 px-2.5 py-1.5 text-xs shadow-lg backdrop-blur-sm">
            <div className="font-medium text-white">{hovered.name}</div>
            <div className="mt-0.5 text-[11px] text-gray-400">
              Sensor · {systemLabel(hovered.type)} · {includedIds.has(hovered.id) ? 'in the simulation' : 'click to add'}
            </div>
          </div>
        </Html>
      )}
    </group>
  );
}

function toMepSystems(building: BuildingConfig): MEPSystem[] {
  return building.systems.map((s) => ({
    type: s.type,
    nodes: s.nodes.map((n) => ({
      id: n.id, name: n.name, systemType: n.systemType, nodeType: n.nodeType as SystemNode['nodeType'], position: n.position,
      floor: n.floor, description: n.description, specs: n.specs as Record<string, string | number>, status: n.status,
    })),
    pipes: s.pipes.map((p) => ({ id: p.id, systemType: p.systemType, fromNode: p.fromNode, toNode: p.toNode, waypoints: p.waypoints, diameter: p.diameter, label: p.label })),
  })) as MEPSystem[];
}

export default function SimulationScene({ building, marks, selectedKeys, candidate, showSensors, goal, maxLabels, onPick, children }: Props) {
  const wrapper = useRef<HTMLDivElement>(null);
  const labelRefs = useRef(new Map<string, HTMLButtonElement>());
  const [ready, setReady] = useState(false);
  const mepSystems = useMemo(() => toMepSystems(building), [building]);
  const allSensors = useMemo(() => sensorsFromConfig(building), [building]);
  const includedSensorIds = useMemo(() => new Set(marks.filter((m) => m.kind === 'sensor').map((m) => m.id)), [marks]);
  const candidateSensorId = candidate?.kind === 'sensor' ? candidate.id : null;
  const sensors = useMemo(
    () => (showSensors ? allSensors : allSensors.filter((s) => includedSensorIds.has(s.id) || s.id === candidateSensorId)),
    [allSensors, showSensors, includedSensorIds, candidateSensorId],
  );
  const home = useMemo(() => {
    const position = building.defaultView?.cameraPosition ?? [250, 150, 250];
    const target = building.defaultView?.cameraTarget ?? [0, 40, 0];
    return { position: [position[0], position[1], position[2]] as [number, number, number], target: [target[0], target[1], target[2]] as [number, number, number] };
  }, [building]);
  // Read by the end-to-end tests: the camera has arrived, so what it went to is in the middle of the view.
  const onMoving = useMemo(() => (moving: boolean) => wrapper.current?.setAttribute('data-camera', moving ? 'moving' : 'idle'), []);

  const candidateKey = candidate ? `${candidate.kind}:${candidate.id}` : null;
  const labels: FocusLabel[] = [
    ...marks.map((mark, i) => ({
      key: mark.key, kind: mark.kind, id: mark.id, name: mark.name, detail: mark.detail,
      glyph: '◯', colour: selectedKeys.has(mark.key) ? SELECTED : INCLUDED, role: 'In the simulation',
      priority: selectedKeys.has(mark.key) ? 0 : 1 + i * 0.001, x: mark.x, y: mark.y, z: mark.z,
    })),
    ...(candidate && !marks.some((m) => m.key === candidateKey)
      ? [{ key: `candidate:${candidateKey}`, kind: candidate.kind, id: candidate.id, name: candidate.name, detail: 'not in the simulation', glyph: '◌', colour: SELECTED, role: 'Not in the simulation', priority: 0.5, x: candidate.x, y: candidate.y, z: candidate.z }]
      : []),
  ];

  return (
    <div
      ref={wrapper}
      data-testid="sim-scene"
      data-ready={ready}
      data-camera="idle"
      data-marks={marks.length}
      data-sensors={sensors.length}
      className="relative h-full w-full overflow-hidden bg-[#0a0a0f]"
    >
      <Canvas
        key={building.id}
        camera={{ position: home.position, fov: 50, near: 1, far: 4000 }}
        className="h-full w-full"
        style={{ background: '#0a0a0f' }}
        onCreated={() => setReady(true)}
      >
        <ambientLight intensity={0.6} />
        <directionalLight position={[240, 400, 180]} intensity={0.4} />
        <pointLight position={[-100, 200, -100]} intensity={0.3} color="#4488ff" />
        <gridHelper args={[1600, 80, '#1a1a2e', '#111122']} position={[0, -0.45, 0]} />

        <ConfigBuildingModel config={building} wireframe showLabels={false} />
        <MEPSystemsLayer visibleSystems={ALL_SYSTEMS} mepSystems={mepSystems} onNodeSelect={(node) => onPick({ kind: 'node', id: node.id })} />
        <SensorPoints sensors={sensors} includedIds={includedSensorIds} candidateId={candidateSensorId} onPick={(id) => onPick({ kind: 'sensor', id })} />

        {marks.map((mark) => (
          <Ring key={mark.key} x={mark.x} y={mark.y} z={mark.z} tone={selectedKeys.has(mark.key) ? 'selected' : 'included'} />
        ))}
        {candidate && !marks.some((m) => m.key === candidateKey) && <Ring x={candidate.x} y={candidate.y} z={candidate.z} tone="candidate" />}

        <FocusLabelTracker labels={labels} refs={labelRefs} max={maxLabels} inset={{ top: 8, right: 8, bottom: 8, left: 8 }} />
        <SceneCamera goal={goal} home={home} onMoving={onMoving} />
        <OrbitControls makeDefault enablePan enableZoom enableRotate minDistance={20} maxDistance={1700} maxPolarAngle={Math.PI / 2.1} target={home.target} />
      </Canvas>

      {/* Labels live in the DOM over the canvas; the tracker shows the ones that fit without covering each other. */}
      <div className="pointer-events-none absolute inset-0 z-[14] overflow-hidden" data-testid="sim-scene-labels">
        {labels.map((label) => {
          const isCandidate = label.key.startsWith('candidate:');
          return (
            <button
              key={label.key}
              type="button"
              ref={(el) => {
                if (el) labelRefs.current.set(label.key, el);
                else labelRefs.current.delete(label.key);
              }}
              data-testid="sim-scene-label"
              data-item-kind={label.kind}
              data-item-id={label.id}
              data-included={!isCandidate}
              data-selected={selectedKeys.has(label.key)}
              title={`${label.role}: ${label.name} — ${label.detail}`}
              onClick={() => onPick({ kind: label.kind, id: label.id })}
              style={{ display: 'none' }}
              className={`pointer-events-auto absolute left-0 top-0 max-w-[17rem] items-center gap-1.5 rounded border bg-[#0d0d14]/95 px-1.5 py-0.5 text-left text-[11px] font-medium text-white shadow-lg backdrop-blur-sm hover:bg-[#1a1a28] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                selectedKeys.has(label.key) ? 'border-white' : isCandidate ? 'border-dashed border-gray-400' : 'border-sky-500/70'
              }`}
            >
              <span aria-hidden="true" className="flex-shrink-0 text-[10px]" style={{ color: label.colour }}>{label.glyph}</span>
              <span className="truncate">{label.name}</span>
              {label.detail && <span className="flex-shrink-0 text-gray-300">· {label.detail}</span>}
            </button>
          );
        })}
      </div>

      {children}
    </div>
  );
}

/** Marks an overlay so that labels keep clear of it. */
export const SCENE_HUD = { [HUD_ATTR]: '' } as const;
