/**
 * Several locations under one management: the summary that shows a fault at
 * one location while another is on screen, and the answer to "which building
 * is this link about".
 */
import { describe, expect, it } from 'vitest';
import type { BuildingConfig, BuildingIndexEntry } from '@/lib/buildingSchema';
import { assembleAlerts } from '@/lib/monitoring/assemble';
import { startScenario } from '@/lib/monitoring/scenarios';
import type { AlertsResponse, SimulationState } from '@/lib/monitoring/types';
import { locateQuery } from '@/lib/portfolio/client';
import { locate, portfolioFor, type PortfolioDeps } from '@/lib/portfolio/server';
import { buildPortfolio, openLabel, otherLocationsNeedingAttention, sensorOfAlertId, summariseLocation } from '@/lib/portfolio/summary';
import { DAY0, evaluate, HOUR, newmark, westlake } from './helpers';

const NOW = DAY0 + 14 * HOUR;
const BUILDINGS: BuildingConfig[] = [westlake, newmark];
const entry = (b: BuildingConfig): BuildingIndexEntry => ({ id: b.id, name: b.name, address: b.address, type: b.type });

function alertsOf(building: BuildingConfig, simulation: SimulationState): AlertsResponse {
  return assembleAlerts(building, evaluate(building, NOW, simulation), [], [], NOW);
}

function deps(over: Partial<PortfolioDeps> = {}): PortfolioDeps {
  return {
    listBuildings: async () => BUILDINGS.map(entry),
    getBuilding: async (id) => BUILDINGS.find((b) => b.id === id) ?? null,
    getAlerts: async (id, simulation) => alertsOf(BUILDINGS.find((b) => b.id === id)!, simulation),
    ...over,
  };
}

const sim = (...ids: Parameters<typeof startScenario>[1][]) => ids.reduce<SimulationState>((s, id) => startScenario(s, id, NOW), {});

describe('portfolio', () => {
  it('with nothing wrong, every location is normal and nothing needs attention', async () => {
    const p = await portfolioFor(deps(), {}, [], NOW);
    expect(p.locations.map((l) => [l.buildingId, l.status, l.open])).toEqual([['2200-westlake', 'normal', 0], ['newmark-tower', 'normal', 0]]);
    expect(p.totals).toEqual({ locations: 2, open: 0, critical: 0, warning: 0, unknown: 0 });
    expect(p.locations.map((l) => l.sensorsTotal)).toEqual([510, 297]);
    expect(otherLocationsNeedingAttention(p, 'newmark-tower')).toEqual([]);
  });

  it('a fault at one location is reported while the other is on screen', async () => {
    const p = await portfolioFor(deps(), sim('gas-leak', 'power-loss'), [], NOW);
    const [first, second] = p.locations;
    // The location that needs attention comes first.
    expect(first).toMatchObject({ buildingId: '2200-westlake', status: 'critical', open: 2, critical: 2, unacknowledged: 2 });
    expect(first.top).toMatchObject({ severity: 'critical' });
    expect(second).toMatchObject({ buildingId: 'newmark-tower', status: 'normal', open: 0, top: null });
    expect(otherLocationsNeedingAttention(p, 'newmark-tower').map((l) => l.buildingId)).toEqual(['2200-westlake']);
    // …and from the location that has the fault, the other one has nothing to say.
    expect(otherLocationsNeedingAttention(p, '2200-westlake')).toEqual([]);
    expect(p.totals).toMatchObject({ open: 2, critical: 2 });
  });

  it('counts each location separately when both have faults', async () => {
    const p = await portfolioFor(deps(), sim('gas-leak', 'nmk-water-leak', 'nmk-sprinkler-flow', 'nmk-panel-overload'), [], NOW);
    const by = Object.fromEntries(p.locations.map((l) => [l.buildingId, l]));
    expect(by['2200-westlake']).toMatchObject({ status: 'critical', open: 1, critical: 1, warning: 0 });
    expect(by['newmark-tower']).toMatchObject({ status: 'critical', open: 3, critical: 1, warning: 2 });
    expect(by['newmark-tower'].top?.title).toMatch(/Sprinkler/);
    expect(p.totals).toMatchObject({ open: 4, critical: 2, warning: 2 });
  });

  it('a location with only warnings is a warning, and sorts after a critical one', async () => {
    const p = await portfolioFor(deps(), sim('water-leak', 'nmk-gas-leak'), [], NOW);
    expect(p.locations.map((l) => [l.buildingId, l.status])).toEqual([['newmark-tower', 'critical'], ['2200-westlake', 'warning']]);
  });

  it('a location that cannot be evaluated is unknown — listed, never normal, never dropped', async () => {
    const p = await portfolioFor(
      deps({
        getAlerts: async (id, simulation) => {
          if (id === 'newmark-tower') throw new Error('database unavailable');
          return alertsOf(westlake, simulation);
        },
      }),
      {}, [], NOW,
    );
    const broken = p.locations.find((l) => l.buildingId === 'newmark-tower')!;
    expect(broken.status).toBe('unknown');
    expect(broken.error).toBeTruthy();
    expect(p.totals.unknown).toBe(1);
    expect(otherLocationsNeedingAttention(p, '2200-westlake').map((l) => l.buildingId)).toEqual(['newmark-tower']);
    expect(openLabel(broken)).toBe('status unknown');
  });

  it('lists only the buildings the caller is given — another organisation sees its own', async () => {
    const p = await portfolioFor(deps({ listBuildings: async () => [entry(newmark)] }), sim('gas-leak'), [], NOW);
    expect(p.locations.map((l) => l.buildingId)).toEqual(['newmark-tower']);
    expect(p.totals.open).toBe(0);
  });

  it('says the count that matters in words', () => {
    const l = (open: number, critical: number) => ({ open, critical, warning: open - critical, status: critical ? 'critical' : open ? 'warning' : 'normal' } as const);
    expect(openLabel(l(0, 0))).toBe('no open alerts');
    expect(openLabel(l(2, 2))).toBe('2 critical');
    expect(openLabel(l(3, 1))).toBe('3 open, 1 critical');
    expect(openLabel(l(2, 0))).toBe('2 open');
  });

  it('summarises and sorts without touching the input', () => {
    const a = summariseLocation(entry(westlake), alertsOf(westlake, {}));
    const b = summariseLocation(entry(newmark), null, 'nope');
    const list = [a, b];
    expect(buildPortfolio(list, NOW).locations.map((l) => l.buildingId)).toEqual(['newmark-tower', '2200-westlake']);
    expect(list).toEqual([a, b]);
  });
});

