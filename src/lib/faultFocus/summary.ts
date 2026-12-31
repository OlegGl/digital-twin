/**
 * "What is affected", in plain words and short: one line per role, names when
 * there are few, counts when there are many. Pure.
 */
import type { FaultFocus, FocusBasis, FocusRole } from './types';

export interface SummaryLine {
  role: FocusRole;
  /** "Cause", "Affected", "Feeds", "Fed by", "Evidence". */
  label: string;
  text: string;
  count: number;
  /** How the line is known; 'mixed' when its items differ. */
  basis: FocusBasis | 'mixed';
}

export const ROLE_LABEL: Record<FocusRole, string> = {
  cause: 'Cause',
  subject: 'Tracing',
  affected: 'Affected',
  downstream: 'Feeds',
  upstream: 'Fed by',
  evidence: 'Evidence',
};

/** The longer wording, for the on-screen key and tooltips. */
export const ROLE_MEANING: Record<FocusRole, string> = {
  cause: 'Where the fault is, or its probable cause',
  subject: 'The equipment being traced',
  affected: 'In alarm, or named as affected',
  downstream: 'Depends on it (it feeds these)',
  upstream: 'Feeds it (upstream)',
  evidence: 'Worth reading beside the fault',
};

export const BASIS_LABEL: Record<FocusBasis, string> = {
  measured: 'measured',
  drawing: 'per the twin’s drawing',
  inferred: 'inferred by name and floor',
  incident: 'named on the incident',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const MAX_NAMES = 2;

/** "Arte Residences L7–L9" for consecutive levels of one structure; otherwise the names, or a count. */
export function floorSpan(names: string[]): string {
  const unique = [...new Set(names)];
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0];
  const parsed = unique.map((n) => /^(.*?)\bL(\d+)\b/.exec(n));
  if (parsed.every((m): m is RegExpExecArray => !!m) && new Set(parsed.map((m) => m[1])).size === 1) {
    const levels = parsed.map((m) => Number(m[2])).sort((a, b) => a - b);
    const prefix = parsed[0][1].trim();
    const contiguous = levels.every((l, i) => i === 0 || l === levels[i - 1] + 1);
    return contiguous ? `${prefix} L${levels[0]}–L${levels[levels.length - 1]}` : `${prefix} ${levels.map((l) => `L${l}`).join(', ')}`;
  }
  return unique.length <= 2 ? unique.join(' and ') : plural(unique.length, 'floor');
}

/** The lines of the panel's "What is affected" block, strongest role first; roles with nothing are left out. */
export function summariseFocus(focus: FaultFocus): SummaryLine[] {
  const lines: SummaryLine[] = [];
  const roles: FocusRole[] = ['cause', 'subject', 'affected', 'downstream', 'upstream', 'evidence'];
  for (const role of roles) {
    const nodes = focus.nodes.filter((n) => n.role === role);
    const sensors = focus.sensors.filter((s) => s.role === role);
    const count = nodes.length + sensors.length;
    if (count === 0) continue;
    const bases = new Set<FocusBasis>([...nodes.map((n) => n.basis), ...sensors.map((s) => s.basis)]);
    const basis = bases.size === 1 ? [...bases][0] : 'mixed';
    // Equipment is named before points; within a role the core already put the nearest first.
    const names = [...nodes.map((n) => n.name), ...sensors.map((s) => s.name)];
    let text: string;
    if (count <= MAX_NAMES) {
      text = names.join(' · ');
    } else if (role === 'affected' || role === 'evidence') {
      const floors = new Set(sensors.map((s) => s.floorId).concat(nodes.map((n) => n.floorId ?? '')).filter(Boolean));
      const what = nodes.length === 0 ? plural(count, 'point') : sensors.length === 0 ? plural(count, 'item') : `${plural(sensors.length, 'point')} and ${plural(nodes.length, 'item')}`;
      text = `${what} on ${plural(floors.size, 'floor')}`;
    } else {
      const span = role === 'downstream' ? floorSpan(nodes.map((n) => n.floorName).filter((n): n is string => !!n)) : '';
      const lead = role === 'upstream' ? `nearest ${names[0]}` : names[0];
      text = `${plural(count, 'item')} — ${lead}${count > 1 ? ` and ${count - 1} more` : ''}${span && !/floor/.test(span) && span.length < 40 ? ` (${span})` : ''}`;
    }
    lines.push({ role, label: ROLE_LABEL[role], text, count, basis });
  }
  return lines;
}

/** One sentence for a screen reader / the chip's title: "Cause: … Affected: … Fed by: …". */
export function focusSentence(focus: FaultFocus): string {
  return summariseFocus(focus)
    .map((l) => `${l.label}: ${l.text}`)
    .join(' · ');
}
