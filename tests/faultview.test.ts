/**
 * Fault focus — the relevant set of a problem (src/lib/faultFocus).
 *
 * Checked against the real 2200 Westlake configuration for the sensor of each
 * of the ten fault scenarios: what is the cause, what feeds it, what depends on
 * it — and what the twin's drawing cannot say, which the result must state.
 */
import { describe, expect, it } from 'vitest';
import { SCENARIOS } from '@/lib/monitoring/scenarios';
import type { ScenarioId } from '@/lib/monitoring/types';
import { PERMISSIONS, can, type Action, type Role } from '@/lib/platform';
import { DRAWING_BASIS } from '@/lib/whatif/dependencies';
import {
  FOCUS_PARAMS,
  MAX_EVIDENCE,
  alertFocusHref,
  applyFocus,
  computeFaultFocus,
  equipmentOfSensor,
  floorSpan,
  focusHref,
  focusKey,
  focusSentence,
  incidentFaults,
  incidentFocusInput,
  incidentFromAlert,
  menuActions,
  nodeFocusHref,
  panelActions,
  parseCostEstimate,
  parseFocus,
  parseIncidentResponse,
  summariseFocus,
  type FaultFocus,
  type FocusIncident,
  type FocusRole,
  type FocusSubject,
} from '@/lib/faultFocus';
import { DAY0, HOUR, evaluate, westlake } from './helpers';

const scenario = (id: ScenarioId) => SCENARIOS.find((s) => s.id === id)!;

function focusOf(id: ScenarioId, extra: { status?: Record<string, 'warning' | 'alert'> } = {}): FaultFocus {
  const s = scenario(id);
  return computeFaultFocus(westlake, {
    subject: { kind: 'alert', id: `${s.faultType}:${s.sensorId}:t` },
    faults: [{ sensorId: s.sensorId, faultType: s.faultType, severity: s.expectedSeverity }],
    sensorStatus: { [s.sensorId]: 'alert', ...(extra.status ?? {}) },
  });
}

const ids = (f: FaultFocus, role: FocusRole) => ({
  nodes: f.nodes.filter((n) => n.role === role).map((n) => n.id),
  sensors: f.sensors.filter((s) => s.role === role).map((s) => s.id),
});
const node = (f: FaultFocus, id: string) => f.nodes.find((n) => n.id === id)!;
const sensor = (f: FaultFocus, id: string) => f.sensors.find((s) => s.id === id)!;

/** What every result must satisfy, whatever the subject. */
function expectWellFormed(f: FaultFocus) {
  const nodeIds = new Set(f.nodes.map((n) => n.id));
  const sensorIds = new Set(f.sensors.map((s) => s.id));
  expect(f.relevantCount).toBe(f.nodes.length + f.sensors.length);
  expect(Object.values(f.counts).reduce((a, b) => a + b, 0)).toBe(f.relevantCount);
  // Every link joins two relevant nodes, and exists as a pipe in that direction.
  for (const l of f.links) {
    expect(nodeIds.has(l.from) && nodeIds.has(l.to)).toBe(true);
    const pipe = westlake.systems.flatMap((s) => s.pipes).find((p) => p.id === l.id)!;
    expect([pipe.fromNode, pipe.toNode]).toEqual([l.from, l.to]);
  }
  // A tie is never presented as drawn.
  for (const t of f.ties) {
    expect(t.basis).toBe('inferred');
    expect(sensorIds.has(t.sensorId) && nodeIds.has(t.nodeId)).toBe(true);
  }
  // The camera visits everything exactly once.
  expect(f.steps).toHaveLength(f.relevantCount);
  expect(new Set(f.steps.map((s) => `${s.kind}:${s.id}`)).size).toBe(f.relevantCount);
  // Evidence is capped.
  expect(f.counts.evidence).toBeLessThanOrEqual(MAX_EVIDENCE);
  // Upstream / downstream reached over pipes say so; nothing inferred claims the drawing.
  for (const n of f.nodes) {
    if (n.basis === 'drawing') expect(n.reason).toMatch(/drawing|traced/);
    if (n.basis === 'inferred') expect(n.reason).toMatch(/not drawn|drawing/);
  }
}

