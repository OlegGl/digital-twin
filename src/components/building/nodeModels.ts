/**
 * The 3D model of each kind of equipment on a building system (the points the
 * pipes, ducts and cables run between): a small model built from three.js
 * primitives, drawn in the colour of its system.
 *
 * Built the same way as the sensor models (see sensorModels.ts): one merged
 * geometry per kind with up to three material groups, shared by every node of
 * that kind.
 */
import * as THREE from 'three';
import type { MEPNodeType } from '@/types';
import { HALF_PI, MODEL_EXTENT, mergeParts, part, box, cyl, cone, sphere, dome, torus, type Part } from './sensorModels';

/** Every kind of node, largest first. */
export const NODE_KINDS: MEPNodeType[] = ['source', 'equipment', 'panel', 'meter', 'valve', 'terminal', 'junction', 'riser'];

/**
 * Largest dimension of each kind's model in scene units (feet). Where a system
 * starts is drawn largest, the fittings along the way smallest.
 */
export const NODE_EXTENT: Record<MEPNodeType, number> = {
  source: 7,
  equipment: 6.5,
  panel: 5.5,
  meter: 5,
  valve: 5,
  riser: 5,
  terminal: 4.5,
  junction: 4.2,
};

/** Source — a supply tank lying on two saddles, with the outlet on top. */
function source(): Part[] {
  const parts: Part[] = [
    part('main', cyl(1.75, 1.75, 4, 18), [0, 0, 0], [0, 0, HALF_PI]),
    part('main', dome(1.75), [2, 0, 0], [0, 0, -HALF_PI], [1, 0.7, 1]),
    part('main', dome(1.75), [-2, 0, 0], [0, 0, HALF_PI], [1, 0.7, 1]),
    part('dark', cyl(0.5, 0.5, 1.1, 10), [0, 2.1, 0]),
    part('light', cyl(0.85, 0.85, 0.3, 12), [0, 2.75, 0]),
  ];
  for (const x of [1.35, -1.35]) {
    parts.push(part('light', cyl(1.82, 1.82, 0.3, 18), [x, 0, 0], [0, 0, HALF_PI]));
    parts.push(part('dark', box(0.7, 1.5, 3), [x, -1.75, 0]));
  }
  return parts;
}

/** Equipment — a machine on a skid: a housing with a motor beside it. */
function equipment(): Part[] {
  const parts: Part[] = [
    part('dark', box(6.4, 0.5, 3.4), [0, -1.75, 0]),
    part('main', box(3, 3, 3), [-1.5, 0, 0]),
    part('main', cyl(1.15, 1.15, 2.4, 14), [1.6, -0.35, 0], [0, 0, HALF_PI]),
    part('light', cyl(0.75, 0.75, 0.3, 12), [2.95, -0.35, 0], [0, 0, HALF_PI]),
    part('dark', cyl(0.4, 0.4, 0.5, 8), [0.2, -0.35, 0], [0, 0, HALF_PI]),
    // A vent on top of the housing.
    part('dark', box(2, 0.25, 2), [-1.5, 1.6, 0]),
  ];
  // Cooling fins round the motor.
  for (const x of [1, 1.6, 2.2]) parts.push(part('dark', cyl(1.28, 1.28, 0.16, 14), [x, -0.35, 0], [0, 0, HALF_PI]));
  return parts;
}

/** Panel — an upright cabinet with a door, a handle and a status lamp on both faces. */
function panel(): Part[] {
  const parts: Part[] = [part('main', box(4.2, 6.2, 1.5))];
  for (const z of [0.78, -0.78]) {
    parts.push(part('dark', box(3.4, 5.2, 0.12), [0, -0.1, z]));
    parts.push(part('light', box(0.3, 1.4, 0.2), [1.15, -0.3, z * 1.1]));
    parts.push(part('light', cyl(0.32, 0.32, 0.2, 10), [-0.9, 1.9, z * 1.1], [HALF_PI, 0, 0]));
  }
  return parts;
}

/** Meter — a round dial with a needle, sitting on a length of pipe. */
function meter(): Part[] {
  const parts: Part[] = [
    part('main', cyl(2.4, 2.4, 1.3, 20), [0, 0.8, 0], [HALF_PI, 0, 0]),
    part('dark', cyl(0.5, 0.5, 1, 8), [0, -1.9, 0]),
    part('dark', cyl(0.7, 0.7, 6.4, 10), [0, -2.5, 0], [0, 0, HALF_PI]),
  ];
  for (const z of [1, -1]) {
    parts.push(part('light', cyl(1.95, 1.95, 0.1, 20), [0, 0.8, z * 0.68], [HALF_PI, 0, 0]));
    parts.push(part('dark', box(0.22, 1.7, 0.1), [0.45 * z, 1.35, z * 0.76], [0, 0, -0.7 * z]));
    parts.push(part('dark', cyl(0.28, 0.28, 0.14, 8), [0, 0.8, z * 0.76], [HALF_PI, 0, 0]));
  }
  return parts;
}

