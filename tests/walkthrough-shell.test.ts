/**
 * Walk-through fixes that are pure text: the one fault-focus vocabulary, and
 * the plain-language line for a saving range whose low end is negative.
 */
import { describe, expect, it } from 'vitest';
import { formatCompactMoney, plainSavingRange } from '@/components/costing/format';
import { FOCUS_ROLES, ROLE_LABEL, ROLE_MEANING, TRACE_ACTION_LABEL, menuActions, roleAndName, traceTitle } from '@/lib/faultFocus';
import * as summary from '@/lib/faultFocus/summary';
import * as text from '@/lib/faultFocus/text';

describe('fault focus vocabulary', () => {
  it('names every role once: Cause, Affected, Fed by (upstream), Feeds (downstream), Evidence', () => {
    expect(ROLE_LABEL).toEqual({ cause: 'Cause', subject: 'Tracing', affected: 'Affected', downstream: 'Feeds', upstream: 'Fed by', evidence: 'Evidence' });
    for (const role of FOCUS_ROLES) expect(ROLE_MEANING[role].startsWith(`${ROLE_LABEL[role]} — `), role).toBe(true);
    expect(ROLE_MEANING.upstream).toBe('Fed by — what supplies this (upstream)');
    expect(ROLE_MEANING.downstream).toBe('Feeds — what this supplies (downstream)');
  });

  it('has no second wording anywhere in the vocabulary ("Feeds it", "Depends on it")', () => {
    const all = [...Object.values(ROLE_LABEL), ...Object.values(ROLE_MEANING), ...Object.values(TRACE_ACTION_LABEL)].join(' | ');
    expect(all).not.toMatch(/Depends on it|Feeds it\b/);
  });

  it('is defined in one place: the summary re-uses the labels of text.ts', () => {
    expect('ROLE_LABEL' in summary).toBe(false);
    expect(text.ROLE_LABEL).toBe(ROLE_LABEL);
  });

  it('the context menu and the trace titles use the same words', () => {
    const can = () => true;
    const labels = menuActions({ can, item: { kind: 'node', id: 'n1' } }).map((a) => a.label);
    expect(labels).toContain(TRACE_ACTION_LABEL.feeds);
    expect(labels).toContain(TRACE_ACTION_LABEL.fedBy);
    expect(traceTitle('Main Switchboard', 'feeds')).toBe('What Main Switchboard feeds');
    expect(traceTitle('Main Switchboard', 'fedby')).toBe('What feeds Main Switchboard');
    expect(roleAndName('upstream', 'Gas Meter Room')).toBe('Fed by: Gas Meter Room');
  });
});

describe('a saving range that starts negative', () => {
  it('is explained in plain words, with the same figures', () => {
    const m = { low: -27_000, expected: 6_400, high: 111_000 };
    expect(formatCompactMoney(m)).toBe('−$27k – $111k (expected $6.4k)');
    expect(plainSavingRange(m)).toBe('Acting now could cost up to $27k more than waiting, or save up to $111k; expected saving $6.4k.');
  });

  it('says so when even the expected value is a cost, and when the whole range is', () => {
    expect(plainSavingRange({ low: -5_000, expected: -400, high: 2_000 })).toBe('Acting now could cost up to $5k more than waiting, or save up to $2k; expected extra cost $400.');
    expect(plainSavingRange({ low: -5_000, expected: -3_000, high: -1_000 })).toBe('Acting now is estimated to cost $1k – $5k more than waiting; expected extra cost $3k.');
  });

  it('adds nothing to a range that is not negative', () => {
    expect(plainSavingRange({ low: 0, expected: 10, high: 20 })).toBeNull();
    expect(plainSavingRange({ low: 1_200, expected: 2_100, high: 3_400 })).toBeNull();
    expect(plainSavingRange({ low: -0.0001, expected: 10, high: 20 })).toBeNull();
  });
});