describe('the ten fault scenarios on 2200 Westlake', () => {
  it('every scenario gives a well-formed, non-empty relevant set with stated limits', () => {
    for (const s of SCENARIOS) {
      const f = focusOf(s.id);
      expect(f.found, s.id).toBe(true);
      expect(f.unknown, s.id).toEqual([]);
      expect(f.basis).toBe(DRAWING_BASIS);
      expect(f.primarySensorId, s.id).toBe(s.sensorId);
      expect(f.limits.length, s.id).toBeGreaterThanOrEqual(2);
      // The honest footnote about the drawing is always there.
      expect(f.limits.join(' '), s.id).toMatch(/does not connect the systems with each other/);
      expect(f.counts.cause, s.id).toBeGreaterThanOrEqual(1);
      expectWellFormed(f);
    }
  });

  it('ballroom overheating: AHU-2 is the probable cause (inferred), the room is affected, the plant is upstream', () => {
    const f = focusOf('hvac-zone-overheat');
    expect(ids(f, 'cause')).toEqual({ nodes: ['w22-hvac-ahu2'], sensors: [] });
    expect(node(f, 'w22-hvac-ahu2').basis).toBe('inferred');
    expect(ids(f, 'affected').sensors).toEqual(['w22-htl-f102-hvac-1']);
    expect(sensor(f, 'w22-htl-f102-hvac-1').basis).toBe('measured');
    expect(ids(f, 'upstream').nodes).toEqual([
      'w22-hvac-r-mid', 'w22-hvac-r-res', 'w22-hvac-ch', 'w22-hvac-doas', 'w22-hvac-hx', 'w22-hvac-blr', 'w22-hvac-ct',
    ]);
    expect(f.nodes.filter((n) => n.role === 'upstream').every((n) => n.basis === 'drawing')).toBe(true);
    // Nothing is drawn downstream of an air handler.
    expect(ids(f, 'downstream').nodes).toEqual([]);
    expect(f.ties).toEqual([expect.objectContaining({ sensorId: 'w22-htl-f102-hvac-1', nodeId: 'w22-hvac-ahu2', relation: 'served-by', basis: 'inferred' })]);
    expect(f.links.every((l) => l.role === 'upstream')).toBe(true);
    expect(f.limits.join(' ')).toMatch(/AHU-2 Rainier Ballroom.*inference/);
    expect(f.confined).toBe(true);
    expect(f.floors.filter((x) => x.core).map((x) => x.id)).toEqual(['w22-f102']);
    expect(f.primaryNodeId).toBe('w22-hvac-ahu2');
  });

  it('freezer warming: the refrigeration racks are the probable cause; condensers and heat reclaim depend on them', () => {
    const f = focusOf('refrigeration-loss');
    expect(ids(f, 'cause').nodes).toEqual(['w22-hvac-wf-rack']);
    expect(ids(f, 'affected').sensors).toEqual(['w22-wfm-f1-hvac-9']);
    expect(ids(f, 'downstream').nodes).toEqual(['w22-hvac-wf-cond', 'w22-hvac-wf-ahu', 'w22-hvac-wf-floor']);
    // The racks are a source in the drawing: nothing feeds them (no power feed is drawn to them).
    expect(ids(f, 'upstream').nodes).toEqual([]);
    expect(f.systems).toEqual(['HVAC']);
  });

  it('chiller degrading: the chiller plant is the probable cause, the towers feed it, the loop and air handlers depend on it', () => {
    const f = focusOf('chiller-degradation');
    expect(ids(f, 'cause').nodes).toEqual(['w22-hvac-ch']);
    expect(ids(f, 'upstream').nodes).toEqual(['w22-hvac-ct']);
    expect(node(f, 'w22-hvac-ct').basis).toBe('drawing');
    expect(ids(f, 'downstream').nodes).toEqual([
      'w22-hvac-r-res', 'w22-hvac-r-mid', 'w22-hvac-ahu1', 'w22-hvac-ahu2', 'w22-hvac-kex', 'w22-hvac-rtl',
    ]);
    expect(f.links.filter((l) => l.role === 'upstream').map((l) => l.id)).toEqual(['w22-hvac-p-ct-ch']);
    expect(f.links.filter((l) => l.role === 'downstream')).toHaveLength(6);
    // Spread over the tower: more floors than the roof are involved, but the core is the roof plant.
    expect(f.floors.filter((x) => x.core).map((x) => x.id)).toEqual(['w22-f119']);
    expect(f.floors.length).toBeGreaterThan(3);
  });

  it('water leak: the fault is at the point; the riser that feeds it is inferred, the rest of the supply is drawn', () => {
    const f = focusOf('water-leak');
    expect(ids(f, 'cause')).toEqual({ nodes: [], sensors: ['w22-res-f309-water-1'] });
    expect(sensor(f, 'w22-res-f309-water-1').basis).toBe('measured');
    expect(ids(f, 'upstream').nodes).toEqual([
      'w22-water-azur-mid', 'w22-water-azur-bp', 'w22-water-main', 'w22-water-bfp', 'w22-water-meter', 'w22-water-src',
    ]);
    // No node is drawn on level 9: the nearest riser is an inference, everything above it is the drawing.
    expect(node(f, 'w22-water-azur-mid').basis).toBe('inferred');
    expect(f.nodes.filter((n) => n.role === 'upstream' && n.id !== 'w22-water-azur-mid').every((n) => n.basis === 'drawing')).toBe(true);
    expect(ids(f, 'downstream').nodes).toEqual([]);
    expect(f.limits.join(' ')).toMatch(/What “Azur L9 Domestic Water” itself feeds is not drawn/);
    // The same point on the floors above and below is the evidence.
    expect(ids(f, 'evidence').sensors).toEqual(expect.arrayContaining(['w22-res-f308-water-1', 'w22-res-f310-water-1']));
  });

  it('panel overload and power loss: the fault is at the panel; its feed runs back to the utility vault', () => {
    const overload = focusOf('electrical-overload');
    expect(ids(overload, 'cause')).toEqual({ nodes: [], sensors: ['w22-rtl-f201-elec-1'] });
    expect(ids(overload, 'upstream').nodes).toEqual(['w22-elec-arte-r1', 'w22-elec-swgr', 'w22-elec-src']);

    const loss = focusOf('power-loss');
    expect(ids(loss, 'cause')).toEqual({ nodes: [], sensors: ['w22-rtl-f301-elec-2'] });
    expect(ids(loss, 'upstream').nodes).toEqual(['w22-elec-azur-r1', 'w22-elec-swgr', 'w22-elec-src']);
    expect(node(loss, 'w22-elec-azur-r1').basis).toBe('inferred');
    expect(node(loss, 'w22-elec-swgr').basis).toBe('drawing');
    // The drawing has no node for the house panel, so what it feeds cannot be shown — and the result says so.
    expect(ids(loss, 'downstream').nodes).toEqual([]);
    expect(loss.limits.join(' ')).toMatch(/What “Azur House Panel” itself feeds is not drawn/);
    expect(loss.links.map((l) => `${l.from}>${l.to}`)).toEqual(['w22-elec-src>w22-elec-swgr', 'w22-elec-swgr>w22-elec-azur-r1']);
    expect(loss.primaryNodeId).toBe('w22-elec-azur-r1');
  });

  it('sensor offline (garage CO / NO₂): the silent loop is the fault; the exhaust it controls depends on it, by rule', () => {
    const f = focusOf('sensor-offline');
    expect(ids(f, 'cause')).toEqual({ nodes: [], sensors: ['w22-gar-p2-fire-3'] });
    expect(ids(f, 'downstream').nodes).toEqual(['w22-hvac-gar-ef', 'w22-hvac-gar-p1']);
    expect(node(f, 'w22-hvac-gar-ef').basis).toBe('inferred');
    expect(node(f, 'w22-hvac-gar-p1').basis).toBe('drawing');
    expect(f.ties[0]).toMatchObject({ relation: 'controls', nodeId: 'w22-hvac-gar-ef' });
    expect(ids(f, 'upstream').nodes).toEqual([]);
    expect(f.limits.join(' ')).toMatch(/rule about gas detection, not a connection in the drawing/);
    // Across systems: a fire point and HVAC equipment.
    expect(f.systems).toEqual(['FIRE', 'HVAC']);
  });

  it('sprinkler water flow: the fault is on Arte level 7; the fire pump and the water service feed it', () => {
    const f = focusOf('fire-alarm');
    expect(ids(f, 'cause')).toEqual({ nodes: [], sensors: ['w22-res-f207-fire-2'] });
    expect(ids(f, 'upstream').nodes).toEqual(['w22-water-fp', 'w22-water-bfp', 'w22-water-meter', 'w22-water-src']);
    expect(node(f, 'w22-water-fp').basis).toBe('inferred');
    expect(f.ties[0].reason).toMatch(/across systems by rule/);
    expect(f.systems).toEqual(['FIRE', 'WATER']);
    expect(f.floors.filter((x) => x.core).map((x) => x.id)).toEqual(['w22-f207']);
  });

  it('elevator stopped: the car is the fault; the hotel switchboard and the service feed it', () => {
    const f = focusOf('elevator-entrapment');
    expect(ids(f, 'cause')).toEqual({ nodes: [], sensors: ['w22-htl-f101-elev-2'] });
    expect(ids(f, 'upstream').nodes).toEqual(['w22-elec-htl-msb', 'w22-elec-swgr', 'w22-elec-src']);
    // The other cars are the evidence that tells a single car from a power problem.
    expect(ids(f, 'evidence').sensors.length).toBeGreaterThanOrEqual(2);
    expect(f.systems).toEqual(['ELECTRICAL', 'ELEVATOR']);
  });

  it('gas leak: the kitchen line is the fault; the meter and service feed it and — per the drawing — the boiler plant hangs off it', () => {
    const f = focusOf('gas-leak');
    expect(ids(f, 'cause')).toEqual({ nodes: ['w22-gas-htl-kit'], sensors: ['w22-htl-f101-gas-1'] });
    expect(node(f, 'w22-gas-htl-kit').basis).toBe('inferred');
    expect(ids(f, 'upstream').nodes).toEqual(['w22-gas-meter', 'w22-gas-src']);
    expect(ids(f, 'downstream').nodes).toEqual(['w22-gas-aria-riser', 'w22-gas-aria-blr']);
    expect(f.nodes.filter((n) => n.role !== 'cause').every((n) => n.basis === 'drawing')).toBe(true);
    expect(f.ties[0]).toMatchObject({ relation: 'measures', nodeId: 'w22-gas-htl-kit' });
  });

  it('the scenarios raise alerts whose own fault type gives the same relevant set', () => {
    // The real detection engine, at a fixed clock: the alert it raises is what the 3D view is given.
    const now = DAY0 + 14 * HOUR;
    for (const id of ['power-loss', 'gas-leak'] as const) {
      const s = scenario(id);
      const alerts = evaluate(westlake, now, { [id]: { startedAt: now - s.backdateMinutes * 60_000 } });
      const alert = alerts.find((a) => a.sensorId === s.sensorId)!;
      expect(alert, id).toBeTruthy();
      const viaAlert = computeFaultFocus(westlake, {
        subject: { kind: 'alert', id: alert.id },
        title: alert.title,
        faults: [{ sensorId: alert.sensorId, faultType: alert.faultType, severity: alert.severity, alertId: alert.id }],
        sensorStatus: { [alert.sensorId]: 'alert' },
      });
      expect(viaAlert.title).toBe(alert.title);
      expect(viaAlert.nodes.map((n) => [n.id, n.role])).toEqual(focusOf(id).nodes.map((n) => [n.id, n.role]));
      expect(sensor(viaAlert, alert.sensorId).alertId).toBe(alert.id);
    }
  });
});

