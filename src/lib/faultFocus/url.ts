/**
 * Fault focus in the address, so any screen can deep-link into the 3D view:
 *
 *   /?alert=<alertId>                      an alert
 *   /?warning=<sensorId>                   an early warning
 *   /?incident=<incidentId>                an incident (team C)
 *   /?node=<nodeId>&focus=1[&trace=feeds|fedby]   a piece of equipment, no fault needed
 *   /?sensor=<sensorId>&focus=1            one point and what it hangs off
 *
 * `?sensor=`, `?structure=` and `?floor=` without `focus=1` keep their meaning
 * (select a point / open a structure) and are not touched here.
 */
import type { FocusSubject, FocusTrace } from './types';

interface Params {
  get(name: string): string | null;
}

const TRACES: readonly FocusTrace[] = ['both', 'feeds', 'fedby'];
const on = (v: string | null) => v === '1' || v === 'true';

/** The focus subject an address asks for, or null. An incident wins over an alert, an alert over a warning. */
export function parseFocus(params: Params): FocusSubject | null {
  const incident = params.get('incident')?.trim();
  if (incident) return { kind: 'incident', id: incident };
  const alert = params.get('alert')?.trim();
  if (alert) return { kind: 'alert', id: alert };
  const warning = params.get('warning')?.trim();
  if (warning) return { kind: 'warning', id: warning };
  if (!on(params.get('focus'))) return null;
  const node = params.get('node')?.trim();
  if (node) {
    const raw = params.get('trace');
    const trace = TRACES.find((t) => t === raw) ?? 'both';
    return { kind: 'node', id: node, trace };
  }
  const sensor = params.get('sensor')?.trim();
  if (sensor) return { kind: 'point', id: sensor };
  return null;
}

/** The keys fault focus owns. `sensor` is shared with the point selection and only read. */
export const FOCUS_PARAMS = ['alert', 'warning', 'incident', 'node', 'focus', 'trace'] as const;

/** Sets (or, with null, removes) the focus in a set of search parameters. Other parameters are left alone. */
export function applyFocus(params: URLSearchParams, subject: FocusSubject | null): URLSearchParams {
  for (const key of FOCUS_PARAMS) params.delete(key);
  if (!subject) return params;
  switch (subject.kind) {
    case 'alert':
      params.set('alert', subject.id);
      break;
    case 'warning':
      params.set('warning', subject.id);
      break;
    case 'incident':
      params.set('incident', subject.id);
      break;
    case 'node':
      params.set('node', subject.id);
      params.set('focus', '1');
      if (subject.trace !== 'both') params.set('trace', subject.trace);
      break;
    case 'point':
      params.set('sensor', subject.id);
      params.set('focus', '1');
      break;
  }
  return params;
}

/** A link into fault focus, e.g. `/?alert=hvac-zone-temp%3A…`. */
export function focusHref(subject: FocusSubject): string {
  return `/?${applyFocus(new URLSearchParams(), subject).toString()}`;
}

export const alertFocusHref = (alertId: string) => focusHref({ kind: 'alert', id: alertId });
export const warningFocusHref = (sensorId: string) => focusHref({ kind: 'warning', id: sensorId });
export const incidentFocusHref = (incidentId: string) => focusHref({ kind: 'incident', id: incidentId });
export const nodeFocusHref = (nodeId: string, trace: FocusTrace = 'both') => focusHref({ kind: 'node', id: nodeId, trace });

/** Stable text for one subject: equal subjects give equal keys. */
export function focusKey(subject: FocusSubject | null): string {
  if (!subject) return '';
  return subject.kind === 'node' ? `node:${subject.id}:${subject.trace}` : `${subject.kind}:${subject.id}`;
}
