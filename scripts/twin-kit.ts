// Shared by the building generators (scripts/generate-*.ts): plane geometry in feet,
// deterministic sensor placement, id parts, and the writer that keeps
// public/buildings/*.json diffable.

import * as fs from 'fs';
import * as path from 'path';
import { SensorType } from '../src/types';
import type { BuildingConfig } from '../src/lib/buildingSchema';

export type Pt = [number, number];

// ─── Geometry helpers ────────────────────────────────────────────────────────
export function area(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export function centroid(poly: Pt[]): Pt {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const f = x1 * y2 - x2 * y1;
    a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  return [cx / (3 * a), cy / (3 * a)];
}

export function inside(p: Pt, poly: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export function distToEdges(p: Pt, poly: Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy)));
  }
  return best;
}

export function scaleAbout(poly: Pt[], s: number, c: Pt = centroid(poly)): Pt[] {
  return poly.map(([x, y]) => [c[0] + (x - c[0]) * s, c[1] + (y - c[1]) * s]);
}

/** Circular arc from a to c passing through b, sampled into `n` segments (inclusive ends). */
export function arc(a: Pt, b: Pt, c: Pt, n: number): Pt[] {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const sq = (p: Pt) => p[0] * p[0] + p[1] * p[1];
  const ux = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d;
  const uy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
  const rad = Math.hypot(a[0] - ux, a[1] - uy);
  const ang = (p: Pt) => Math.atan2(p[1] - uy, p[0] - ux);
  const a0 = ang(a);
  const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccwToB = norm(ang(b) - a0);
  const ccwToC = norm(ang(c) - a0);
  const sweep = ccwToB < ccwToC ? ccwToC : ccwToC - 2 * Math.PI;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = a0 + (sweep * i) / n;
    return [ux + rad * Math.cos(t), uy + rad * Math.sin(t)] as Pt;
  });
}

/** k well-spread interior points (deterministic farthest-point sampling on a grid). */
export function spread(poly: Pt[], k: number, margin = 9): Pt[] {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const cands: Pt[] = [];
  let m = margin;
  while (cands.length < k * 3 && m >= 2) {
    cands.length = 0;
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 6) {
      for (let y = Math.min(...ys); y <= Math.max(...ys); y += 6) {
        const p: Pt = [x, y];
        if (inside(p, poly) && distToEdges(p, poly) >= m) cands.push(p);
      }
    }
    m -= 2;
  }
  if (cands.length === 0) return Array.from({ length: k }, () => centroid(poly));
  const c = centroid(poly);
  const picked: Pt[] = [];
  let first = cands[0];
  for (const p of cands) if (Math.hypot(p[0] - c[0], p[1] - c[1]) < Math.hypot(first[0] - c[0], first[1] - c[1])) first = p;
  picked.push(first);
  while (picked.length < k) {
    let best = cands[0], bestD = -1;
    for (const p of cands) {
      const dmin = Math.min(...picked.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])));
      if (dmin > bestD) { bestD = dmin; best = p; }
    }
    picked.push(best);
  }
  return picked;
}

/** Buffer a polyline into one quad per segment (for streets). */
export function strip(line: Pt[], width: number): Pt[][] {
  const quads: Pt[][] = [];
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i];
    const [bx, by] = line[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const nx = (-(by - ay) / len) * (width / 2);
    const ny = ((bx - ax) / len) * (width / 2);
    quads.push([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]);
  }
  return quads;
}

export const SHORT: Record<SensorType, string> = {
  [SensorType.HVAC]: 'hvac', [SensorType.ELECTRICAL]: 'elec', [SensorType.FIRE]: 'fire', [SensorType.WATER]: 'water',
  [SensorType.ELEVATOR]: 'elev', [SensorType.SECURITY]: 'sec', [SensorType.LIGHTING]: 'light', [SensorType.GAS]: 'gas',
};

export function floorCode(n: number): string {
  return n < 0 ? `p${-n}` : `f${n}`;
}

// ─── Write (one object per line keeps the file diffable and small) ───────────
export function fmt(v: unknown, depth = 0): string {
  const pad = '  '.repeat(depth);
  if (Array.isArray(v)) {
    const flat = JSON.stringify(v);
    if (flat.length <= 220 || v.every((x) => typeof x !== 'object' || x === null)) return flat;
    return `[\n${v.map((x) => `${pad}  ${fmt(x, depth + 1)}`).join(',\n')}\n${pad}]`;
  }
  if (v && typeof v === 'object') {
    const flat = JSON.stringify(v);
    if (flat.length <= 420) return flat;
    return `{\n${Object.entries(v).map(([k, x]) => `${pad}  ${JSON.stringify(k)}: ${fmt(x, depth + 1)}`).join(',\n')}\n${pad}}`;
  }
  return JSON.stringify(v);
}

/** Writes public/buildings/<id>.json and keeps public/buildings/index.json in step. */
export function writeBuilding(config: BuildingConfig): void {
  const outDir = path.resolve(__dirname, '../public/buildings');
  fs.writeFileSync(path.join(outDir, `${config.id}.json`), fmt(config) + '\n');

  const indexPath = path.join(outDir, 'index.json');
  const index: { id: string; name: string; address: string; type: string }[] = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
  const entry = { id: config.id, name: config.name, address: config.address, type: config.type };
  const next = [...index.filter((b) => b.id !== config.id), entry].sort((a, b) => a.name.localeCompare(b.name));
  fs.writeFileSync(indexPath, JSON.stringify(next, null, 2) + '\n');
}