describe('evidence and live status', () => {
  it('another point in alarm on the same floor and system is affected (measured), not evidence', () => {
    const quiet = focusOf('power-loss');
    expect(sensor(quiet, 'w22-rtl-f301-elec-1').role).toBe('evidence');
    const loud = focusOf('power-loss', { status: { 'w22-rtl-f301-elec-1': 'alert' } });
    expect(sensor(loud, 'w22-rtl-f301-elec-1')).toMatchObject({ role: 'affected', basis: 'measured', status: 'alert' });
    expect(loud.counts.affected).toBe(1);
  });

  it('a point in alarm elsewhere in the building is not pulled in', () => {
    const f = focusOf('power-loss', { status: { 'w22-htl-f102-hvac-1': 'alert' } });
    expect(f.sensors.some((s) => s.id === 'w22-htl-f102-hvac-1')).toBe(false);
  });

  it('status is "unknown" without a status map and "normal" for a quiet point with one', () => {
    const s = scenario('water-leak');
    const blind = computeFaultFocus(westlake, { subject: { kind: 'warning', id: s.sensorId }, faults: [{ sensorId: s.sensorId }] });
    expect(blind.sensors.every((x) => x.status === 'unknown')).toBe(true);
    expect(blind.title).toBe('Azur L9 Domestic Water');
    const seen = focusOf('water-leak');
    expect(sensor(seen, s.sensorId).status).toBe('alert');
    expect(seen.sensors.filter((x) => x.role === 'evidence').every((x) => x.status === 'normal')).toBe(true);
  });

  it('an early warning on an HVAC point is read like its fault: the serving equipment first', () => {
    const f = computeFaultFocus(westlake, { subject: { kind: 'warning', id: 'w22-htl-f119-hvac-1' }, faults: [{ sensorId: 'w22-htl-f119-hvac-1' }] });
    expect(ids(f, 'cause').nodes).toEqual(['w22-hvac-ch']);
    expect(sensor(f, 'w22-htl-f119-hvac-1').reason).toMatch(/early warning/);
  });
});