describe('which building is a link about', () => {
  const gasAlert = alertsOf(westlake, sim('gas-leak')).alerts[0];
  const freezerAlert = alertsOf(newmark, sim('nmk-freezer-warming')).alerts[0];

  it('reads the sensor out of an alert id, whose time has colons of its own', () => {
    expect(sensorOfAlertId(gasAlert.id)).toBe(gasAlert.sensorId);
    expect(sensorOfAlertId('gas-leak:w22-htl-f101-gas-1:2027-01-01T21:05:00.000Z')).toBe('w22-htl-f101-gas-1');
    expect(sensorOfAlertId('no-colons')).toBeNull();
    expect(sensorOfAlertId(':x')).toBeNull();
  });

  it.each([
    ['a point at 2200 Westlake', { sensor: 'w22-htl-f101-gas-1' }, '2200-westlake'],
    ['a point at Newmark Tower', { sensor: 'nmk-rtl-f1-hvac-8' }, 'newmark-tower'],
    ['an alert at 2200 Westlake', { alert: gasAlert.id }, '2200-westlake'],
    ['an alert at Newmark Tower', { alert: freezerAlert.id }, 'newmark-tower'],
    ['equipment at Newmark Tower', { node: 'nmk-elec-ev' }, 'newmark-tower'],
    ['equipment at 2200 Westlake', { node: 'w22-elec-swgr' }, '2200-westlake'],
    ['a building named outright', { building: 'newmark-tower' }, 'newmark-tower'],
    ['a named building wins over a point elsewhere', { building: 'newmark-tower', sensor: 'w22-htl-f101-gas-1' }, 'newmark-tower'],
    ['a point that exists nowhere', { sensor: 'nope' }, null],
    ['a building that is not the caller\'s', { building: 'acme-hq' }, null],
    ['nothing at all', {}, null],
  ])('%s', async (_label, query, expected) => {
    expect(await locate(deps(), query)).toBe(expected);
  });

  it('asks the incident store for an incident, and only believes a building the caller has', async () => {
    const withIncidents = (building: string | null) => deps({ incidentBuilding: async () => building });
    expect(await locate(withIncidents('newmark-tower'), { incident: 'inc-1' })).toBe('newmark-tower');
    expect(await locate(withIncidents('someone-elses-building'), { incident: 'inc-1' })).toBeNull();
    expect(await locate(withIncidents(null), { incident: 'inc-1' })).toBeNull();
    // An incident the store cannot read falls back to whatever else the link carries.
    expect(await locate(deps({ incidentBuilding: async () => { throw new Error('down'); } }), { incident: 'inc-1', sensor: 'nmk-rtl-f1-hvac-8' })).toBe('newmark-tower');
  });

  it('never looks inside a building the caller does not have', async () => {
    const onlyNewmark = deps({ listBuildings: async () => [entry(newmark)] });
    expect(await locate(onlyNewmark, { sensor: 'w22-htl-f101-gas-1' })).toBeNull();
    expect(await locate(onlyNewmark, { building: '2200-westlake' })).toBeNull();
  });

  it('turns an address into the question, and asks nothing when the address names nothing', () => {
    expect(locateQuery('?sensor=w22-htl-f101-gas-1&focus=1')).toBe('sensor=w22-htl-f101-gas-1');
    expect(locateQuery('?alert=a%3Ab%3Ac')).toBe('alert=a%3Ab%3Ac');
    expect(locateQuery('?incident=inc-1&building=newmark-tower')).toBe('building=newmark-tower&incident=inc-1');
    expect(locateQuery('')).toBeNull();
    expect(locateQuery('?structure=aria&floor=3')).toBeNull();
    expect(locateQuery('?sensor=%20')).toBeNull();
  });
});
