/**
 * Incident grouping on the real 2200 Westlake configuration: which alarms are
 * one problem, which one is the probable cause, and why.
 */
import { describe, expect, it } from 'vitest';
import { groupAlerts, incidentIdFor, indexDrawing, type GroupableAlert } from '@/lib/incidents/grouping';
import { SCENARIOS, startScenario } from '@/lib/monitoring/scenarios';
import type { Alert, ScenarioId, SimulationState } from '@/lib/monitoring/types';
import { SensorType } from '@/types';
import { MIN, evaluate, findSensor, westlake } from './helpers';

const T0 = Date.UTC(2026, 5, 10, 18, 0, 0);
const AT = T0 + 5 * MIN;

const run = (...ids: ScenarioId[]): SimulationState => ids.reduce((state, id) => startScenario(state, id, T0), {} as SimulationState);
const present = (alerts: Alert[]) => alerts.filter((a) => a.condition === 'active');

/** An alarm that is not one of the ten scenarios, on a real point of the building. */
function synthetic(sensorId: string, faultType: Alert['faultType'], startedAt: number, equipmentId?: string): GroupableAlert {
  const { sensor, floor } = findSensor(westlake, sensorId)!;
  return {
    id: `${faultType}:${sensorId}:${new Date(startedAt).toISOString()}`,
    sensorId, sensorName: sensor.name, sensorType: sensor.type as SensorType, faultType, severity: 'warning',
    floorId: floor.id, structureId: floor.structureId, startedAt: new Date(startedAt).toISOString(), title: `${sensor.name} — ${faultType}`,
    ...(equipmentId ? { equipmentId } : {}),
  };
}

describe('grouping — each scenario alone', () => {
  for (const scenario of SCENARIOS) {
    it(`${scenario.id} → exactly one incident, its alarm the probable cause`, () => {
      const alerts = present(evaluate(westlake, AT, run(scenario.id)));
      const groups = groupAlerts(westlake, alerts);
      expect(groups).toHaveLength(1);
      expect(groups[0].alertIds).toEqual(alerts.map((a) => a.id));
      const primary = alerts.find((a) => a.id === groups[0].primaryId)!;
      expect(primary.sensorId).toBe(scenario.sensorId);
      expect(primary.faultType).toBe(scenario.faultType);
      expect(groups[0].primaryReason).toBe('The only alarm in this incident.');
    });
  }
});

describe('grouping — several faults', () => {
  it('two unrelated scenarios → two incidents', () => {
    const groups = groupAlerts(westlake, present(evaluate(westlake, AT, run('power-loss', 'gas-leak'))));
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.alertIds.length)).toEqual([1, 1]);
  });

  it('two faults on the same floor but different systems stay apart (elevator + gas, hotel level 1)', () => {
    expect(groupAlerts(westlake, present(evaluate(westlake, AT, run('elevator-entrapment', 'gas-leak'))))).toHaveLength(2);
  });

  it('all ten at once → nine incidents: the chiller plant and the ballroom it feeds are one', () => {
    const alerts = present(evaluate(westlake, AT, run(...SCENARIOS.map((s) => s.id))));
    expect(alerts).toHaveLength(10);
    const groups = groupAlerts(westlake, alerts);
    expect(groups).toHaveLength(9);
    const plant = groups.find((g) => g.alertIds.length === 2)!;
    const primary = alerts.find((a) => a.id === plant.primaryId)!;
    expect(primary.faultType).toBe('chiller-degradation');
    expect(plant.primaryReason).toContain('Chiller Plant CH-1/2 is upstream of another alarm');
    expect(plant.primaryReason).toContain('Chiller Plant CH-1/2 feeds AHU-2 Rainier Ballroom');
    expect(plant.primaryReason).toContain('per the twin’s drawing');
  });

  it('the order of the alarms does not matter', () => {
    const alerts = present(evaluate(westlake, AT, run(...SCENARIOS.map((s) => s.id))));
    const a = groupAlerts(westlake, alerts);
    const b = groupAlerts(westlake, [...alerts].reverse());
    expect(b).toEqual(a);
  });
});