describe('an incident across several systems', () => {
  const incident: FocusIncident = {
    id: 'inc-1',
    title: 'Azur and Arte lose power; ballroom warming',
    summary: null,
    severity: 'critical',
    status: 'dispatched',
    alertIds: ['a-power', 'a-overload', 'a-ballroom'],
    primaryAlertId: 'a-power',
    members: [],
    simulated: false,
    sensorIds: ['w22-rtl-f301-elec-2', 'w22-rtl-f201-elec-1', 'w22-htl-f102-hvac-1'],
    equipmentIds: ['w22-elec-gen', 'w22-elec-swgr'],
    structureIds: ['azur', 'arte', 'aria'],
    floorIds: [],
    systemTypes: ['ELECTRICAL', 'HVAC'],
    costEstimate: null,
    workOrder: null,
    openedAt: null,
    updatedAt: null,
    derived: false,
  };
  const f = computeFaultFocus(westlake, {
    subject: { kind: 'incident', id: incident.id },
    ...incidentFocusInput(incident, []),
    sensorStatus: { 'w22-rtl-f301-elec-2': 'alert', 'w22-rtl-f201-elec-1': 'warning', 'w22-htl-f102-hvac-1': 'alert' },
  });

  it('names the nearest common feed of the electrical points as a possible common cause — and says it is inferred', () => {
    expect(node(f, 'w22-elec-swgr')).toMatchObject({ role: 'cause', basis: 'inferred' });
    expect(node(f, 'w22-elec-swgr').reason).toMatch(/common feed of the 2 faulty electrical points.*drawing/);
    // The two distribution boards stay what they are: the feed of each panel.
    expect(node(f, 'w22-elec-azur-r1').role).toBe('upstream');
    expect(node(f, 'w22-elec-arte-r1').role).toBe('upstream');
    // The utility vault feeds the common cause.
    expect(node(f, 'w22-elec-src').role).toBe('upstream');
  });

  it('keeps each system’s own reading: the air handler is the cause of the warm ballroom', () => {
    expect(node(f, 'w22-hvac-ahu2')).toMatchObject({ role: 'cause', basis: 'inferred' });
    expect(sensor(f, 'w22-htl-f102-hvac-1').role).toBe('affected');
    expect(sensor(f, 'w22-rtl-f301-elec-2').role).toBe('cause');
    expect(f.systems).toEqual(['ELECTRICAL', 'HVAC']);
    expect(f.title).toBe(incident.title);
    expect(f.primarySensorId).toBe('w22-rtl-f301-elec-2');
  });

  it('adds equipment the incident names, without overriding what the drawing already says', () => {
    expect(node(f, 'w22-elec-gen')).toMatchObject({ role: 'affected', basis: 'incident' });
    expect(node(f, 'w22-elec-swgr').role).toBe('cause');
  });

  it('equipment the incident names that the drawing shows fed from the set is "depends on it", per the drawing', () => {
    // Team C lists the feeder of the faulty panel and what that feeder feeds (its dependents).
    const live = computeFaultFocus(westlake, {
      subject: { kind: 'incident', id: 'inc-live' },
      faults: [{ sensorId: 'w22-rtl-f301-elec-2', faultType: 'power-loss', severity: 'critical' }],
      nodeIds: ['w22-elec-azur-r3', 'w22-elec-azur-r1', 'w22-elec-azur-r2'],
    });
    expect(node(live, 'w22-elec-azur-r1')).toMatchObject({ role: 'upstream', basis: 'inferred' });
    expect(node(live, 'w22-elec-azur-r2')).toMatchObject({ role: 'downstream', basis: 'drawing', depth: 1 });
    expect(node(live, 'w22-elec-azur-r3')).toMatchObject({ role: 'downstream', basis: 'drawing', depth: 2 });
    expect(node(live, 'w22-elec-azur-r2').reason).toBe('Named on the incident — fed from Azur Main Distribution, 1 link down, per the twin’s drawing');
    expect(live.links.filter((l) => l.role === 'downstream').map((l) => `${l.from}>${l.to}`)).toEqual([
      'w22-elec-azur-r1>w22-elec-azur-r2',
      'w22-elec-azur-r2>w22-elec-azur-r3',
    ]);
    expect(live.counts.affected).toBe(0);
    expectWellFormed(live);
  });

  it('is not confined: three structures are involved', () => {
    expect(f.confined).toBe(false);
    expect(f.structures.map((s) => s.id).sort()).toEqual(['aria', 'arte', 'azur', 'gar']);
    expectWellFormed(f);
  });

  it('takes fault type and severity from the member alerts, and counts a member the incident did not list', () => {
    const now = DAY0 + 14 * HOUR;
    const alerts = evaluate(westlake, now, {
      'power-loss': { startedAt: now - 20 * 60_000 },
      'gas-leak': { startedAt: now - 20 * 60_000 },
    });
    const power = alerts.find((a) => a.faultType === 'power-loss')!;
    const gas = alerts.find((a) => a.faultType === 'gas-leak')!;
    const faults = incidentFaults({ ...incident, alertIds: [power.id, gas.id], primaryAlertId: power.id, sensorIds: [power.sensorId] }, alerts);
    expect(faults).toEqual([
      { sensorId: power.sensorId, faultType: 'power-loss', severity: 'critical', alertId: power.id },
      { sensorId: gas.sensorId, faultType: 'gas-leak', severity: 'critical', alertId: gas.id },
    ]);
  });
});

describe('equipment as the subject (no fault)', () => {
  const trace = (id: string, t: 'both' | 'feeds' | 'fedby') =>
    computeFaultFocus(westlake, { subject: { kind: 'node', id, trace: t }, nodeIds: [id] });

  it('"show what it feeds" follows the drawing downstream only', () => {
    const f = trace('w22-elec-htl-msb', 'feeds');
    expect(ids(f, 'subject').nodes).toEqual(['w22-elec-htl-msb']);
    expect(ids(f, 'downstream').nodes).toEqual([
      'w22-elec-aria-r1', 'w22-elec-htl-ats', 'w22-elec-aria-r2', 'w22-elec-aria-r3', 'w22-elec-aria-r4', 'w22-elec-aria-plant',
    ]);
    expect(ids(f, 'upstream').nodes).toEqual([]);
    expect(f.counts.cause).toBe(0);
    expect(f.title).toBe('What Hotel Main Switchboard feeds');
    expect(f.primaryNodeId).toBe('w22-elec-htl-msb');
    expectWellFormed(f);
  });

  it('"show what feeds it" follows the drawing upstream only', () => {
    const f = trace('w22-elec-htl-ats', 'fedby');
    // Two feeds are drawn into the transfer switch: the switchboard and the generator.
    expect(ids(f, 'upstream').nodes).toEqual(['w22-elec-gen', 'w22-elec-htl-msb', 'w22-elec-swgr', 'w22-elec-src']);
    expect(ids(f, 'downstream').nodes).toEqual([]);
    expect(f.title).toBe('What feeds Life-Safety ATS');
  });

  it('both ways by default, with the points of its system on its floor as evidence', () => {
    const f = trace('w22-hvac-hx', 'both');
    expect(ids(f, 'upstream').nodes).toEqual(['w22-hvac-blr', 'w22-hvac-ct']);
    expect(ids(f, 'downstream').nodes[0]).toBe('w22-hvac-r-res');
    expect(f.sensors.every((s) => s.role === 'evidence' && s.type === 'HVAC' && s.floorId === 'w22-f119')).toBe(true);
    expect(f.sensors.length).toBeGreaterThan(0);
  });

  it('an end point has nothing downstream', () => {
    const f = trace('w22-elec-ev', 'feeds');
    expect(f.counts.downstream).toBe(0);
    expect(f.found).toBe(true);
  });

  it('equipmentOfSensor gives the equipment a point is tied to, or null', () => {
    expect(equipmentOfSensor(westlake, 'w22-htl-f102-hvac-1')).toBe('w22-hvac-ahu2');
    expect(equipmentOfSensor(westlake, 'w22-rtl-f301-elec-2')).toBe('w22-elec-azur-r1');
    expect(equipmentOfSensor(westlake, 'nope')).toBeNull();
  });
});