/** Valve — two cones meeting at the seat, flanged ends, and a handwheel on a stem. */
function valve(): Part[] {
  const parts: Part[] = [
    part('main', cone(1.8, 2.7, 14), [-1.35, -0.6, 0], [0, 0, -HALF_PI]),
    part('main', cone(1.8, 2.7, 14), [1.35, -0.6, 0], [0, 0, HALF_PI]),
    part('main', sphere(0.8, 10, 8), [0, -0.6, 0]),
    part('dark', cyl(0.28, 0.28, 2.2, 8), [0, 0.8, 0]),
    part('light', torus(1.45, 0.22), [0, 2, 0], [HALF_PI, 0, 0]),
    part('light', box(2.9, 0.2, 0.3), [0, 2, 0]),
    part('light', box(0.3, 0.2, 2.9), [0, 2, 0]),
  ];
  for (const x of [2.85, -2.85]) parts.push(part('dark', cyl(2, 2, 0.45, 14), [x, -0.6, 0], [0, 0, HALF_PI]));
  return parts;
}

/** Junction — a tee fitting: a straight run with a branch, a flange on each of the three ends. */
function junction(): Part[] {
  return [
    part('main', cyl(1.05, 1.05, 5.6, 12), [0, 0, 0], [0, 0, HALF_PI]),
    part('main', cyl(1.05, 1.05, 2.9, 12), [0, 1.45, 0]),
    part('main', sphere(1.5, 12, 10)),
    part('dark', cyl(1.55, 1.55, 0.45, 12), [3, 0, 0], [0, 0, HALF_PI]),
    part('dark', cyl(1.55, 1.55, 0.45, 12), [-3, 0, 0], [0, 0, HALF_PI]),
    part('dark', cyl(1.55, 1.55, 0.45, 12), [0, 3.1, 0]),
  ];
}

/** Riser — a vertical pipe with wall collars, ending in an arrow pointing up. */
function riser(): Part[] {
  return [
    part('main', cyl(0.85, 0.85, 4.9, 12), [0, -0.8, 0]),
    part('dark', cyl(1.35, 1.35, 0.45, 12), [0, -2.4, 0]),
    part('dark', cyl(1.35, 1.35, 0.45, 12), [0, -0.3, 0]),
    part('light', cone(1.5, 1.6, 12), [0, 2.45, 0]),
  ];
}

/** Terminal — where the run ends: an outlet that steps out from a short stub. */
function terminal(): Part[] {
  return [
    part('dark', cyl(0.8, 0.8, 2, 10), [0, 1.9, 0]),
    part('main', box(2.8, 0.8, 2.8), [0, 0.6, 0]),
    part('main', box(4.5, 0.7, 4.5), [0, -0.15, 0]),
    part('main', box(6.2, 0.6, 6.2), [0, -0.8, 0]),
    part('dark', box(4.4, 0.12, 4.4), [0, -1.14, 0]),
    part('light', box(1.8, 0.16, 1.8), [0, -1.2, 0]),
  ];
}

const BUILDERS: Record<MEPNodeType, () => Part[]> = { source, equipment, panel, meter, valve, junction, riser, terminal };

const cache = new Map<MEPNodeType, THREE.BufferGeometry>();

/** Kinds saved before a kind existed, or mistyped in a building file, are drawn as plain equipment. */
export function nodeKind(nodeType: string): MEPNodeType {
  return nodeType in BUILDERS ? (nodeType as MEPNodeType) : 'equipment';
}

/**
 * The shared geometry of a node kind's model (built on first use): centred on
 * the node, its largest dimension equal to NODE_EXTENT for the kind.
 */
export function nodeGeometry(nodeType: string): THREE.BufferGeometry {
  const kind = nodeKind(nodeType);
  let g = cache.get(kind);
  if (!g) {
    g = mergeParts(BUILDERS[kind]());
    const size = g.boundingBox!.getSize(new THREE.Vector3());
    const centre = g.boundingBox!.getCenter(new THREE.Vector3());
    const k = NODE_EXTENT[kind] / Math.max(size.x, size.y, size.z);
    g.translate(-centre.x, -centre.y, -centre.z);
    g.scale(k, k, k);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    cache.set(kind, g);
  }
  return g;
}

/** Scale that makes the shared click box (MODEL_EXTENT across) enclose a kind's model. */
export function nodeHitScale(nodeType: string): number {
  return NODE_EXTENT[nodeKind(nodeType)] / MODEL_EXTENT;
}