describe('grouping — power loss and what hangs off the panel (per the drawing)', () => {
  const power = present(evaluate(westlake, AT, run('power-loss')))[0];
  const started = Date.parse(power.startedAt);
  const index = indexDrawing(westlake);

  it('the drawing: the Azur house panel alarm points at Azur Main Distribution, which serves levels 1, 6 and the roof', () => {
    expect(power.relatedNodeIds[0]).toBe('w22-elec-azur-r1');
    expect([...index.servedFloors('w22-elec-azur-r1')].sort()).toEqual(['w22-f301', 'w22-f306', 'w22-f313']);
    const names = [...index.downstream('w22-elec-azur-r1').keys()].map((id) => index.graph.nodes.get(id)!.name).sort();
    expect(names).toEqual(['Azur Main Distribution', 'Azur Riser — Level 6', 'Azur Roof Mechanical Panel']);
  });

  it('sensors that go offline on a floor the panel serves join the power loss, which is named as the cause', () => {
    const offline = [
      synthetic('w22-rtl-f301-fire-1', 'sensor-offline', started + 5 * MIN),
      synthetic('w22-rtl-f301-water-1', 'sensor-offline', started + 10 * MIN),
    ];
    const groups = groupAlerts(westlake, [...offline, power]);
    expect(groups).toHaveLength(1);
    expect(groups[0].primaryId).toBe(power.id);
    expect(groups[0].links.map((l) => l.causeId)).toEqual([power.id, power.id]);
    expect(groups[0].primaryReason).toContain('Azur Main Distribution is upstream of 2 other alarms');
    expect(groups[0].primaryReason).toContain('stopped reporting on a floor Azur Main Distribution serves');
  });

  it('a downstream panel alarm joins too, by the pipes of the drawing', () => {
    const roofSensor = westlake.floors.find((f) => f.id === 'w22-f313')!.sensors.find((s) => s.type === 'ELECTRICAL');
    expect(roofSensor, 'the roof level has an electrical point').toBeTruthy();
    const roofPanel = [...index.graph.nodes.values()].find((n) => n.name === 'Azur Roof Mechanical Panel')!;
    const downstream = synthetic(roofSensor!.id, 'power-loss', started + 5 * MIN, roofPanel.id);
    const groups = groupAlerts(westlake, [downstream, power]);
    expect(groups).toHaveLength(1);
    expect(groups[0].primaryId).toBe(power.id);
    expect(groups[0].primaryReason).toContain('Azur Main Distribution feeds Azur Roof Mechanical Panel');
  });

  it('a sensor offline elsewhere is not blamed on the panel (the scenario pair: Azur power loss + garage sensor offline)', () => {
    const groups = groupAlerts(westlake, present(evaluate(westlake, AT, run('power-loss', 'sensor-offline'))));
    expect(groups).toHaveLength(2);
  });

  it('a sensor that went offline long before the power loss is not its effect', () => {
    const earlier = synthetic('w22-rtl-f301-fire-1', 'sensor-offline', started - 3 * 60 * MIN);
    expect(groupAlerts(westlake, [earlier, power])).toHaveLength(2);
  });

  it('what the drawing cannot support: floors between the drawn nodes are unknown to it', () => {
    // Level 4 of Azur is fed by the same riser in reality, but the riser is drawn on level 6 only.
    const level4 = westlake.floors.find((f) => f.id === 'w22-f304')!;
    const point = level4.sensors.find((s) => s.type !== 'ELECTRICAL')!;
    expect(groupAlerts(westlake, [synthetic(point.id, 'sensor-offline', started + 5 * MIN), power])).toHaveLength(2);
  });
});

describe('grouping — same point, same equipment, same system', () => {
  const t = T0;
  it('two alarms on one point are one incident', () => {
    const a = synthetic('w22-wfm-f1-hvac-9', 'refrigeration-loss', t, 'w22-hvac-wf-rack');
    const b = synthetic('w22-wfm-f1-hvac-9', 'sensor-offline', t + 120 * MIN, 'w22-hvac-wf-rack');
    expect(groupAlerts(westlake, [a, b])).toHaveLength(1);
  });
  it('two alarms on the same piece of equipment are one incident, hours apart', () => {
    const a = synthetic('w22-wfm-f1-hvac-9', 'refrigeration-loss', t, 'w22-hvac-wf-rack');
    const b = synthetic('w22-wfm-f1-hvac-10', 'refrigeration-loss', t + 180 * MIN, 'w22-hvac-wf-rack');
    const groups = groupAlerts(westlake, [a, b]);
    expect(groups).toHaveLength(1);
    expect(groups[0].primaryId).toBe(a.id);
    expect(groups[0].primaryReason).toMatch(/^The earliest of 2 related alarms/);
  });
  it('same structure and system: together within 30 minutes, apart beyond', () => {
    const a = synthetic('w22-res-f309-water-1', 'water-leak', t);
    const near = synthetic('w22-res-f308-water-1', 'water-leak', t + 20 * MIN);
    const late = synthetic('w22-res-f310-water-1', 'water-leak', t + 90 * MIN);
    expect(groupAlerts(westlake, [a, near])).toHaveLength(1);
    expect(groupAlerts(westlake, [a, late])).toHaveLength(2);
  });
  it('the most severe alarm is the probable cause when the drawing shows no cause', () => {
    const a = synthetic('w22-res-f309-water-1', 'water-leak', t);
    const b = { ...synthetic('w22-res-f308-water-1', 'water-leak', t + 10 * MIN), severity: 'critical' as const };
    const [g] = groupAlerts(westlake, [a, b]);
    expect(g.primaryId).toBe(b.id);
    expect(g.primaryReason).toMatch(/^The most severe of 2 related alarms/);
  });
});

describe('incident ids', () => {
  it('are stable, and differ by tenant, building, scope and seed alarm', () => {
    const id = incidentIdFor('t', 'b', '', 'a');
    expect(id).toBe(incidentIdFor('t', 'b', '', 'a'));
    expect(id).toMatch(/^inc-[0-9a-f]{16}$/);
    expect(new Set([id, incidentIdFor('t2', 'b', '', 'a'), incidentIdFor('t', 'b2', '', 'a'), incidentIdFor('t', 'b', 'run', 'a'), incidentIdFor('t', 'b', '', 'a2')]).size).toBe(5);
  });
});
