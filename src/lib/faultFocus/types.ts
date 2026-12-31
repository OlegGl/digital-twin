/**
 * Fault focus — the contract between the pure core (`compute.ts`), the URL
 * (`url.ts`) and the 3D view (`src/components/scene/fault`).
 *
 * "Fault focus" answers one question for one problem: what, of everything in
 * the building, is relevant to it — and how do we know. Everything else is
 * context and is not drawn.
 */
import type { SensorType } from '@/types';
import type { FaultType, Severity } from '@/lib/monitoring/types';

/** Which way to follow the drawing from a piece of equipment. */
export type FocusTrace = 'both' | 'feeds' | 'fedby';

/** What the view is focused on. Mirrored in the address (see `url.ts`). */
export type FocusSubject =
  | { kind: 'alert'; id: string }
  /** An early warning; `id` is the sensor id. */
  | { kind: 'warning'; id: string }
  | { kind: 'incident'; id: string }
  /** One monitored point, in alarm or not (`id` is the sensor id): the point, its equipment, related points. */
  | { kind: 'point'; id: string }
  /** A piece of equipment (system node id) — no fault needed. */
  | { kind: 'node'; id: string; trace: FocusTrace };

/**
 * The part an element plays in the problem.
 *  - cause:      where the fault is, or the equipment that most probably causes it;
 *  - subject:    the equipment being traced (no fault);
 *  - affected:   in alarm, or named as impacted;
 *  - upstream:   feeds the cause ("fed by");
 *  - downstream: depends on the cause ("feeds");
 *  - evidence:   a point worth reading beside the fault.
 * Anything without a role is context and is hidden in fault focus.
 */
export type FocusRole = 'cause' | 'subject' | 'affected' | 'upstream' | 'downstream' | 'evidence';
export const FOCUS_ROLES: readonly FocusRole[] = ['cause', 'subject', 'affected', 'downstream', 'upstream', 'evidence'];

/**
 * How we know.
 *  - measured: a reading says so;
 *  - drawing:  a pipe / feeder in the twin's drawing says so;
 *  - inferred: matched by name, floor and system — NOT in the drawing;
 *  - incident: a person (or the incident) named it.
 */
export type FocusBasis = 'measured' | 'drawing' | 'inferred' | 'incident';

export interface FocusPosition {
  x: number;
  y: number;
  z: number;
}

/** One point where a fault was detected or predicted. */
export interface FocusFault {
  sensorId: string;
  faultType?: FaultType;
  severity?: Severity;
  alertId?: string;
}

export interface FocusInput {
  subject: FocusSubject;
  /** Plain-word title; a default is made when absent. */
  title?: string;
  /** Faulty points, the primary one first. */
  faults?: FocusFault[];
  /** Equipment the subject names: the traced node, or an incident's affected equipment. */
  nodeIds?: string[];
  /** Live status of points that are not normal (from GET /api/alerts). Optional. */
  sensorStatus?: Record<string, 'warning' | 'alert'>;
  /** Points with an early warning (off their expected value). Optional. */
  offExpectedSensorIds?: string[];
}

export interface FocusSensor {
  id: string;
  name: string;
  type: SensorType;
  unit: string;
  floorId: string;
  floorName: string;
  structureId: string | null;
  structureName: string | null;
  position: FocusPosition;
  role: FocusRole;
  basis: FocusBasis;
  /** One short sentence: why it is in the set. */
  reason: string;
  /** Live status when known ('normal' when the status map was given and the point is not in it). */
  status: 'alert' | 'warning' | 'normal' | 'unknown';
  severity: Severity | null;
  alertId: string | null;
}

export interface FocusNode {
  id: string;
  name: string;
  systemType: SensorType;
  nodeType: string;
  floorId: string | null;
  floorName: string | null;
  structureId: string | null;
  structureName: string | null;
  position: FocusPosition;
  role: FocusRole;
  basis: FocusBasis;
  reason: string;
  /** Pipes between this node and the cause / subject (0 for those). */
  depth: number;
}

/** A drawn pipe / feeder between two relevant nodes. Flow is from → to. */
export interface FocusLink {
  id: string;
  from: string;
  to: string;
  systemType: SensorType;
  role: 'upstream' | 'downstream';
  label: string | null;
  waypoints: [number, number, number][];
}

/** A point tied to a piece of equipment by rule — never a drawn connection. */
export interface FocusTie {
  sensorId: string;
  nodeId: string;
  /** served-by: the equipment conditions the point's space; fed-by: it feeds the point; controls: the point controls it; measures: the point sits on it. */
  relation: 'served-by' | 'fed-by' | 'controls' | 'measures';
  basis: 'inferred';
  reason: string;
}

export interface FocusFloor {
  id: string;
  name: string;
  structureId: string | null;
  /** Holds a cause, the traced equipment or something affected (highlighted in the scene). */
  core: boolean;
}

export interface FocusStep {
  kind: 'sensor' | 'node';
  id: string;
  role: FocusRole;
}

export interface FaultFocus {
  subject: FocusSubject;
  /** False when nothing in the building matches the subject. */
  found: boolean;
  title: string;
  /** What every "feeds / fed by" statement rests on. */
  basis: string;
  sensors: FocusSensor[];
  nodes: FocusNode[];
  links: FocusLink[];
  ties: FocusTie[];
  floors: FocusFloor[];
  structures: Array<{ id: string; name: string }>;
  /** MEP systems with a relevant node, and the types of the relevant points. */
  systems: SensorType[];
  /** The core of the problem sits on at most three floors of one structure. */
  confined: boolean;
  counts: Record<FocusRole, number>;
  /** Everything with a role: points + equipment. */
  relevantCount: number;
  /** Camera order: cause → affected → what depends on it → what feeds it → evidence. */
  steps: FocusStep[];
  /** The point whose trend is shown first. */
  primarySensorId: string | null;
  /** The equipment "what if this fails" is asked about. */
  primaryNodeId: string | null;
  /** What this answer cannot tell — shown to the reader. */
  limits: string[];
  /** Ids that were asked for and are not in the building. */
  unknown: string[];
}