describe('one point as the subject', () => {
  it('shows the point, its equipment and related points without calling anything a fault', () => {
    const f = computeFaultFocus(westlake, { subject: { kind: 'point', id: 'w22-htl-f102-hvac-1' }, faults: [{ sensorId: 'w22-htl-f102-hvac-1' }] });
    expect(f.title).toBe('Rainier Ballroom and what it hangs off');
    expect(node(f, 'w22-hvac-ahu2').reason).not.toMatch(/Probable cause/);
    expect(sensor(f, 'w22-htl-f102-hvac-1').reason).toBe('The point being looked at');
  });
});

describe('unknown ids', () => {
  it('an unknown sensor gives an empty, honest result', () => {
    const f = computeFaultFocus(westlake, { subject: { kind: 'alert', id: 'x' }, faults: [{ sensorId: 'no-such-sensor' }] });
    expect(f.found).toBe(false);
    expect(f.unknown).toEqual(['no-such-sensor']);
    expect(f.relevantCount).toBe(0);
    expect(f.links).toEqual([]);
    expect(f.limits).toEqual([]);
    expect(f.primarySensorId).toBeNull();
  });

  it('an unknown node gives an empty result', () => {
    const f = computeFaultFocus(westlake, { subject: { kind: 'node', id: 'no-such-node', trace: 'both' }, nodeIds: ['no-such-node'] });
    expect(f.found).toBe(false);
    expect(f.unknown).toEqual(['no-such-node']);
    expect(f.title).toBe('Equipment not found');
  });

  it('known and unknown together: the known part is computed, the unknown is reported', () => {
    const f = computeFaultFocus(westlake, {
      subject: { kind: 'incident', id: 'i' },
      faults: [{ sensorId: 'ghost' }, { sensorId: 'w22-rtl-f301-elec-2', faultType: 'power-loss' }],
      nodeIds: ['ghost-node'],
    });
    expect(f.found).toBe(true);
    expect(f.unknown).toEqual(['ghost', 'ghost-node']);
    expect(f.primarySensorId).toBe('w22-rtl-f301-elec-2');
  });
});

describe('determinism', () => {
  it('the same input gives the same result, element for element', () => {
    for (const s of SCENARIOS) {
      expect(JSON.stringify(focusOf(s.id))).toBe(JSON.stringify(focusOf(s.id)));
    }
  });

  it('the order of a status map or of the incident’s equipment does not change the sets', () => {
    const input = (reverse: boolean) => {
      const status: Array<[string, 'alert']> = [['w22-rtl-f301-elec-2', 'alert'], ['w22-rtl-f301-elec-1', 'alert'], ['w22-rtl-f301-elec-3', 'alert']];
      const nodes = ['w22-elec-gen', 'w22-elec-ev'];
      return computeFaultFocus(westlake, {
        subject: { kind: 'incident', id: 'i' },
        faults: [{ sensorId: 'w22-rtl-f301-elec-2', faultType: 'power-loss' }],
        nodeIds: reverse ? [...nodes].reverse() : nodes,
        sensorStatus: Object.fromEntries(reverse ? [...status].reverse() : status),
      });
    };
    expect(JSON.stringify(input(true))).toBe(JSON.stringify(input(false)));
  });

  it('does not change the building it reads', () => {
    const before = JSON.stringify(westlake);
    for (const s of SCENARIOS) focusOf(s.id);
    expect(JSON.stringify(westlake)).toBe(before);
  });
});

describe('summary in plain words', () => {
  it('one line per role, names when few and counts when many', () => {
    const lines = summariseFocus(focusOf('chiller-degradation'));
    expect(lines.map((l) => l.label)).toEqual(['Cause', 'Affected', 'Feeds', 'Fed by', 'Evidence']);
    expect(lines[0]).toMatchObject({ text: 'Chiller Plant CH-1/2', basis: 'inferred', count: 1 });
    expect(lines[1]).toMatchObject({ text: 'Chilled Water Supply', basis: 'measured' });
    expect(lines[2].text).toBe('6 items — Aria Residences Heat Pump Loop and 5 more');
    expect(lines[3]).toMatchObject({ text: 'Cooling Towers CT-1/2', basis: 'drawing' });
    expect(lines[4].text).toBe('3 points on 1 floor');
  });

  it('a mixed basis is reported as mixed', () => {
    const fedBy = summariseFocus(focusOf('power-loss')).find((l) => l.role === 'upstream')!;
    expect(fedBy).toMatchObject({ basis: 'mixed', text: '3 items — nearest Azur Main Distribution and 2 more' });
  });

  it('one sentence for the chip', () => {
    expect(focusSentence(focusOf('gas-leak'))).toBe(
      'Cause: La Loba Kitchen · La Loba Wood-Fire & Range Line · Feeds: Aria Gas Riser · Hotel Boiler Plant · Fed by: Gas Meter Room · PSE Gas Service (9th Ave) · Evidence: 4 points on 1 floor',
    );
  });

  it('floor spans', () => {
    expect(floorSpan(['Arte Residences L7 (9 homes)', 'Arte Residences L8 (9 homes)', 'Arte Residences L9 (9 homes)'])).toBe('Arte Residences L7–L9');
    expect(floorSpan(['Arte Residences L7 (9 homes)', 'Arte Residences L9 (9 homes)'])).toBe('Arte Residences L7, L9');
    expect(floorSpan(['Garage P2', 'Whole Foods Market'])).toBe('Garage P2 and Whole Foods Market');
    expect(floorSpan(['A', 'B', 'C'])).toBe('3 floors');
    expect(floorSpan([])).toBe('');
  });
});

