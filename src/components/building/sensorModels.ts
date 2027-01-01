/**
 * The 3D marker of each sensor type: a small model built from three.js primitives.
 *
 * Every model is ONE merged geometry with up to three material groups — the
 * system colour (main), a dark accent and a light accent — so a point costs the
 * same handful of draw calls however detailed its model is. Geometries and
 * materials are built once and shared by every sensor of the type.
 *
 * Models are centred on the point and fit inside MODEL_EXTENT scene units (feet).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SensorType } from '@/types';

/** Largest dimension of any model. The click target is a box of this size. */
export const MODEL_EXTENT = 6.5;

export type Tone = 'main' | 'dark' | 'light';
const TONES: Tone[] = ['main', 'dark', 'light'];
/** Neutral accents: never a status colour, never the test-data violet. */
const ACCENT_HEX: Record<Exclude<Tone, 'main'>, string> = { dark: '#1e2430', light: '#f1f5f9' };

export interface Part {
  tone: Tone;
  geometry: THREE.BufferGeometry;
}

export const HALF_PI = Math.PI / 2;

/** A primitive placed in the model: position, then optional rotation (radians) and scale. */
export function part(
  tone: Tone,
  geometry: THREE.BufferGeometry,
  position: [number, number, number] = [0, 0, 0],
  rotation: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1],
): Part {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...position),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation)),
    new THREE.Vector3(...scale),
  );
  geometry.applyMatrix4(m);
  return { tone, geometry };
}

export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
export const cyl = (rTop: number, rBottom: number, h: number, seg = 14) => new THREE.CylinderGeometry(rTop, rBottom, h, seg);
export const cone = (r: number, h: number, seg = 12) => new THREE.ConeGeometry(r, h, seg);
export const sphere = (r: number, w = 14, h = 10) => new THREE.SphereGeometry(r, w, h);
export const dome = (r: number) => new THREE.SphereGeometry(r, 14, 6, 0, Math.PI * 2, 0, HALF_PI);
export const torus = (r: number, tube: number) => new THREE.TorusGeometry(r, tube, 6, 16);

/** HVAC — a fan unit: a drum housing on a plinth, rotor blades on both faces. */
function hvac(): Part[] {
  const parts: Part[] = [
    part('main', cyl(2.7, 2.7, 2, 18), [0, 0.5, 0], [HALF_PI, 0, 0]),
    part('main', box(4.6, 0.8, 2.6), [0, -2.6, 0]),
  ];
  for (const z of [1.03, -1.03]) {
    parts.push(part('dark', cyl(2.2, 2.2, 0.12, 18), [0, 0.5, z], [HALF_PI, 0, 0]));
    for (let i = 0; i < 4; i++) {
      // Each blade runs from the hub to the rim; four of them make the rotor.
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      parts.push(part('main', box(1.9, 0.75, 0.3), [Math.cos(a) * 1.1, 0.5 + Math.sin(a) * 1.1, z * 1.1], [0, 0, a]));
    }
    parts.push(part('light', cyl(0.55, 0.55, 0.45, 10), [0, 0.5, z * 1.12], [HALF_PI, 0, 0]));
  }
  return parts;
}

/** Electrical — a lightning bolt, as two crossed prisms so it reads from every side. */
function electrical(): Part[] {
  const outline: Array<[number, number]> = [
    [0.5, 3.2], [-1.9, -0.5], [-0.3, -0.5], [-1.0, -3.2], [1.9, 0.7], [0.3, 0.7], [1.5, 3.2],
  ];
  const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  const bolt = () => {
    const g = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
    g.translate(0, 0, -0.5);
    return g;
  };
  return [part('main', bolt()), part('main', bolt(), [0, 0, 0], [0, HALF_PI, 0])];
}

/** Fire — a ceiling smoke detector: a wide base plate with a slotted dome below. */
function fire(): Part[] {
  return [
    part('main', cyl(3.1, 3.1, 1, 20), [0, 1.3, 0]),
    part('dark', cyl(2.5, 2.5, 0.9, 20), [0, 0.4, 0]),
    part('main', dome(2.45), [0, 0, 0], [Math.PI, 0, 0], [1, 0.75, 1]),
    part('light', sphere(0.5, 8, 6), [0, -1.85, 0]),
  ];
}

