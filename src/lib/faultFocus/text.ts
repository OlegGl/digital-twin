/**
 * The ONE vocabulary of fault focus. Every place that names a role — the
 * on-screen key, the panel's summary and list, scene labels, the context menu,
 * tooltips and aria labels — takes its words from here. Pure.
 *
 *   Cause     where the fault is, or its probable cause
 *   Affected  in alarm, or named as affected
 *   Fed by    upstream: what supplies this
 *   Feeds     downstream: what this supplies
 *   Evidence  points worth reading beside the fault
 */
import type { FocusRole } from './types';

/** The short name of a role — the same word in the key, the panel, the list and the labels. */
export const ROLE_LABEL: Record<FocusRole, string> = {
  cause: 'Cause',
  subject: 'Tracing',
  affected: 'Affected',
  downstream: 'Feeds',
  upstream: 'Fed by',
  evidence: 'Evidence',
};

/** The longer wording, for tooltips of the on-screen key and for screen readers. */
export const ROLE_MEANING: Record<FocusRole, string> = {
  cause: 'Cause — where the fault is, or its probable cause',
  subject: 'Tracing — the equipment being traced',
  affected: 'Affected — in alarm, or named as affected',
  downstream: 'Feeds — what this supplies (downstream)',
  upstream: 'Fed by — what supplies this (upstream)',
  evidence: 'Evidence — worth reading beside the fault',
};

/** The context menu's two tracing actions, in the same words. */
export const TRACE_ACTION_LABEL = {
  feeds: 'Show what it feeds',
  feedsOfEquipment: 'Show what its equipment feeds',
  fedBy: 'Show what feeds it',
} as const;

/** The title of a trace ("Show what it feeds" / "Show what feeds it" on one piece of equipment). */
export function traceTitle(name: string, trace: 'feeds' | 'fedby' | 'both' | undefined): string {
  return trace === 'feeds' ? `What ${name} feeds` : trace === 'fedby' ? `What feeds ${name}` : `${name}: what it feeds and what feeds it`;
}

/** "Fed by: Gas Meter Room" — a role and a name, for aria labels and titles. */
export function roleAndName(role: FocusRole, name: string): string {
  return `${ROLE_LABEL[role]}: ${name}`;
}