describe('the focus in the address', () => {
  const parse = (query: string) => parseFocus(new URLSearchParams(query));

  it('parses each subject', () => {
    expect(parse('alert=power-loss%3Aw22-rtl-f301-elec-2%3A2026-03-11T00%3A00%3A00.000Z')).toEqual({ kind: 'alert', id: 'power-loss:w22-rtl-f301-elec-2:2026-03-11T00:00:00.000Z' });
    expect(parse('warning=w22-htl-f119-hvac-1')).toEqual({ kind: 'warning', id: 'w22-htl-f119-hvac-1' });
    expect(parse('incident=inc-7')).toEqual({ kind: 'incident', id: 'inc-7' });
    expect(parse('node=w22-hvac-ch&focus=1')).toEqual({ kind: 'node', id: 'w22-hvac-ch', trace: 'both' });
    expect(parse('node=w22-hvac-ch&focus=1&trace=feeds')).toEqual({ kind: 'node', id: 'w22-hvac-ch', trace: 'feeds' });
    expect(parse('node=w22-hvac-ch&focus=1&trace=fedby')).toEqual({ kind: 'node', id: 'w22-hvac-ch', trace: 'fedby' });
    expect(parse('node=w22-hvac-ch&focus=1&trace=sideways')).toEqual({ kind: 'node', id: 'w22-hvac-ch', trace: 'both' });
    expect(parse('sensor=w22-htl-f102-hvac-1&focus=1')).toEqual({ kind: 'point', id: 'w22-htl-f102-hvac-1' });
  });

  it('the existing parameters keep their meaning: no focus without an explicit request', () => {
    expect(parse('')).toBeNull();
    expect(parse('sensor=w22-htl-f102-hvac-1')).toBeNull();
    expect(parse('structure=aria&floor=w22-f102')).toBeNull();
    expect(parse('structure=aria&floor=w22-f102&sensor=w22-htl-f102-hvac-1')).toBeNull();
    expect(parse('node=w22-hvac-ch')).toBeNull();
    expect(parse('focus=1')).toBeNull();
    expect(parse('alert=%20')).toBeNull();
  });

  it('an incident wins over an alert, an alert over a warning, any of them over a node', () => {
    expect(parse('alert=a&incident=i&warning=w')?.kind).toBe('incident');
    expect(parse('alert=a&warning=w&node=n&focus=1')?.kind).toBe('alert');
    expect(parse('warning=w&node=n&focus=1')?.kind).toBe('warning');
  });

  it('serialising and parsing round-trip', () => {
    const subjects: FocusSubject[] = [
      { kind: 'alert', id: 'gas-leak:w22-htl-f101-gas-1:2026-03-11T13:40:00.000Z' },
      { kind: 'warning', id: 'w22-htl-f119-hvac-1' },
      { kind: 'incident', id: 'inc/7 & co' },
      { kind: 'node', id: 'w22-hvac-ch', trace: 'both' },
      { kind: 'node', id: 'w22-hvac-ch', trace: 'feeds' },
      { kind: 'node', id: 'w22-hvac-ch', trace: 'fedby' },
      { kind: 'point', id: 'w22-htl-f102-hvac-1' },
    ];
    for (const subject of subjects) {
      const href = focusHref(subject);
      expect(href.startsWith('/?')).toBe(true);
      expect(parseFocus(new URL(href, 'http://app.local').searchParams)).toEqual(subject);
    }
    expect(alertFocusHref('a:b:c')).toBe('/?alert=a%3Ab%3Ac');
    expect(nodeFocusHref('n1', 'feeds')).toBe('/?node=n1&focus=1&trace=feeds');
    expect(nodeFocusHref('n1')).toBe('/?node=n1&focus=1');
  });

  it('entering and leaving focus leaves the other parameters alone', () => {
    const params = new URLSearchParams('structure=aria&floor=w22-f102&sensor=s1&x=1');
    applyFocus(params, { kind: 'alert', id: 'a1' });
    expect(params.toString()).toBe('structure=aria&floor=w22-f102&sensor=s1&x=1&alert=a1');
    applyFocus(params, { kind: 'node', id: 'n1', trace: 'fedby' });
    expect(params.get('alert')).toBeNull();
    expect(params.get('trace')).toBe('fedby');
    applyFocus(params, null);
    expect(params.toString()).toBe('structure=aria&floor=w22-f102&sensor=s1&x=1');
    for (const key of FOCUS_PARAMS) expect(params.has(key)).toBe(false);
  });

  it('equal subjects have equal keys', () => {
    expect(focusKey(null)).toBe('');
    expect(focusKey({ kind: 'node', id: 'n', trace: 'feeds' })).not.toBe(focusKey({ kind: 'node', id: 'n', trace: 'fedby' }));
    expect(focusKey({ kind: 'alert', id: 'a' })).toBe(focusKey(parse('alert=a')));
  });
});

