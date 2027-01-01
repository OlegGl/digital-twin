/** Shared by the saved-simulation tests: the building, fixed clocks, and short ways to write a configuration. */
import { getBundledBuilding } from '@/lib/bundledBuildings';
import { unpackSeries } from '@/lib/simulations/aggregate';
import { runSimulation } from '@/lib/simulations/run';
import type { SeriesRow, SimulationConfig, SimulationItem, SimulationResult, SimulationWindow } from '@/lib/simulations/types';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const BUILDING_ID = '2200-westlake';
export const building = getBundledBuilding(BUILDING_ID)!;

/** Noon UTC on 30 December 2026: 4 am in Seattle, a winter night (as in tests/whatif.test.ts). */
export const WINTER = Date.UTC(2026, 11, 30, 12);
/** 21 July 2026, 5 am in Seattle. */
export const SUMMER = Date.UTC(2026, 6, 21, 12);

export const FROM_NOW_48H: SimulationWindow = { start: { kind: 'now' }, length: { value: 48, unit: 'hours' } };
export const range = (startHours: number, durationHours: number) => ({ kind: 'range' as const, startHours, durationHours });

// Things of the bundled building the tests point at.
export const BOILERS_ARIA = 'w22-hvac-blr'; // B-1/2
export const BOILERS_ARTE = 'w22-hvac-arte-blr'; // B-3/4
export const COOLING_TOWERS = 'w22-hvac-ct'; // two cells
export const EV_FEEDER = 'w22-elec-ev'; // six DC fast chargers
export const GENERATOR = 'w22-elec-gen'; // no counterpart in the model
export const FREEZER = 'w22-wfm-f1-hvac-9'; // cold storage, alarm above 5 °F
export const PRODUCE = 'w22-wfm-f1-hvac-1'; // zone temperature, 62–80 °F
export const SPRINKLER = 'w22-gar-p2-fire-1'; // a fire point
export const PANEL = 'w22-gar-p2-elec-1'; // 120 kW rating
export const GATE_READER = 'w22-gar-p2-sec-1'; // no alarm rule on its value

export const config = (items: SimulationItem[], window: SimulationWindow = FROM_NOW_48H): SimulationConfig => ({ window, items });

/** A run on the generated climate (no weather source), so the figures depend on nothing but the code. */
export const run = (items: SimulationItem[], window: SimulationWindow = FROM_NOW_48H, nowMs = WINTER): SimulationResult =>
  runSimulation({ building, weather: null, nowMs, simulation: { window, items } });

export const rowsOf = (r: SimulationResult): SeriesRow[] => unpackSeries(r.series);
/** The stored row that starts `hours` after the start of the window. */
export const rowAt = (r: SimulationResult, hours: number): SeriesRow => {
  const row = rowsOf(r).find((x) => x.t === r.window.from + hours * HOUR);
  if (!row) throw new Error(`no row at +${hours} h`);
  return row;
};
export const findingIds = (r: SimulationResult) => r.findings.map((f) => f.id);
export const finding = (r: SimulationResult, id: string) => r.findings.find((f) => f.id === id);
