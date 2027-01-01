'use client';

import { useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

export interface FaultPoint {
  id: string;
  name: string;
  /** `neutral`: not a status — a relevant item of fault focus that is out of view. */
  status: 'warning' | 'alert' | 'neutral';
  x: number;
  y: number;
  z: number;
}

/** Screen area (px from each edge) that HUD panels leave free. */
export interface HudInset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type IndicatorRefs = MutableRefObject<Map<string, HTMLButtonElement>>;

const v = new THREE.Vector3();
/** Half the indicator's size plus a little air. */
const PAD = 24;
/** HUD panels mark themselves with this attribute; indicators are kept clear of them. */
export const HUD_ATTR = 'data-hud';

/**
 * Inside the canvas: every frame, places an edge indicator for each fault that
 * is outside the visible part of the view, and hides it when the fault is in view.
 */
export function FaultTracker({ points, refs, inset }: { points: FaultPoint[]; refs: IndicatorRefs; inset: HudInset }) {
  // Keyed by the button itself: a remounted indicator starts hidden and must be placed again.
  const last = useRef(new WeakMap<HTMLElement, string>());
  const obstacles = useRef<{ at: number; rects: Array<{ l: number; r: number; t: number; b: number }> }>({ at: -1, rects: [] });
  useFrame(({ camera, size, gl, clock }) => {
    // Where the HUD panels are right now (re-read a few times a second; they move and fold).
    if (clock.elapsedTime - obstacles.current.at > 0.3 || obstacles.current.at < 0) {
      const origin = gl.domElement.getBoundingClientRect();
      obstacles.current = {
        at: clock.elapsedTime,
        rects: Array.from(document.querySelectorAll(`[${HUD_ATTR}]`)).map((el) => {
          const r = el.getBoundingClientRect();
          return { l: r.left - origin.left - PAD, r: r.right - origin.left + PAD, t: r.top - origin.top - PAD, b: r.bottom - origin.top + PAD };
        }),
      };
    }
    const left = inset.left + 22;
    const right = size.width - inset.right - 22;
    const top = inset.top + 22;
    const bottom = size.height - inset.bottom - 22;
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    for (const p of points) {
      const el = refs.current.get(p.id);
      if (!el) continue;
      v.set(p.x, p.y, p.z).project(camera);
      let sx = (v.x * 0.5 + 0.5) * size.width;
      let sy = (-v.y * 0.5 + 0.5) * size.height;
      const behind = v.z > 1;
      if (behind) {
        sx = size.width - sx;
        sy = size.height - sy;
      }
      const inView = !behind && sx >= left - 22 && sx <= right + 22 && sy >= top - 22 && sy <= bottom + 22;
      let next = 'none';
      if (!inView && right > left && bottom > top) {
        // Slide along the ray from the centre of the free area to the nearest edge.
        let dx = sx - cx;
        let dy = sy - cy;
        if (behind || (Math.abs(dx) < 1 && Math.abs(dy) < 1)) {
          const n = Math.hypot(dx, dy) || 1;
          dx = (dx / n) * 1e5;
          dy = (dy / n) * 1e5 || 1e5;
        }
        const k = Math.min(
          dx > 0 ? (right - cx) / dx : dx < 0 ? (left - cx) / dx : Infinity,
          dy > 0 ? (bottom - cy) / dy : dy < 0 ? (top - cy) / dy : Infinity,
        );
        let ex = Math.round(cx + dx * k);
        const ey = Math.round(cy + dy * k);
        // Never under a panel: slide sideways to its nearer free side.
        for (const o of obstacles.current.rects) {
          if (ex > o.l && ex < o.r && ey > o.t && ey < o.b) {
            ex = Math.round(o.l + o.r < size.width ? Math.min(o.r, right) : Math.max(o.l, left));
          }
        }
        const angle = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
        next = `${ex}|${ey}|${angle}`;
      }
      if (last.current.get(el) === next) continue;
      last.current.set(el, next);
      if (next === 'none') {
        el.style.display = 'none';
      } else {
        const [ex, ey, angle] = next.split('|');
        el.style.display = 'flex';
        el.style.transform = `translate(${ex}px, ${ey}px) translate(-50%, -50%)`;
        el.style.setProperty('--fault-angle', `${angle}deg`);
      }
    }
  });
  return null;
}

/**
 * Outside the canvas: one button per fault, pinned to the screen edge in the
 * direction of the fault. Clicking flies the camera to it.
 */
export function FaultIndicators({
  points,
  refs,
  onSelect,
}: {
  points: FaultPoint[];
  refs: IndicatorRefs;
  onSelect: (sensorId: string) => void;
}) {
  return (
    <div className="pointer-events-none absolute inset-0 z-[15] overflow-hidden" data-testid="offscreen-faults">
      {points.map((p) => (
        <button
          key={p.id}
          type="button"
          ref={(el) => {
            if (el) refs.current.set(p.id, el);
            else refs.current.delete(p.id);
          }}
          data-testid="offscreen-fault"
          data-sensor-id={p.id}
          onClick={() => onSelect(p.id)}
          title={`${p.name} — out of view. Click to go there.`}
          aria-label={`${p.status === 'alert' ? 'Alarm' : p.status === 'warning' ? 'Warning' : 'Relevant item'} out of view: ${p.name}. Go there.`}
          style={{ display: 'none' }}
          className={`pointer-events-auto absolute left-0 top-0 h-9 w-9 items-center justify-center rounded-full border shadow-lg backdrop-blur-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
            p.status === 'alert'
              ? 'border-red-400 bg-red-950/90 text-red-200 hover:bg-red-900'
              : p.status === 'warning'
                ? 'border-amber-400 bg-amber-950/90 text-amber-200 hover:bg-amber-900'
                : 'border-gray-300 bg-[#111118]/90 text-gray-100 hover:bg-[#1a1a28]'
          }`}
        >
          <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style={{ transform: 'rotate(var(--fault-angle, 0deg))' }}>
            <path d="M3 2.5 13.5 8 3 13.5 5.5 8z" />
          </svg>
        </button>
      ))}
    </div>
  );
}
