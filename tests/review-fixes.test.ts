/** Regression tests for the pre-merge review of PR #1. */
import { describe, expect, it } from 'vitest';
import { AlertActionSchema } from '@/lib/monitoring/actionSchema';
import { MemoryStore } from '@/lib/monitoring/memoryStore';
import type { NewAction } from '@/lib/monitoring/store';

describe('operator actions: the name "system" is reserved', () => {
  const base = { buildingId: 'b', alertId: 'a', action: 'acknowledge' as const };
  it.each(['system', 'System', ' SYSTEM '])('rejects actor %j', (actor) => {
    expect(AlertActionSchema.safeParse({ ...base, actor }).success).toBe(false);
  });
  it('accepts other names, including ones that contain the word', () => {
    expect(AlertActionSchema.safeParse({ ...base, actor: 'Systems desk' }).success).toBe(true);
  });
});

describe('automatic re-raise is written once', () => {
  it('a second conditional reopen for the same resolve writes nothing', async () => {
    let clock = Date.parse('2026-01-01T12:00:00Z');
    const store = new MemoryStore(() => clock);
    const action = (a: NewAction['action'], actor: string): NewAction => ({
      buildingId: 'b', scope: '', alertId: 'x', action: a, actor, workflow: a === 'resolve' ? 'resolved' : 'new',
    });
    const resolved = await store.addAction(action('resolve', 'op'));
    clock += 15 * 60_000;
    const first = await store.addActionUnlessActedSince(action('reopen', 'system'), resolved.createdAt);
    clock += 1000;
    const second = await store.addActionUnlessActedSince(action('reopen', 'system'), resolved.createdAt);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(store.actions.filter((a) => a.action === 'reopen')).toHaveLength(1);
  });
});
