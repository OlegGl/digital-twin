'use client';

/**
 * The relevant set of one problem, drawn inside the x-ray shell — and nothing
 * else. Every role has its own silhouette and line style (see focusStyle.ts);
 * only the cause pulses; links carry arrows in the direction of flow, so the
 * path cause → affected reads in a still picture.
 */
import { useMemo, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { Billboard, Html, Line } from '@react-three/drei';
import * as THREE from 'three';
import type { FaultFocus, FocusLink } from '@/lib/faultFocus';
import { BASIS_LABEL, ROLE_LABEL } from '@/lib/faultFocus';
import type { Severity } from '@/lib/monitoring/types';
import { alignWaypoints } from '@/components/building/MEPSystemsLayer';
import { LINK_STYLE, ROLE_STYLE, focusItems, itemColour, itemName, itemPosition, itemRole, type FocusItem, type ItemRef } from './focusStyle';

const noRaycast = () => null;
/** Lets a structure volume tell that a click is aimed at a mark, not at the building. */
const MARK = { sensorPoint: true };
const UP = new THREE.Vector3(0, 1, 0);
const FRAME_EDGES = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
const LONG_PRESS_MS = 550;

/** Marks keep a readable size on screen: they grow with distance, within limits. */
function useDistanceScale(ref: React.RefObject<THREE.Group | null>, base = 1) {
  const world = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    const g = ref.current;
    if (!g) return;
    g.getWorldPosition(world);
    g.scale.setScalar(base * THREE.MathUtils.clamp(camera.position.distanceTo(world) / 360, 0.7, 2.8));
  });
}

function Shape({ shape, size, colour, opacity = 1 }: { shape: (typeof ROLE_STYLE)[keyof typeof ROLE_STYLE]['shape']; size: number; colour: string; opacity?: number }) {
  const material = <meshBasicMaterial color={colour} depthTest={false} transparent opacity={opacity} />;
  if (shape === 'frame') {
    return (
      <lineSegments geometry={FRAME_EDGES} scale={size * 1.5} raycast={noRaycast} renderOrder={31}>
        <lineBasicMaterial color={colour} depthTest={false} transparent opacity={opacity} />
      </lineSegments>
    );
  }
  if (shape === 'ring') {
    // A hollow circle that always faces the viewer: unmistakable next to the filled sphere of "feeds it".
    return (
      <Billboard>
        <mesh raycast={noRaycast} renderOrder={31}>
          <circleGeometry args={[size, 28]} />
          <meshBasicMaterial color="#0a0a0f" depthTest={false} transparent opacity={0.9} />
        </mesh>
        <mesh raycast={noRaycast} renderOrder={32}>
          <ringGeometry args={[size * 0.62, size, 28]} />
          <meshBasicMaterial color={colour} depthTest={false} transparent opacity={opacity} side={THREE.DoubleSide} />
        </mesh>
      </Billboard>
    );
  }
  return (
    <mesh raycast={noRaycast} renderOrder={31}>
      {shape === 'diamond' ? (
        <octahedronGeometry args={[size, 0]} />
      ) : shape === 'cube' ? (
        <boxGeometry args={[size * 1.5, size * 1.5, size * 1.5]} />
      ) : (
        <sphereGeometry args={[size, 16, 16]} />
      )}
      {material}
    </mesh>
  );
}

