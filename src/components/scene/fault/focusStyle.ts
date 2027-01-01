/**
 * How a role looks in the scene and in the panel. Every role differs in SHAPE
 * and LINE STYLE as well as colour, so the picture still reads without colour.
 *
 * Colour rules of the house: red / amber are status (a cause or an affected
 * point carries the severity's colour, always with its shape and text); violet
 * is the test-data mark only — so the structural roles use sky and white.
 */
import type { FaultFocus, FocusNode, FocusRole, FocusSensor } from '@/lib/faultFocus';
import type { Severity } from '@/lib/monitoring/types';

export const SEVERITY_HEX: Record<Severity, string> = { critical: '#ef4444', warning: '#f59e0b', info: '#38bdf8' };

export interface RoleStyle {
  /** Text glyph with the same silhouette as the 3D mark. */
  glyph: string;
  /** Colour when the role has no status to show. */
  hex: string;
  /** Size of the 3D mark in scene units (feet), before the distance scale. */
  size: number;
  shape: 'diamond' | 'cube' | 'sphere' | 'ring' | 'frame';
}

export const ROLE_STYLE: Record<FocusRole, RoleStyle> = {
  cause: { glyph: '◆', hex: '#ef4444', size: 7.5, shape: 'diamond' },
  subject: { glyph: '◆', hex: '#ffffff', size: 7.5, shape: 'diamond' },
  affected: { glyph: '■', hex: '#f59e0b', size: 6, shape: 'cube' },
  upstream: { glyph: '●', hex: '#38bdf8', size: 3.6, shape: 'sphere' },
  downstream: { glyph: '○', hex: '#e5e7eb', size: 4.2, shape: 'ring' },
  evidence: { glyph: '▫', hex: '#94a3b8', size: 3.4, shape: 'frame' },
};

/** Links: what feeds the cause is dashed sky; what depends on it is solid white. Both carry flow arrows. */
export const LINK_STYLE = {
  upstream: { hex: '#38bdf8', width: 3, dashed: true },
  downstream: { hex: '#e5e7eb', width: 3, dashed: false },
  tie: { hex: '#94a3b8', width: 1.2, dashed: true },
} as const;

export type FocusItem =
  | { kind: 'sensor'; id: string; sensor: FocusSensor }
  | { kind: 'node'; id: string; node: FocusNode };

export interface ItemRef {
  kind: 'sensor' | 'node';
  id: string;
}

export const itemKey = (i: ItemRef) => `${i.kind}:${i.id}`;

/** The colour of one element: status where there is one, otherwise the role's own. */
export function itemColour(item: FocusItem, severity: Severity | null): string {
  const role = item.kind === 'sensor' ? item.sensor.role : item.node.role;
  if (item.kind === 'sensor' && (role === 'cause' || role === 'affected')) {
    if (item.sensor.status === 'alert') return SEVERITY_HEX.critical;
    if (item.sensor.status === 'warning') return SEVERITY_HEX.warning;
    return item.sensor.severity ? SEVERITY_HEX[item.sensor.severity] : severity ? SEVERITY_HEX[severity] : ROLE_STYLE[role].hex;
  }
  if (role === 'cause' || role === 'affected') return severity ? SEVERITY_HEX[severity] : ROLE_STYLE[role].hex;
  return ROLE_STYLE[role].hex;
}

export function focusItems(focus: FaultFocus): FocusItem[] {
  const byKey = new Map<string, FocusItem>();
  for (const sensor of focus.sensors) byKey.set(`sensor:${sensor.id}`, { kind: 'sensor', id: sensor.id, sensor });
  for (const node of focus.nodes) byKey.set(`node:${node.id}`, { kind: 'node', id: node.id, node });
  // In camera order, which is also the order of importance.
  return focus.steps.map((s) => byKey.get(`${s.kind}:${s.id}`)).filter((i): i is FocusItem => !!i);
}

export const itemPosition = (i: FocusItem) => (i.kind === 'sensor' ? i.sensor.position : i.node.position);
export const itemName = (i: FocusItem) => (i.kind === 'sensor' ? i.sensor.name : i.node.name);
export const itemRole = (i: FocusItem): FocusRole => (i.kind === 'sensor' ? i.sensor.role : i.node.role);

export interface FocusBounds {
  centre: [number, number, number];
  radius: number;
  /**
   * Horizontal direction (unit vector in x, z) along which the relevant set is
   * spread, or null when it is compact or mostly vertical. The camera looks
   * across it, so a chain reads from side to side instead of front to back.
   */
  axis: [number, number] | null;
  /** The set is taller than it is wide (a riser): looked at from lower down. */
  tall: boolean;
}

/** The sphere that holds everything relevant — what the camera frames — and how the set lies. */
export function focusBounds(focus: FaultFocus): FocusBounds | null {
  const pts = [...focus.sensors.filter((s) => s.role !== 'evidence').map((s) => s.position), ...focus.nodes.map((n) => n.position)];
  if (pts.length === 0) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    [p.x, p.y, p.z].forEach((v, i) => {
      min[i] = Math.min(min[i], v);
      max[i] = Math.max(max[i], v);
    });
  }
  const centre: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.max(45, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2 + 14);

  // Principal horizontal direction (2 × 2 covariance of x, z).
  const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const mz = pts.reduce((s, p) => s + p.z, 0) / pts.length;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (const p of pts) {
    sxx += (p.x - mx) ** 2;
    szz += (p.z - mz) ** 2;
    sxz += (p.x - mx) * (p.z - mz);
  }
  const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const horizontal = Math.hypot(max[0] - min[0], max[2] - min[2]);
  const vertical = max[1] - min[1];
  const axis: [number, number] | null = horizontal > 30 ? [Math.cos(angle), Math.sin(angle)] : null;
  return { centre, radius, axis, tall: vertical > horizontal * 1.2 };
}

/** Lower = labelled first. The current step always wins. */
export function labelPriority(item: FocusItem, current: ItemRef | null): number {
  if (current && current.kind === item.kind && current.id === item.id) return 0;
  const role = itemRole(item);
  const depth = item.kind === 'node' ? item.node.depth : 0;
  switch (role) {
    case 'cause':
    case 'subject':
      return 1;
    case 'affected':
      return 2;
    case 'downstream':
      return 3 + Math.min(depth, 5) * 0.1;
    case 'upstream':
      return 4 + Math.min(depth, 5) * 0.1;
    default:
      // Evidence is read in the list (and labelled when stepped to): it never takes a label from the chain.
      return Infinity;
  }
}
