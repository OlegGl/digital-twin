'use client';

import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { OrbitControls } from '@react-three/drei';
import { Sensor, SensorType, SystemNode, MEPSystem } from '@/types';
import { sensorsFromConfig } from './sceneData';
import { getMEPSystems } from '@/data/mepSystems';
import type { BuildingConfig } from '@/lib/buildingSchema';
import BuildingModel from './BuildingModel';
import SensorCube from './SensorCube';
import WireframeBuilding from './WireframeBuilding';
import MEPSystemsLayer from './MEPSystemsLayer';
import ConfigBuildingModel from './ConfigBuildingModel';

// Cascade Commons keeps its hand-built model; every other building is extruded from its config.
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
  /** Move the camera to this sensor; change `nonce` to repeat the move. */
  focus?: { sensorId: string; nonce: number } | null;
}

const NO_STATUS: Record<string, 'warning' | 'alert'> = {};

/** Glides the orbit target to a point and the camera to a close three-quarter view of it. */
function CameraFocus({ x, y, z, nonce }: { x: number; y: number; z: number; nonce: number }) {
  const controls = useThree((s) => s.controls);
  const get = useThree((s) => s.get);
  const anim = useRef<{ target: THREE.Vector3; position: THREE.Vector3 } | null>(null);

  useEffect(() => {
    if (!controls) return;
    const { camera } = get();
    const orbit = controls as unknown as { target: THREE.Vector3 };
    const target = new THREE.Vector3(x, y, z);
    const offset = camera.position.clone().sub(orbit.target);
    const distance = THREE.MathUtils.clamp(offset.length() * 0.5, 190, 320);
    offset.normalize();
    if (offset.y < 0.4) {
      offset.y = 0.4;
      offset.normalize();
    }
    anim.current = { target, position: target.clone().add(offset.multiplyScalar(distance)) };
    // The operator takes over as soon as they touch the view.
    const cancel = () => {
      anim.current = null;
    };
    const events = controls as unknown as THREE.EventDispatcher<{ start: object }>;
    events.addEventListener('start', cancel);
    return () => events.removeEventListener('start', cancel);
  }, [controls, get, x, y, z, nonce]);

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
}: Props) {
  // Convert BuildingConfig sensors to the Sensor[] format expected by existing components
  const allSensors: Sensor[] = useMemo(() => sensorsFromConfig(buildingConfig), [buildingConfig]);
  const focusSensor = focus ? allSensors.find((s) => s.id === focus.sensorId) : undefined;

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

  return (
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
      {!(wireframeMode && dataDriven) && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.5, 0]} receiveShadow>
          <planeGeometry args={[2400, 2400]} />
          <meshStandardMaterial color="#0d0d1a" />
        </mesh>
      )}

      <gridHelper args={[1600, 80, '#1a1a2e', '#111122']} position={[0, -0.45, 0]} />

      {wireframeMode ? (
        <>
          {dataDriven ? <ConfigBuildingModel config={buildingConfig} wireframe /> : <WireframeBuilding />}
          <MEPSystemsLayer
            visibleSystems={visibleSystems}
            onNodeSelect={onNodeSelect}
            mepSystems={mepSystems}
          />
          {/* X-ray hides ordinary sensors, but a point in alarm (or the selected one) stays visible. */}
          {allSensors
            .filter((sensor) => sensorStatus[sensor.id] || sensor.id === selectedSensorId)
            .map((sensor) => (
              <SensorCube
                key={sensor.id}
                sensor={sensor}
                onClick={onSensorSelect}
                status={sensorStatus[sensor.id] ?? 'normal'}
                selected={sensor.id === selectedSensorId}
              />
            ))}
        </>
      ) : (
        <>
          {dataDriven ? <ConfigBuildingModel config={buildingConfig} /> : <BuildingModel />}
          {allSensors.map((sensor) => (
            <SensorCube
              key={sensor.id}
              sensor={sensor}
              onClick={onSensorSelect}
              status={sensorStatus[sensor.id] ?? 'normal'}
              selected={sensor.id === selectedSensorId}
            />
          ))}
        </>
      )}

      {focusSensor && focus && (
        <CameraFocus
          x={focusSensor.position.x}
          y={focusSensor.position.y}
          z={focusSensor.position.z}
          nonce={focus.nonce}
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
  );
}
