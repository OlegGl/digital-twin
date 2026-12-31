'use client';

/**
 * Labels of fault focus. They live in the DOM over the canvas and are placed
 * every few frames: the most important first, each where it collides with
 * nothing (another label, a mark, a HUD panel) — and when there is no such
 * place, or the cap is reached, the label is simply not shown. The panel lists
 * everything; the scene never becomes label soup.
 */
import { useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { HUD_ATTR } from '@/components/scene/OffscreenFaults';

export interface FocusLabel {
  key: string;
  kind: 'sensor' | 'node';
  id: string;
  name: string;
  glyph: string;
  colour: string;
  /** "Cause", "Fed by"… */
  role: string;
  /** Extra text after the name (a live value). */
  detail?: string;
  /** Lower = placed first. */
  priority: number;
  x: number;
  y: number;
  z: number;
}

export type LabelRefs = MutableRefObject<Map<string, HTMLButtonElement>>;

interface Rect {
  l: number;
  t: number;
  r: number;
  b: number;
}

const v = new THREE.Vector3();
const hit = (a: Rect, b: Rect) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
const GAP = 14;
const PAD = 4;

/** Inside the canvas: decides which labels are shown and where. */
export function FocusLabelTracker({
  labels,
  refs,
  max,
  inset,
  onShown,
}: {
  labels: FocusLabel[];
  refs: LabelRefs;
  /** At most this many labels at once. */
  max: number;
  /** Screen area (px from each edge) the HUD leaves free. */
  inset: { top: number; right: number; bottom: number; left: number };
  /** Reports how many labels are shown (only when the number changes). */
  onShown?: (shown: number) => void;
}) {
  const last = useRef(new WeakMap<HTMLElement, string>());
  const sizes = useRef(new WeakMap<HTMLElement, { text: string; w: number; h: number }>());
  const obstacles = useRef<{ at: number; rects: Rect[] }>({ at: -1, rects: [] });
  const frame = useRef(0);
  const shownBefore = useRef(-1);

  useFrame(({ camera, size, gl, clock }) => {
    // Every other frame is plenty for labels.
    if (frame.current++ % 2 === 1) return;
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
    const bounds: Rect = { l: inset.left, t: inset.top, r: size.width - inset.right, b: size.height - inset.bottom };
    const ordered = [...labels].sort((a, b) => a.priority - b.priority);

    // Where every mark is: labels keep clear of all of them, labelled or not.
    const screen = new Map<string, { x: number; y: number; visible: boolean }>();
    const taken: Rect[] = [...obstacles.current.rects];
    for (const label of ordered) {
      v.set(label.x, label.y, label.z).project(camera);
      const x = (v.x * 0.5 + 0.5) * size.width;
      const y = (-v.y * 0.5 + 0.5) * size.height;
      const visible = v.z < 1 && x > bounds.l && x < bounds.r && y > bounds.t && y < bounds.b;
      screen.set(label.key, { x, y, visible });
      if (visible) taken.push({ l: x - 9, t: y - 9, r: x + 9, b: y + 9 });
    }

    let shown = 0;
    for (const label of ordered) {
      const el = refs.current.get(label.key);
      if (!el) continue;
      const at = screen.get(label.key)!;
      let next = 'none';
      if (at.visible && shown < max && Number.isFinite(label.priority)) {
        const text = `${label.name}|${label.detail ?? ''}`;
        let box = sizes.current.get(el);
        if (!box || box.text !== text || box.w === 0) {
          // Measured while laid out but not yet visible.
          el.style.visibility = 'hidden';
          el.style.display = 'flex';
          box = { text, w: el.offsetWidth, h: el.offsetHeight };
          sizes.current.set(el, box);
          last.current.delete(el);
        }
        const { w, h } = box;
        const places: Array<[number, number]> = [
          [at.x + GAP, at.y - h / 2],
          [at.x - GAP - w, at.y - h / 2],
          [at.x - w / 2, at.y - GAP - h],
          [at.x - w / 2, at.y + GAP],
          [at.x + GAP, at.y - GAP - h],
          [at.x + GAP, at.y + GAP],
          [at.x - GAP - w, at.y - GAP - h],
          [at.x - GAP - w, at.y + GAP],
          // Further out, still nearest to its own mark.
          [at.x - 10, at.y + 2 * GAP],
          [at.x - 10, at.y - 2 * GAP - h],
          [at.x - w + 10, at.y + 2 * GAP],
          [at.x - w + 10, at.y - 2 * GAP - h],
        ];
        for (const [l, t] of places) {
          const rect: Rect = { l: l - PAD, t: t - PAD, r: l + w + PAD, b: t + h + PAD };
          if (rect.l < bounds.l || rect.r > bounds.r || rect.t < bounds.t || rect.b > bounds.b) continue;
          // Its own mark is one of the `taken` squares, but every place starts a gap away from it.
          if (taken.some((o) => hit(rect, o))) continue;
          taken.push(rect);
          next = `${Math.round(l)}|${Math.round(t)}`;
          shown++;
          break;
        }
      }
      if (last.current.get(el) === next) continue;
      last.current.set(el, next);
      if (next === 'none') {
        el.style.display = 'none';
      } else {
        const [l, t] = next.split('|');
        el.style.display = 'flex';
        el.style.visibility = 'visible';
        el.style.transform = `translate(${l}px, ${t}px)`;
      }
    }
    if (shown !== shownBefore.current) {
      shownBefore.current = shown;
      onShown?.(shown);
    }
  });
  return null;
}

/** Outside the canvas: one button per relevant item; the tracker shows the ones that fit. */
export function FocusLabelLayer({
  labels,
  refs,
  current,
  onMenu,
}: {
  labels: FocusLabel[];
  refs: LabelRefs;
  current: string | null;
  onMenu: (item: { kind: 'sensor' | 'node'; id: string }, at: { x: number; y: number }) => void;
}) {
  return (
    <div className="pointer-events-none absolute inset-0 z-[14] overflow-hidden" data-testid="focus-labels">
      {labels.map((label) => (
        <button
          key={label.key}
          type="button"
          ref={(el) => {
            if (el) refs.current.set(label.key, el);
            else refs.current.delete(label.key);
          }}
          data-testid="focus-label"
          data-item-id={label.id}
          data-item-kind={label.kind}
          aria-haspopup="menu"
          aria-label={`${label.role}: ${label.name}. Open actions.`}
          title={`${label.role}: ${label.name} — actions`}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu({ kind: label.kind, id: label.id }, { x: r.left, y: r.bottom + 4 });
          }}
          style={{ display: 'none' }}
          className={`pointer-events-auto absolute left-0 top-0 max-w-[15rem] items-center gap-1.5 rounded border bg-[#0d0d14]/95 px-1.5 py-0.5 text-left text-[11px] font-medium text-white shadow-lg backdrop-blur-sm hover:bg-[#1a1a28] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
            label.key === current ? 'border-white' : 'border-gray-600'
          }`}
        >
          <span aria-hidden="true" className="flex-shrink-0 text-[10px]" style={{ color: label.colour }}>{label.glyph}</span>
          <span className="truncate">{label.name}</span>
          {label.detail && <span className="flex-shrink-0 tabular-nums text-gray-300">{label.detail}</span>}
        </button>
      ))}
    </div>
  );
}