describe('reading team C’s incident answer', () => {
  const base = {
    id: 'inc-1', tenantId: 't', buildingId: '2200-westlake', scope: '', title: 'Power lost in Azur', severity: 'critical', status: 'dispatched',
    alertIds: ['a1', 'a2'], affectedSensorIds: ['s2', 's1'], affectedEquipmentIds: ['n1', 'n1', 'n2'],
    openedAt: '2026-03-11T10:00:00.000Z', updatedAt: '2026-03-11T10:05:00.000Z',
  };

  it('reads the contract: the incident plus its extras, flat', () => {
    const inc = parseIncidentResponse({
      ...base,
      primaryAlertId: 'a2',
      alertSensorIds: ['s1', 's2'],
      affectedStructureIds: ['azur'],
      affectedFloorIds: ['w22-f301'],
      systemTypes: ['ELECTRICAL'],
      costEstimate: { low: 100, expected: 250, high: 900, currency: 'USD', basis: ['labour.electrical.hourly'] },
      workOrder: {
        status: 'in_progress',
        assignee: { name: 'Dana Tech', userId: 'user-tech' },
        eta: '2026-03-11T12:00:00.000Z',
        latestNotes: [
          { author: 'Dana Tech', body: 'Breaker reset, monitoring', createdAt: '2026-03-11T11:10:00.000Z' },
          { author: 'Dana Tech', body: 'On site', createdAt: '2026-03-11T10:40:00.000Z' },
        ],
      },
    })!;
    expect(inc).toMatchObject({ id: 'inc-1', severity: 'critical', status: 'dispatched', primaryAlertId: 'a2', derived: false });
    expect(inc.sensorIds).toEqual(['s1', 's2']);
    expect(inc.equipmentIds).toEqual(['n1', 'n2']);
    expect(inc.costEstimate?.expected).toBe(250);
    expect(inc.workOrder).toMatchObject({ status: 'in_progress', assignee: { name: 'Dana Tech', userId: 'user-tech' }, eta: '2026-03-11T12:00:00.000Z' });
    expect(inc.workOrder?.latestNotes[0].body).toBe('Breaker reset, monitoring');
  });

  it('reads it nested under `incident`, with a summary under another name and the primary alert’s sensor first', () => {
    const inc = parseIncidentResponse({
      incident: base,
      primaryAlertId: 'a2',
      alerts: [{ id: 'a1', sensorId: 's1' }, { id: 'a2', sensorId: 's2' }],
      workOrderSummary: { status: 'assigned', assignee: 'Dana Tech', eta: null, latestNotes: ['Parts ordered'] },
    })!;
    expect(inc.sensorIds).toEqual(['s2', 's1']);
    expect(inc.workOrder).toMatchObject({ status: 'assigned', assignee: { name: 'Dana Tech', userId: null }, eta: null });
    expect(inc.workOrder?.latestNotes).toEqual([{ author: '', body: 'Parts ordered', createdAt: null }]);
  });

  it('reads team C’s detail view: members under `alerts` with their fault types, places as objects, newest note first', () => {
    const inc = parseIncidentResponse({
      incident: {
        ...base,
        simulated: true,
        primaryAlertId: 'a2',
        alerts: [
          { alertId: 'a1', sensorId: 's1', faultType: 'power-loss', severity: 'critical', isPrimary: false },
          { alertId: 'a2', sensorId: 's2', faultType: 'electrical-overload', severity: 'warning', isPrimary: true },
          { alertId: 'a3', sensorId: 's3', faultType: 'made-up', severity: 'loud' },
        ],
        affectedStructures: [{ id: 'azur', name: 'Azur Tower' }],
        affectedFloors: [{ id: 'w22-f301', name: 'Azur lobby', structureId: 'azur' }],
        workOrder: {
          id: 'wo-1', externalSystem: 'mock', systemLabel: 'Demo Maintenance', test: true, status: 'assigned',
          assignee: { userId: 'u1', name: 'Dana Tech' }, eta: null, syncedAt: '2026-03-11T11:00:00.000Z',
          latestNotes: [
            { author: 'Dana Tech', body: 'older', createdAt: '2026-03-11T10:40:00.000Z', source: 'external' },
            { author: 'Dana Tech', body: 'newer', createdAt: '2026-03-11T11:10:00.000Z', source: 'external' },
          ],
        },
      },
    })!;
    expect(inc.simulated).toBe(true);
    expect(inc.members).toEqual([
      { alertId: 'a1', sensorId: 's1', faultType: 'power-loss', severity: 'critical' },
      { alertId: 'a2', sensorId: 's2', faultType: 'electrical-overload', severity: 'warning' },
      { alertId: 'a3', sensorId: 's3', faultType: null, severity: null },
    ]);
    expect(inc.sensorIds).toEqual(['s2', 's1', 's3']);
    expect(inc.structureIds).toEqual(['azur']);
    expect(inc.floorIds).toEqual(['w22-f301']);
    expect(inc.workOrder).toMatchObject({ id: 'wo-1', systemLabel: 'Demo Maintenance', test: true, syncedAt: '2026-03-11T11:00:00.000Z' });
    expect(inc.workOrder?.latestNotes.map((n) => n.body)).toEqual(['newer', 'older']);
    // The incident's own record of its members stands in when the alerts have left the list.
    expect(incidentFaults(inc, [])).toEqual([
      { sensorId: 's2', faultType: 'electrical-overload', severity: 'warning', alertId: 'a2' },
      { sensorId: 's1', faultType: 'power-loss', severity: 'critical', alertId: 'a1' },
      { sensorId: 's3', severity: 'critical', alertId: 'a3' },
    ]);
  });

  it('reads team D’s estimate, or a bare range, and nothing else', () => {
    const range = { low: 100, expected: 250, high: 900, currency: 'USD', basis: ['a', 'b'] };
    expect(parseCostEstimate({ buildingId: 'b', estimate: { kind: 'fault', headline: 'Cost so far', money: range, perHour: { ...range, expected: 300 }, accruing: true, mark: 'generated', markLabel: 'Includes demo estimates' } })).toEqual({
      headline: 'Cost so far', money: range, perHour: { ...range, expected: 300 }, origin: 'generated', originLabel: 'Includes demo estimates',
    });
    // Once the fault has cleared nothing more accrues.
    expect(parseCostEstimate({ estimate: { headline: 'Cost', money: range, perHour: range, accruing: false, mark: 'real' } })).toMatchObject({ perHour: null, origin: 'real' });
    expect(parseCostEstimate(range)).toMatchObject({ headline: 'Estimated cost', money: range, perHour: null, origin: null });
    // A bare number is never money here; neither is a range out of order.
    expect(parseCostEstimate({ estimate: { money: 250 } })).toBeNull();
    expect(parseCostEstimate({ estimate: { money: { ...range, low: 9999 } } })).toBeNull();
    expect(parseCostEstimate({ error: 'nope' })).toBeNull();
    expect(parseCostEstimate(null)).toBeNull();
  });

  it('takes what is there and never throws', () => {
    expect(parseIncidentResponse(null)).toBeNull();
    expect(parseIncidentResponse('nope')).toBeNull();
    expect(parseIncidentResponse({ error: 'Not found' })).toBeNull();
    expect(parseIncidentResponse([])).toBeNull();
    const bare = parseIncidentResponse({ id: 'i', title: 'T', costEstimate: { low: 5, expected: 1, high: 2 }, workOrder: { assignee: 'x' } })!;
    expect(bare).toMatchObject({ severity: 'warning', status: 'open', sensorIds: [], equipmentIds: [], costEstimate: null, workOrder: null });
  });

  it('one alert on its own gives the same shape', () => {
    const now = DAY0 + 14 * HOUR;
    const alert = evaluate(westlake, now, { 'power-loss': { startedAt: now - 20 * 60_000 } }).find((a) => a.faultType === 'power-loss')!;
    const inc = incidentFromAlert(alert);
    expect(inc).toMatchObject({ id: alert.id, title: alert.title, derived: true, sensorIds: [alert.sensorId], alertIds: [alert.id], workOrder: null, costEstimate: null, status: 'open' });
    expect(incidentFaults(inc, [alert])).toEqual([{ sensorId: alert.sensorId, faultType: 'power-loss', severity: alert.severity, alertId: alert.id }]);
  });
});

