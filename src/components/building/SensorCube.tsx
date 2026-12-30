'use client';

import { useState, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { Sensor, SENSOR_COLORS, SENSOR_LABELS } from '@/types';
import type { SensorLiveStatus } from './sceneData';

interface Props {
  sensor: Sensor;
  onClick: (sensor: Sensor) => void;
  /** Computed live status (from /api/alerts). Normal sensors keep their system colour. */
  status?: SensorLiveStatus;
  selected?: boolean;
}

const ALARM_COLOR: Record<Exclude<SensorLiveStatus, 'normal'>, string> = {
  warning: '#f59e0b',
  alert: '#ef4444',
};
const BASE_SCALE: Record<SensorLiveStatus, number> = { normal: 1, warning: 1.7, alert: 2.1 };

const SELECTION_EDGES = new THREE.EdgesGeometry(new THREE.BoxGeometry(5, 5, 5));

// Never intercept pointer events on decorative meshes.
const noRaycast = () => null;

export default function SensorCube({ sensor, onClick, status = 'normal', selected = false }: Props) {
  const [hovered, setHovered] = useState(false);
  const meshRef = useRef<THREE.Mesh>(null);
  const materialRef = useRef<THREE.MeshStandardMaterial>(null);
  const haloRef = useRef<THREE.Mesh>(null);
  const haloMaterialRef = useRef<THREE.MeshBasicMaterial>(null);

  const inAlarm = status !== 'normal';
  const color = inAlarm ? ALARM_COLOR[status] : SENSOR_COLORS[sensor.type];
  const base = BASE_SCALE[status] * (selected ? 1.25 : 1);

  useFrame(({ clock }) => {
    const mesh = meshRef.current;
    if (mesh) {
      const target = base * (hovered ? 1.5 : 1);
      const s = mesh.scale.x;
      mesh.scale.setScalar(s + (target - s) * 0.15);
    }
    if (!inAlarm) return;
    // Alert pulses faster than warning; both are unmistakable against steady cubes.
    const speed = status === 'alert' ? 5 : 3;
    const t = clock.elapsedTime;
    if (materialRef.current) materialRef.current.emissiveIntensity = 1.1 + 0.9 * Math.sin(t * speed);
    const phase = (t * (speed / 5)) % 1;
    if (haloRef.current) haloRef.current.scale.setScalar(1 + phase * 3.2);
    if (haloMaterialRef.current) haloMaterialRef.current.opacity = 0.5 * (1 - phase);
  });

  return (
    <group position={[sensor.position.x, sensor.position.y, sensor.position.z]}>
      <mesh
        ref={meshRef}
        renderOrder={inAlarm ? 20 : 0}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
          document.body.style.cursor = 'pointer';
        }}
        onPointerOut={() => {
          setHovered(false);
          document.body.style.cursor = 'auto';
        }}
        onClick={(e) => {
          e.stopPropagation();
          onClick(sensor);
        }}
      >
        <boxGeometry args={[5, 5, 5]} />
        <meshStandardMaterial
          ref={materialRef}
          color={color}
          emissive={color}
          emissiveIntensity={inAlarm ? 1.1 : hovered || selected ? 0.8 : 0.3}
          metalness={0.5}
          roughness={0.3}
          // A point in alarm is drawn through floors and ground so it can always be found.
          depthTest={!inAlarm}
          transparent={inAlarm}
        />
        {hovered && !inAlarm && (
          <Html distanceFactor={150} zIndexRange={[15, 0]} style={{ pointerEvents: 'none' }}>
            <div className="bg-[#111118]/95 border border-gray-700 rounded px-2.5 py-1.5 text-xs whitespace-nowrap backdrop-blur-sm">
              <div className="font-medium text-white">{sensor.name}</div>
              <div className="text-gray-400 text-[10px]">{SENSOR_LABELS[sensor.type]}</div>
            </div>
          </Html>
        )}
      </mesh>

      {inAlarm && (
        <>
          <mesh ref={haloRef} raycast={noRaycast} renderOrder={19}>
            <sphereGeometry args={[7, 20, 20]} />
            <meshBasicMaterial ref={haloMaterialRef} color={color} transparent opacity={0.4} depthTest={false} depthWrite={false} />
          </mesh>
          <Html position={[0, 14, 0]} center zIndexRange={[15, 0]} style={{ pointerEvents: 'none' }}>
            <div
              className={`flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-semibold shadow-lg ${
                status === 'alert'
                  ? 'border-red-400 bg-red-950/95 text-red-100'
                  : 'border-amber-400 bg-amber-950/95 text-amber-100'
              }`}
            >
              <span aria-hidden="true">{status === 'alert' ? '⬣' : '▲'}</span>
              {sensor.name}
            </div>
          </Html>
        </>
      )}

      {selected && (
        <lineSegments geometry={SELECTION_EDGES} raycast={noRaycast} renderOrder={21} scale={base * 1.4}>
          <lineBasicMaterial color="#ffffff" transparent opacity={0.95} depthTest={false} />
        </lineSegments>
      )}
    </group>
  );
}