function Mark({
  item,
  colour,
  pulse,
  current,
  onMenu,
}: {
  item: FocusItem;
  colour: string;
  pulse: boolean;
  current: boolean;
  onMenu?: (item: ItemRef, at: { x: number; y: number }) => void;
}) {
  const group = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);
  const ringMaterial = useRef<THREE.MeshBasicMaterial>(null);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hovered, setHovered] = useState(false);
  const role = itemRole(item);
  const style = ROLE_STYLE[role];
  const p = itemPosition(item);
  useDistanceScale(group, hovered ? 1.25 : 1);

  useFrame(({ clock }) => {
    if (!pulse || !ring.current || !ringMaterial.current) return;
    const phase = (clock.elapsedTime * 0.9) % 1;
    ring.current.scale.setScalar(1 + phase * 1.25);
    ringMaterial.current.opacity = 0.75 * (1 - phase);
  });

  const open = (e: ThreeEvent<MouseEvent | PointerEvent>) => onMenu?.({ kind: item.kind, id: item.id }, { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY });
  const cancelPress = () => {
    if (press.current) clearTimeout(press.current);
    press.current = null;
  };

  return (
    <group ref={group} position={[p.x, p.y, p.z]}>
      {/* A generous, invisible target: the mark itself is small. */}
      <mesh
        userData={MARK}
        renderOrder={30}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
          document.body.style.cursor = 'pointer';
        }}
        onPointerOut={() => {
          setHovered(false);
          cancelPress();
          document.body.style.cursor = 'auto';
        }}
        onPointerDown={(e) => {
          if (e.nativeEvent.pointerType !== 'touch') return;
          const at = { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY };
          cancelPress();
          press.current = setTimeout(() => onMenu?.({ kind: item.kind, id: item.id }, at), LONG_PRESS_MS);
        }}
        onPointerUp={cancelPress}
        onClick={(e) => {
          if (e.delta > 4) return;
          e.stopPropagation();
          cancelPress();
          open(e);
        }}
        onContextMenu={(e) => {
          e.stopPropagation();
          e.nativeEvent.preventDefault();
          open(e);
        }}
      >
        <sphereGeometry args={[style.size * 1.9, 10, 10]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} depthTest={false} />
      </mesh>

      <Shape shape={style.shape} size={style.size} colour={colour} opacity={role === 'evidence' ? 0.9 : 1} />
      {/* A dark core keeps the silhouette readable over bright pipes. */}
      {(role === 'cause' || role === 'subject') && (
        <mesh raycast={noRaycast} renderOrder={32}>
          <octahedronGeometry args={[style.size * 0.42, 0]} />
          <meshBasicMaterial color="#0a0a0f" depthTest={false} transparent />
        </mesh>
      )}

      {(pulse || current || role === 'cause' || role === 'subject') && (
        <Billboard>
          {/* Steady ring: the cause and the current step. */}
          <mesh raycast={noRaycast} renderOrder={29}>
            <ringGeometry args={[style.size * 1.75, style.size * 1.75 + (current ? 1.5 : 0.8), 40]} />
            <meshBasicMaterial color={current ? '#ffffff' : colour} depthTest={false} transparent opacity={current ? 0.95 : 0.7} side={THREE.DoubleSide} />
          </mesh>
          {pulse && (
            <mesh ref={ring} raycast={noRaycast} renderOrder={28}>
              <ringGeometry args={[style.size * 1.75, style.size * 1.75 + 1.4, 40]} />
              <meshBasicMaterial ref={ringMaterial} color={colour} depthTest={false} transparent opacity={0.7} side={THREE.DoubleSide} />
            </mesh>
          )}
        </Billboard>
      )}

      {hovered && (
        <Html zIndexRange={[40, 30]} style={{ pointerEvents: 'none', transform: 'translate(16px, -50%)' }}>
          <div data-testid="focus-tooltip" className="max-w-[16rem] rounded border border-gray-700 bg-[#111118]/95 px-2.5 py-1.5 text-xs shadow-lg backdrop-blur-sm">
            <div className="whitespace-nowrap font-medium text-white">
              <span aria-hidden="true" style={{ color: colour }}>{style.glyph}</span> {itemName(item)}
            </div>
            <div className="mt-0.5 text-[11px] text-gray-300">
              {ROLE_LABEL[role]} · {BASIS_LABEL[item.kind === 'sensor' ? item.sensor.basis : item.node.basis]}
            </div>
          </div>
        </Html>
      )}
    </group>
  );
}

