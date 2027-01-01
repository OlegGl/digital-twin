'use client';

/**
 * The camera of fault focus. Entering focus remembers where the operator was;
 * the relevant set is then framed whole (in the part of the canvas the panel
 * leaves free); stepping glides to one item; leaving glides back.
 */
import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { FocusBounds } from './focusStyle';

interface Pose {
  target: THREE.Vector3;
  position: THREE.Vector3;
}

interface Props {
  active: boolean;
  /** Sphere holding the relevant set. */
  frame: FocusBounds | null;
  /** Changes when a different subject is framed. */
  frameKey: string;
  /** The item to step to; `stepNonce` repeats a move. */
  step: { x: number; y: number; z: number } | null;
  stepNonce: number;
  panel: 'right' | 'bottom' | null;
  panelWidth: number;
  /** Share of the canvas height a bottom sheet covers. */
  sheetShare?: number;
  /** px of HUD at the top of the canvas. */
  topInset?: number;
  maxDistance?: number;
}

type Orbit = { target: THREE.Vector3; update: () => void };

export default function FocusCamera({ active, frame, frameKey, step, stepNonce, panel, panelWidth, sheetShare = 0.42, topInset = 0, maxDistance = 1650 }: Props) {
  const controls = useThree((s) => s.controls);
  const get = useThree((s) => s.get);
  const anim = useRef<Pose | null>(null);
  const saved = useRef<Pose | null>(null);
  const framedDistance = useRef(320);

  // Remember the pose on the way in; go back to it on the way out.
  useEffect(() => {
    if (!controls) return;
    const orbit = controls as unknown as Orbit;
    if (active) {
      if (!saved.current) saved.current = { target: orbit.target.clone(), position: get().camera.position.clone() };
      return;
    }
    if (saved.current) {
      anim.current = saved.current;
      saved.current = null;
    }
  }, [active, controls, get]);

  // The operator takes over as soon as they touch the view.
  useEffect(() => {
    if (!controls) return;
    const cancel = () => {
      anim.current = null;
    };
    const events = controls as unknown as THREE.EventDispatcher<{ start: object }>;
    events.addEventListener('start', cancel);
    return () => events.removeEventListener('start', cancel);
  }, [controls]);

  // Frame the whole relevant set.
  useEffect(() => {
    if (!active || !frame || !controls) return;
    const { camera, size } = get();
    const orbit = controls as unknown as Orbit;
    const cam = camera as THREE.PerspectiveCamera;
    const freeW = panel === 'right' ? Math.max(0.35, 1 - Math.min(panelWidth, size.width * 0.6) / size.width) : 1;
    const freeH = Math.max(0.3, (panel === 'bottom' ? 1 - sheetShare : 1) - topInset / size.height);
    const half = THREE.MathUtils.degToRad(cam.fov / 2);
    const vertical = Math.atan(Math.tan(half) * freeH * 0.78);
    const horizontal = Math.atan(Math.tan(half) * (size.width / size.height) * freeW * 0.74);
    const distance = THREE.MathUtils.clamp(frame.radius / Math.sin(Math.min(vertical, horizontal)), 130, maxDistance);
    framedDistance.current = distance;

    const target = new THREE.Vector3(...frame.centre);
    // Look across the direction the set is spread in — from the side the operator is already on —
    // so a chain reads from side to side; from a readable three-quarter height, lower for a riser.
    const offset = cam.position.clone().sub(orbit.target);
    if (offset.lengthSq() < 1) offset.set(1, 0.6, 1);
    if (frame.axis) {
      const [ax, az] = frame.axis;
      const side = offset.x * -az + offset.z * ax >= 0 ? 1 : -1;
      offset.set(-az * side, 0, ax * side);
    } else {
      offset.y = 0;
      if (offset.lengthSq() < 1e-6) offset.set(1, 0, 1);
    }
    offset.normalize();
    offset.y = frame.tall ? 0.34 : 0.62;
    offset.normalize();
    anim.current = { target, position: target.clone().add(offset.multiplyScalar(distance)) };
    // The frame is re-made per subject (`frameKey`), not when the same subject's data refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, controls, get, frameKey, panel, panelWidth, sheetShare, topInset, maxDistance]);

  // Step to one item, keeping some of its surroundings in view.
  useEffect(() => {
    if (!active || !step || !controls || stepNonce === 0) return;
    const { camera } = get();
    const orbit = controls as unknown as Orbit;
    const target = new THREE.Vector3(step.x, step.y, step.z);
    const offset = camera.position.clone().sub(orbit.target).normalize();
    offset.y = THREE.MathUtils.clamp(offset.y, 0.3, 0.7);
    offset.normalize();
    const distance = THREE.MathUtils.clamp(framedDistance.current * 0.6, 120, 380);
    anim.current = { target, position: target.clone().add(offset.multiplyScalar(distance)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, controls, get, stepNonce]);

  useFrame((state, dt) => {
    const a = anim.current;
    const orbit = state.controls as unknown as Orbit | null;
    if (!a || !orbit) return;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 4.5);
    orbit.target.lerp(a.target, k);
    state.camera.position.lerp(a.position, k);
    orbit.update();
    if (state.camera.position.distanceTo(a.position) < 0.4 && orbit.target.distanceTo(a.target) < 0.4) anim.current = null;
  });

  return null;
}
