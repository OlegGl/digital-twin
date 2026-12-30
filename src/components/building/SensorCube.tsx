'use client';

import { useState, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import * as THREE from 'three';
import { Sensor, SENSOR_COLORS, SENSOR_LABELS } from '@/types';
import type { SensorLiveStatus } from './sceneData';
import { formatValue, statusLabel } from '@/components/monitoring/format';

interface Props {
  sensor: Sensor;
  onClick: (sensor: Sensor) => void;
  /** Computed live status (from /api/alerts). Normal sensors keep their system colour. */
  status?: SensorLiveStatus;
  selected?: boolean;
  /** "Structure › Level › Point", shown on the label of the selected sensor. */
  breadcrumb?: string[];
  /**
   * World height of a marker above the roof / grade. Given for sensors that are
   * below grade or deep inside a structure, so their position can be read from outside.
   */
  leaderTop?: number;
  /** Why the point cannot be seen directly, e.g. "Below grade". Shown on the label. */
  hiddenNote?: string;
  /** Latest reading (null = offline, undefined = not known yet), shown on hover. */
  liveValue?: number | null;
}

const ALARM_COLOR: Record<Exclude<SensorLiveStatus, 'normal'>, string> = {
  warning: '#f59e0b',
  alert: '#ef4444',
};
const BASE_SCALE: Record<SensorLiveStatus, number> = { normal: 1, warning: 1.7, alert: 2.1 };
const SELECTION_EDGES = new THREE.EdgesGeometry(new THREE.BoxGeometry(5, 5, 5));

// Never intercept pointer events on decorative meshes.
const noRaycast = () => null;

/** Lets a structure volume tell that a click is aimed at a point, not at the building. */
const SENSOR_POINT = { sensorPoint: true };

export default function SensorCube({ sensor, onClick, status = 'normal', selected = false, breadcrumb, leaderTop, hiddenNote, liveValue }: Props) {
  const [hovered, setHovered] = useState(false);
  const meshRef = useRef<THREE.Mesh>(null);
  const materialRef = useRef<THREE.MeshStandardMaterial>(null);
  const haloRef = useRef<THREE.Mesh>(null);
  const haloMaterialRef = useRef<THREE.MeshBasicMaterial>(null);

  const inAlarm = status !== 'normal';
  const color = inAlarm ? ALARM_COLOR[status] : SENSOR_COLORS[sensor.type];
  const base = BASE_SCALE[status] * (selected ? 1.25 : 1);
  const leader = leaderTop !== undefined && leaderTop - sensor.position.y > 12 ? leaderTop - sensor.position.y : null;
  const prominent = inAlarm || selected;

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

  const labelTone = status === 'alert'
    ? 'border-red-400 bg-red-950/95 text-red-50'
    : status === 'warning'
      ? 'border-amber-400 bg-amber-950/95 text-amber-50'
      : 'border-white/70 bg-[#111118]/95 text-white';
  const crumbs = selected && breadcrumb && breadcrumb.length > 0 ? breadcrumb : null;

  return (
    <group position={[sensor.position.x, sensor.position.y, sensor.position.z]}>
      <mesh
        ref={meshRef}
        userData={SENSOR_POINT}
        renderOrder={prominent ? 20 : 0}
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
          // A point in alarm (or the selected one) is drawn through floors and ground so it can always be found.
          depthTest={!prominent}
          transparent={prominent}
        />
        {hovered && (
          // Fixed screen size (no distanceFactor): readable at any zoom.
          <Html zIndexRange={[16, 0]} style={{ pointerEvents: 'none', transform: 'translate(14px, -50%)' }}>
            <div
              data-testid="sensor-tooltip"
              className="rounded border border-gray-700 bg-[#111118]/95 px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg backdrop-blur-sm"
            >
              <div className="font-medium text-white">{sensor.name}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px]">
                {liveValue !== undefined && (
                  <span className={`font-semibold tabular-nums ${status === 'alert' ? 'text-red-300' : status === 'warning' ? 'text-amber-300' : 'text-gray-100'}`}>
                    {liveValue === null ? 'Offline' : formatValue(liveValue, sensor.unit)}
                  </span>
                )}
                <span className={status === 'alert' ? 'text-red-300' : status === 'warning' ? 'text-amber-300' : 'text-green-400'}>
                  {statusLabel(status)}
                </span>
                <span className="text-gray-500">· {SENSOR_LABELS[sensor.type]}</span>
              </div>
            </div>
          </Html>
        )}
      </mesh>

      {inAlarm && (
        <mesh ref={haloRef} raycast={noRaycast} renderOrder={19}>
          <sphereGeometry args={[7, 20, 20]} />
          <meshBasicMaterial ref={haloMaterialRef} color={color} transparent opacity={0.4} depthTest={false} depthWrite={false} />
        </mesh>
      )}

      {/* Leader: from a point that is below grade or deep inside, up to a marker that is visible from outside. */}
      {prominent && leader !== null && (
        <>
          <Line
            points={[[0, 0, 0], [0, leader, 0]]}
            color={inAlarm ? color : '#ffffff'}
            lineWidth={1.5}
            dashed
            dashSize={4}
            gapSize={3}
            transparent
            opacity={0.9}
            depthTest={false}
            renderOrder={18}
          />
          <mesh position={[0, leader, 0]} raycast={noRaycast} renderOrder={20}>
            <octahedronGeometry args={[4.5, 0]} />
            <meshBasicMaterial color={inAlarm ? color : '#ffffff'} depthTest={false} transparent opacity={0.95} />
          </mesh>
        </>
      )}

      {prominent && (
        <Html position={[0, leader !== null ? leader + 9 : 14, 0]} center zIndexRange={[15, 0]}>
          <button
            type="button"
            data-testid="scene-sensor-label"
            data-sensor-id={sensor.id}
            onClick={() => onClick(sensor)}
            title="Show this point"
            className={`block max-w-[min(64vw,22rem)] rounded border px-1.5 py-0.5 text-left text-[10px] font-semibold shadow-lg ${labelTone}`}
          >
            {crumbs && crumbs.length > 1 && (
              <span className="block truncate text-[9px] font-normal opacity-80">
                {crumbs.slice(0, -1).join(' › ')}
              </span>
            )}
            {hiddenNote && (
              <span className="block text-[9px] font-bold uppercase tracking-wide opacity-90">▼ {hiddenNote}</span>
            )}
            <span className="flex items-center gap-1 whitespace-nowrap">
              {inAlarm && <span aria-hidden="true">{status === 'alert' ? '⬣' : '▲'}</span>}
              <span className="truncate">
                {crumbs && crumbs.length > 1 && <span aria-hidden="true" className="mr-1 opacity-60">›</span>}
                {sensor.name}
              </span>
            </span>
          </button>
        </Html>
      )}

      {selected && (
        <lineSegments geometry={SELECTION_EDGES} raycast={noRaycast} renderOrder={21} scale={base * 1.4}>
          <lineBasicMaterial color="#ffffff" transparent opacity={0.95} depthTest={false} />
        </lineSegments>
      )}
    </group>
  );
}