/** An arrowhead in the direction of flow, at the middle of the link's longest run. */
function FlowArrow({ at, direction, colour }: { at: THREE.Vector3; direction: THREE.Vector3; colour: string }) {
  const group = useRef<THREE.Group>(null);
  const quaternion = useMemo(() => new THREE.Quaternion().setFromUnitVectors(UP, direction.clone().normalize()), [direction]);
  useDistanceScale(group);
  return (
    <group ref={group} position={at} quaternion={quaternion}>
      <mesh raycast={noRaycast} renderOrder={27}>
        <coneGeometry args={[2.6, 8.5, 12]} />
        <meshBasicMaterial color={colour} depthTest={false} transparent opacity={0.95} />
      </mesh>
    </group>
  );
}

function Link3D({ link }: { link: FocusLink }) {
  const style = LINK_STYLE[link.role];
  const route = useMemo(() => {
    const points = alignWaypoints(link.waypoints);
    if (points.length < 2) return null;
    // The longest straight run carries the arrow.
    let best = 0;
    let length = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const d = points[i].distanceTo(points[i + 1]);
      if (d > length) {
        length = d;
        best = i;
      }
    }
    const at = points[best].clone().lerp(points[best + 1], 0.5);
    const direction = points[best + 1].clone().sub(points[best]);
    return { points, at, direction, length };
  }, [link.waypoints]);
  if (!route) return null;
  return (
    <>
      <Line
        points={route.points}
        color={style.hex}
        lineWidth={style.width}
        dashed={style.dashed}
        dashSize={6}
        gapSize={4}
        transparent
        opacity={0.95}
        depthTest={false}
        renderOrder={26}
        raycast={noRaycast}
      />
      {route.length > 6 && <FlowArrow at={route.at} direction={route.direction} colour={style.hex} />}
    </>
  );
}

interface Props {
  focus: FaultFocus;
  /** The severity of the fault in focus, for the cause's colour. */
  severity: Severity | null;
  /** The item the camera last stepped to. */
  current: ItemRef | null;
  /** A mark was clicked, long-pressed or right-clicked: open its context menu at that screen point. */
  onMenu?: (item: ItemRef, at: { x: number; y: number }) => void;
}

export default function FaultFocusLayer({ focus, severity, current, onMenu }: Props) {
  const items = useMemo(() => focusItems(focus), [focus]);
  const positions = useMemo(() => {
    const map = new Map<string, [number, number, number]>();
    for (const s of focus.sensors) map.set(`s:${s.id}`, [s.position.x, s.position.y, s.position.z]);
    for (const n of focus.nodes) map.set(`n:${n.id}`, [n.position.x, n.position.y, n.position.z]);
    return map;
  }, [focus]);
  // A fault pulses at its cause; a trace without a fault does not pulse at all.
  const faulty = focus.subject.kind !== 'node' && focus.subject.kind !== 'point';

  return (
    <group>
      {focus.links.map((link) => (
        <Link3D key={link.id} link={link} />
      ))}
      {/* Point ↔ equipment ties are inferred, not drawn: thin and dotted. */}
      {focus.ties.map((t) => {
        const a = positions.get(`s:${t.sensorId}`);
        const b = positions.get(`n:${t.nodeId}`);
        if (!a || !b) return null;
        return (
          <Line
            key={`${t.sensorId}|${t.nodeId}`}
            points={[a, b]}
            color={LINK_STYLE.tie.hex}
            lineWidth={LINK_STYLE.tie.width}
            dashed
            dashSize={1.6}
            gapSize={2.4}
            transparent
            opacity={0.9}
            depthTest={false}
            renderOrder={25}
            raycast={noRaycast}
          />
        );
      })}
      {items.map((item) => (
        <Mark
          key={`${item.kind}:${item.id}`}
          item={item}
          colour={itemColour(item, severity)}
          pulse={faulty && itemRole(item) === 'cause'}
          current={!!current && current.kind === item.kind && current.id === item.id}
          onMenu={onMenu}
        />
      ))}
    </group>
  );
}