describe('actions by role', () => {
  const as = (role: Role) => (action: Action) => can(role, action);
  const realIncident: FocusIncident = {
    id: 'inc-1', title: 'T', summary: null, severity: 'critical', status: 'open', alertIds: ['a1'], primaryAlertId: 'a1', members: [], simulated: false, sensorIds: [], equipmentIds: [],
    structureIds: [], floorIds: [], systemTypes: [], costEstimate: null, workOrder: null, openedAt: null, updatedAt: null, derived: false,
  };
  const assigned: FocusIncident = {
    ...realIncident,
    status: 'dispatched',
    workOrder: { id: 'wo-9', status: 'assigned', assignee: { name: 'Dana Tech', userId: 'user-tech' }, eta: null, latestNotes: [], externalUrl: null, syncedAt: null, systemLabel: 'Demo Maintenance', test: true },
  };
  const panel = (role: Role, over: Partial<Parameters<typeof panelActions>[0]> = {}) =>
    panelActions({
      can: as(role),
      userId: `user-${role}`,
      subject: { kind: 'alert', id: 'a1' },
      alert: { id: 'a1', workflow: 'new' },
      incident: realIncident,
      primaryNodeId: 'w22-elec-azur-r1',
      ...over,
    }).map((a) => a.id);

  it('the matrix this relies on has not moved', () => {
    expect(PERMISSIONS.technician).toEqual(['view', 'alerts.act', 'workorders.update']);
    expect(can('manager', 'workorders.dispatch') && can('manager', 'whatif.run') && can('manager', 'financials.view')).toBe(true);
    expect(can('technician', 'financials.view') || can('technician', 'whatif.run') || can('technician', 'workorders.dispatch')).toBe(false);
  });

  it('administrator and property manager: acknowledge, dispatch, open incident and alert, what-if', () => {
    const expected = ['acknowledge', 'dispatch', 'open-incident', 'open-alert', 'what-if'];
    expect(panel('admin')).toEqual(expected);
    expect(panel('manager')).toEqual(expected);
    expect(panel('operator')).toEqual(expected);
  });

  it('technician: acknowledge and open — no dispatch, no what-if', () => {
    expect(panel('technician')).toEqual(['acknowledge', 'open-incident', 'open-alert']);
  });

  it('technician with the work order assigned to them: "Open my work order" comes first and links to their screen', () => {
    const actions = panelActions({ can: as('technician'), userId: 'user-tech', subject: { kind: 'incident', id: 'inc-1' }, alert: { id: 'a1', workflow: 'acknowledged' }, incident: assigned, primaryNodeId: 'n' });
    expect(actions.map((a) => a.id)).toEqual(['my-work-order', 'open-incident', 'open-alert']);
    expect(actions[0]).toMatchObject({ label: 'Open my work order', href: '/tech/wo-9', primary: true });
    // Another technician does not get it.
    expect(panel('technician', { userId: 'user-other', incident: assigned })).not.toContain('my-work-order');
  });

  it('once a work order exists nobody is offered a second dispatch', () => {
    expect(panel('manager', { incident: assigned })).toEqual(['acknowledge', 'open-incident', 'open-alert', 'what-if']);
  });

  it('owner and viewer: read-only (the owner may ask "what if")', () => {
    expect(panel('owner')).toEqual(['open-incident', 'open-alert', 'what-if']);
    expect(panel('viewer')).toEqual(['open-incident', 'open-alert']);
  });

  it('acknowledge is offered only while the alert is new', () => {
    expect(panel('admin', { alert: { id: 'a1', workflow: 'acknowledged' } })).not.toContain('acknowledge');
    expect(panel('admin', { alert: { id: 'a1', workflow: 'resolved' } })).not.toContain('acknowledge');
  });

  it('an alert without an incident has nothing to dispatch from; links follow the route table', () => {
    const actions = panelActions({ can: as('manager'), subject: { kind: 'alert', id: 'a:1' }, alert: { id: 'a:1', workflow: 'new' }, incident: null, primaryNodeId: 'n 1' });
    expect(actions.some((a) => a.id === 'dispatch')).toBe(false);
    expect(actions.find((a) => a.id === 'open-alert')?.href).toBe('/alerts?alert=a%3A1');
    expect(actions.find((a) => a.id === 'what-if')).toMatchObject({ href: '/whatif?node=n%201', label: 'What if this stays failed?' });
    expect(actions.some((a) => a.id === 'open-incident')).toBe(false);
    const withIncident = panelActions({ can: as('manager'), subject: { kind: 'incident', id: 'inc-1' }, incident: realIncident });
    expect(withIncident.find((a) => a.id === 'dispatch')?.href).toBe('/alerts?incident=inc-1&dispatch=1');
    expect(withIncident.find((a) => a.id === 'open-incident')?.href).toBe('/alerts?incident=inc-1');
  });

  it('when the incident screens are not deployed their links are left out', () => {
    expect(panel('admin', { incidentsAvailable: false })).toEqual(['acknowledge', 'open-alert', 'what-if']);
    // A shape derived from a single alert is not an incident to open.
    expect(panel('admin', { incident: { ...realIncident, derived: true } })).toEqual(['acknowledge', 'open-alert', 'what-if']);
  });

  it('tracing equipment: no fault actions, "what if this fails?" for those who may run it', () => {
    const trace = (role: Role) => panelActions({ can: as(role), subject: { kind: 'node', id: 'n1', trace: 'feeds' }, primaryNodeId: 'n1' });
    expect(trace('manager')).toEqual([{ id: 'what-if', label: 'What if this fails?', href: '/whatif?node=n1' }]);
    expect(trace('technician')).toEqual([]);
  });

  it('context menu of equipment', () => {
    const menu = (role: Role) => menuActions({ can: as(role), item: { kind: 'node', id: 'n1' }, incidentId: 'inc-1' }).map((a) => a.id);
    expect(menu('admin')).toEqual(['focus', 'feeds', 'fed-by', 'related', 'what-if', 'view-incident']);
    expect(menu('manager')).toEqual(['focus', 'feeds', 'fed-by', 'related', 'what-if', 'view-incident']);
    // A technician traces the system but does not run a what-if.
    expect(menu('technician')).toEqual(['focus', 'feeds', 'fed-by', 'related', 'view-incident']);
  });

  it('context menu of a point', () => {
    const withEquipment = menuActions({ can: as('technician'), item: { kind: 'sensor', id: 's1' }, equipmentId: 'n1', alertId: 'a1' });
    expect(withEquipment.map((a) => a.id)).toEqual(['focus', 'feeds', 'fed-by', 'related', 'trend', 'open-alert']);
    expect(withEquipment.find((a) => a.id === 'feeds')?.label).toBe('Show what its equipment feeds');
    const bare = menuActions({ can: as('admin'), item: { kind: 'sensor', id: 's1' } });
    expect(bare.map((a) => a.id)).toEqual(['focus', 'related', 'trend']);
    expect(menuActions({ can: () => false, item: { kind: 'sensor', id: 's1' } })).toEqual([]);
    expect(menuActions({ can: as('admin'), item: { kind: 'node', id: 'n1' }, incidentId: 'inc-1', incidentsAvailable: false }).map((a) => a.id)).not.toContain('view-incident');
  });
});
