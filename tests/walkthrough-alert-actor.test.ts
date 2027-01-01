/**
 * Walk-through finding 4: the "Your name" box of an alert action defaults to
 * the signed-in user's display name (not the word "Operator"); a name the
 * person typed still wins; and the acting user's id is stored beside the
 * typed name on the alert action.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_OPERATOR, operatorName } from '@/lib/monitoring/client';
import { getScenario, startScenario } from '@/lib/monitoring/scenarios';
import { DAY0, HOUR, MIN, floorOnly, westlake } from './helpers';
import { harness } from './service-harness';

const TECH = { id: 'user-demo-technician', name: 'Demo technician' };
const ADMIN = { id: 'user-demo-admin', name: 'Demo admin' };

describe('the "Your name" default', () => {
  it('nothing remembered: the signed-in user\'s display name, in the box and on the action', () => {
    expect(operatorName(null, null, TECH)).toEqual({ value: 'Demo technician', actor: 'Demo technician' });
  });

  it('a name the person typed (and that is remembered) wins', () => {
    expect(operatorName('Dana Ruiz', TECH.id, TECH)).toEqual({ value: 'Dana Ruiz', actor: 'Dana Ruiz' });
    // Remembered before owners were recorded: kept, as it always was.
    expect(operatorName('Dana Ruiz', null, TECH)).toEqual({ value: 'Dana Ruiz', actor: 'Dana Ruiz' });
  });

  it('a name remembered for another signed-in user is not offered to the next one', () => {
    expect(operatorName('Dana Ruiz', ADMIN.id, TECH)).toEqual({ value: 'Demo technician', actor: 'Demo technician' });
  });

  it('a cleared box stays empty while typing, and the action falls back to the user\'s name', () => {
    expect(operatorName('', TECH.id, TECH)).toEqual({ value: '', actor: 'Demo technician' });
    expect(operatorName('   ', TECH.id, TECH).actor).toBe('Demo technician');
  });

  it('nobody known (session still loading, or none): the remembered name, else "Operator" on the action and an empty box', () => {
    expect(operatorName(null, null, null)).toEqual({ value: '', actor: DEFAULT_OPERATOR });
    expect(operatorName('Dana Ruiz', ADMIN.id, null)).toEqual({ value: 'Dana Ruiz', actor: 'Dana Ruiz' });
  });
});

describe('the acting user is stored beside the typed name', () => {
  const scenario = getScenario('power-loss');
  const small = floorOnly(westlake, scenario.sensorId);
  const now = DAY0 + 14 * HOUR + 2 * MIN;
  const sim = startScenario({}, 'power-loss', now - MIN);

  it('applyAction keeps the user id on the stored action; the API\'s action shape is unchanged', async () => {
    const h = harness(small);
    const [alert] = await h.open(sim, now);
    h.state.now = now;
    const result = await h.service.applyAction(
      { buildingId: small.id, alertId: alert.id, action: 'acknowledge', actor: 'Typed Name' },
      sim, now, [], { userId: TECH.id },
    );
    expect(result.status).toBe('ok');
    const stored = h.store.actions.find((a) => a.action === 'acknowledge');
    expect(stored).toMatchObject({ actor: 'Typed Name', actorUserId: TECH.id });
    if (result.status !== 'ok') throw new Error('unreachable');
    // What the browser gets is still { id, alertId, action, actor, createdAt } — no internal id.
    expect(Object.keys(result.alert.actions[0]).sort()).toEqual(['action', 'actor', 'alertId', 'createdAt', 'id']);
    expect(result.alert.actions[0].actor).toBe('Typed Name');
  });

  it('without a session (a script, the system) nothing is stored as the user', async () => {
    const h = harness(small);
    const [alert] = await h.open(sim, now);
    await h.act(sim, now, alert.id, 'acknowledge');
    expect(h.store.actions[0]).not.toHaveProperty('actorUserId');
  });

});