/** Water — a drop. */
function water(): Part[] {
  const r = 2.25;
  const profile: THREE.Vector2[] = [];
  // Lower half: a sphere. Upper half: the radius tapers to a point.
  for (let i = 0; i <= 6; i++) {
    const a = -HALF_PI + (i / 6) * HALF_PI;
    profile.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r - 0.95));
  }
  for (let i = 1; i <= 6; i++) {
    const t = i / 6;
    profile.push(new THREE.Vector2(r * (1 - t) ** 1.35, -0.95 + t * 4.2));
  }
  return [
    part('main', new THREE.LatheGeometry(profile, 16)),
    // A highlight, so the drop does not read as a plain ball from above.
    part('light', sphere(0.5, 8, 6), [-1.05, -0.5, 1.85], [0, 0, 0], [1, 1.5, 0.45]),
  ];
}

/** Elevator — a car between two guide rails, with an up and a down arrow. */
function elevator(): Part[] {
  const parts: Part[] = [
    part('main', box(3, 3.2, 3)),
    part('dark', box(0.45, 6.5, 0.45), [2.1, 0, 0]),
    part('dark', box(0.45, 6.5, 0.45), [-2.1, 0, 0]),
    part('light', cone(1.05, 1.3), [0, 2.45, 0]),
    part('light', cone(1.05, 1.3), [0, -2.45, 0], [Math.PI, 0, 0]),
  ];
  // Door leaves on the two faces between the rails.
  for (const z of [1.52, -1.52]) {
    parts.push(part('dark', box(1.05, 2.5, 0.1), [-0.6, -0.15, z]));
    parts.push(part('dark', box(1.05, 2.5, 0.1), [0.6, -0.15, z]));
  }
  return parts;
}

/** Security — a bullet camera on a bracket. */
function security(): Part[] {
  const cam = new THREE.Matrix4().compose(
    new THREE.Vector3(0, 0.9, 0.2),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0.28, 0, 0)),
    new THREE.Vector3(1, 1, 1),
  );
  const onCamera = (p: Part) => {
    p.geometry.applyMatrix4(cam);
    return p;
  };
  return [
    onCamera(part('main', box(2.5, 2.2, 4.4))),
    onCamera(part('main', box(3, 0.35, 5), [0, 1.25, 0.25])),
    onCamera(part('dark', cyl(0.95, 0.95, 0.7, 14), [0, -0.05, 2.45], [HALF_PI, 0, 0])),
    onCamera(part('light', cyl(0.5, 0.5, 0.2, 12), [0, -0.05, 2.82], [HALF_PI, 0, 0])),
    part('dark', cyl(0.4, 0.4, 2.2, 8), [0, -1.1, -0.8]),
    part('main', cyl(1.5, 1.5, 0.5, 14), [0, -2.5, -0.8]),
  ];
}

/** Lighting — a bulb: glass globe, neck and a ridged screw base. */
function lighting(): Part[] {
  return [
    part('main', sphere(2.3, 16, 12), [0, 0.95, 0]),
    part('main', cyl(1.55, 1.1, 1.3, 14), [0, -1.25, 0]),
    part('dark', cyl(1.1, 1, 1.25, 12), [0, -2.35, 0]),
    part('light', torus(1.1, 0.16), [0, -2.05, 0], [HALF_PI, 0, 0]),
    part('light', torus(1.08, 0.16), [0, -2.6, 0], [HALF_PI, 0, 0]),
    part('dark', cyl(0.55, 0.3, 0.3, 8), [0, -3.1, 0]),
  ];
}

/** Gas — a cylinder with a valve handwheel and a gauge. */
function gas(): Part[] {
  return [
    part('main', cyl(1.8, 1.8, 3.6, 16), [0, -0.9, 0]),
    part('main', dome(1.8), [0, 0.9, 0], [0, 0, 0], [1, 0.6, 1]),
    part('dark', cyl(1.95, 1.95, 0.5, 16), [0, -3, 0]),
    part('dark', cyl(0.45, 0.45, 1.2, 8), [0, 2.3, 0]),
    part('dark', torus(1.15, 0.2), [0, 2.95, 0], [HALF_PI, 0, 0]),
    part('dark', box(2.3, 0.22, 0.3), [0, 2.95, 0]),
    part('dark', box(0.3, 0.22, 2.3), [0, 2.95, 0]),
    // Gauge: a dial on a short stub off the shoulder, facing front.
    part('dark', cyl(0.95, 0.95, 0.5, 14), [0, 1.75, 1.45], [HALF_PI, 0, 0]),
    part('light', cyl(0.72, 0.72, 0.12, 14), [0, 1.75, 1.73], [HALF_PI, 0, 0]),
    part('dark', box(0.14, 0.6, 0.1), [0.12, 1.88, 1.8], [0, 0, -0.6]),
  ];
}

const BUILDERS: Record<SensorType, () => Part[]> = {
  [SensorType.HVAC]: hvac,
  [SensorType.ELECTRICAL]: electrical,
  [SensorType.FIRE]: fire,
  [SensorType.WATER]: water,
  [SensorType.ELEVATOR]: elevator,
  [SensorType.SECURITY]: security,
  [SensorType.LIGHTING]: lighting,
  [SensorType.GAS]: gas,
};

/** Index of each tone in the material array of a marker mesh. */
export const TONE_INDEX: Record<Tone, number> = { main: 0, dark: 1, light: 2 };

/** Merges a model's parts into one geometry with a draw group per tone used. */
export function mergeParts(parts: Part[]): THREE.BufferGeometry {
  const byTone: THREE.BufferGeometry[] = [];
  const toneOf: Tone[] = [];
  for (const tone of TONES) {
    const geometries = parts
      .filter((p) => p.tone === tone)
      .map((p) => {
        // Primitives differ in indexing and attributes; merging needs them alike.
        const g = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry;
        g.deleteAttribute('uv');
        return g;
      });
    if (geometries.length === 0) continue;
    byTone.push(mergeGeometries(geometries, false));
    toneOf.push(tone);
  }
  const merged = mergeGeometries(byTone, true);
  // One group per tone, in TONES order; point each at its material.
  merged.groups.forEach((g, i) => {
    g.materialIndex = TONE_INDEX[toneOf[i]];
  });
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}

const geometryCache = new Map<SensorType, THREE.BufferGeometry>();

/** The shared geometry of a sensor type's model (built on first use). */
export function sensorGeometry(type: SensorType): THREE.BufferGeometry {
  let g = geometryCache.get(type);
  if (!g) {
    g = mergeParts(BUILDERS[type]());
    geometryCache.set(type, g);
  }
  return g;
}

/**
 * How a marker is lit:
 *  - `normal`    steady
 *  - `hover`     brighter
 *  - `prominent` brighter and drawn in the late pass (selected, or in alarm) — see SensorMarker for the depth handling
 *  - `dim`       faint and see-through, as context behind something else
 */
export type MarkerLook = 'normal' | 'hover' | 'prominent' | 'dim';

const materialCache = new Map<string, THREE.MeshStandardMaterial[]>();

/**
 * Shared material set [main, dark, light] for a main colour and a look.
 * `colour` is the system colour, or the status colour for a point in alarm.
 */
export function markerMaterials(colour: string, look: MarkerLook): THREE.MeshStandardMaterial[] {
  const key = `${colour}|${look}`;
  let set = materialCache.get(key);
  if (!set) {
    const late = look === 'prominent';
    const dim = look === 'dim';
    const standard = (hex: string, emissiveIntensity: number, metalness: number) =>
      new THREE.MeshStandardMaterial({
        color: hex,
        emissive: hex,
        emissiveIntensity,
        metalness,
        roughness: 0.3,
        // `prominent` is transparent only so that it is drawn in the late pass; the model stays opaque.
        transparent: late || dim,
        opacity: dim ? 0.3 : 1,
      });
    const bright = look === 'hover' || look === 'prominent';
    set = [
      standard(colour, dim ? 0.15 : bright ? 0.8 : 0.3, 0.5),
      standard(ACCENT_HEX.dark, 0.05, 0.3),
      standard(ACCENT_HEX.light, dim ? 0.1 : bright ? 0.45 : 0.25, 0.1),
    ];
    materialCache.set(key, set);
  }
  return set;
}
