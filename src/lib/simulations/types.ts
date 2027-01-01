/**
 * Saved simulations — the contract shared by the engine, the store, the API
 * routes, the browser client and the screens.
 *
 * A simulation is a saved configuration: a window of time and any number of
 * items (weather, equipment out of service, a lost utility, what a sensor
 * reads, a control). It is run as often as needed; every run is stored with a
 * snapshot of the configuration it ran.
 *
 * Units as in the behaviour model: °F, kBtu/h, kW, therms, epoch milliseconds.
 * Everything a run returns is MODELLED — none of it is a measurement.
 */
import { z } from 'zod';
import type { SourceInfo } from '@/lib/realworld/types';
import type { AlertThreshold, FaultType, Severity } from '@/lib/monitoring/types';
import type { AssumptionUsed } from '@/lib/whatif/assumptions';
import { DESIGN_WEATHER } from '@/lib/whatif/changes';
import type { DependencyResult, DependentNode, ModelEquipmentKind } from '@/lib/whatif/dependencies';
import type { FindingSeverity, WhatIfComparison } from '@/lib/whatif/types';

// ─── limits ──────────────────────────────────────────────────────────────────

/** Items one simulation may hold. */
export const MAX_SIMULATION_ITEMS = 60;
/** The longest window, in days (a leap year). */
export const MAX_WINDOW_DAYS = 366;
export const MAX_WINDOW_HOURS = MAX_WINDOW_DAYS * 24;
export const MAX_WINDOW_MONTHS = 12;
/** Runs kept per simulation; older ones are deleted when a new one is stored. */
export const MAX_RUNS_KEPT = 20;
export const MAX_NAME_LENGTH = 80;
export const MAX_DESCRIPTION_LENGTH = 400;

// ─── the window of time ──────────────────────────────────────────────────────

const DateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'The start date must look like 2026-01-31')
  .refine((s) => {
    const [y, m, d] = s.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d));
    return y >= 2000 && y <= 2100 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }, 'The start date is not a day of the calendar (years 2000 to 2100)');

export const WINDOW_UNITS = ['hours', 'days', 'months'] as const;
export type WindowUnit = (typeof WINDOW_UNITS)[number];

export const SimulationWindowSchema = z
  .object({
    /** Where the window starts: now (each run starts at the time it is run), or midnight Seattle time of a date. */
    start: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('now') }).strict(),
      z.object({ kind: z.literal('date'), date: DateString }).strict(),
    ]),
    /** How long it is. A day is 24 hours; months are calendar months in Seattle time. 1 hour … 366 days in total. */
    length: z.object({ value: z.number().int('The length is a whole number').min(1, 'A simulation is at least 1 hour long'), unit: z.enum(WINDOW_UNITS) }).strict(),
  })
  .strict()
  .superRefine((w, ctx) => {
    const max = w.length.unit === 'hours' ? MAX_WINDOW_HOURS : w.length.unit === 'days' ? MAX_WINDOW_DAYS : MAX_WINDOW_MONTHS;
    if (w.length.value > max) {
      ctx.addIssue({ code: 'custom', path: ['length', 'value'], message: `A simulation covers at most ${MAX_WINDOW_DAYS} days${w.length.unit === 'days' ? '' : ` (${max} ${w.length.unit})`}` });
    }
  });
export type SimulationWindow = z.infer<typeof SimulationWindowSchema>;

/**
 * When an item applies, relative to the start of the window. Absent: the whole window.
 *  - range: from `startHours` after the start, for `durationHours` (cut off at the end of the window);
 *  - tonight: 8 pm – 8 am Seattle time of the first night (now until 8 am when the night has begun).
 */
export const ItemWindowSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('range'), startHours: z.number().min(0).max(MAX_WINDOW_HOURS), durationHours: z.number().positive().max(MAX_WINDOW_HOURS) }).strict(),
  z.object({ kind: z.literal('tonight') }).strict(),
]);
export type ItemWindow = z.infer<typeof ItemWindowSchema>;

// ─── items ───────────────────────────────────────────────────────────────────

export const UTILITIES = ['electricity', 'gas', 'water'] as const;
export type Utility = (typeof UTILITIES)[number];

/**
 * The controls a simulation can set. Each is described, with its range and how
 * overlapping items combine, in `./controls.ts`.
 */
export const CONTROL_KEYS = [
  'boilersOut', 'heatRejectionPct', 'extraEvChargers',
  'occupancy.hotel', 'occupancy.homes', 'occupancy.shops',
  'setpoint.loopLowF', 'setpoint.loopHighF', 'setpoint.heatingF', 'setpoint.coolingF',
] as const;
export type ControlKey = (typeof CONTROL_KEYS)[number];

const itemBase = {
  /** Unique within the simulation; made by whoever adds the item. */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'An item id is 1 to 40 letters, digits, "-" or "_"'),
  when: ItemWindowSchema.optional(),
};

export const SimulationItemSchema = z.discriminatedUnion('type', [
  /** Weather: a named design condition and/or the outdoor temperature shifted by `offsetF`. */
  z.object({ ...itemBase, type: z.literal('weather'), design: z.enum(DESIGN_WEATHER).optional(), offsetF: z.number().min(-40).max(40).optional() }).strict(),
  /** A piece of equipment of the twin out of service; `units` for a node that stands for several (default: all of them). */
  z.object({ ...itemBase, type: z.literal('equipment'), nodeId: z.string().min(1).max(120), units: z.number().int().min(1).max(64).optional() }).strict(),
  /** The supply of a whole utility lost. */
  z.object({ ...itemBase, type: z.literal('utility'), utility: z.enum(UTILITIES) }).strict(),
  /** What a monitored point is taken to read: a value, or nothing at all (offline). */
  z.object({
    ...itemBase, type: z.literal('sensor'), sensorId: z.string().min(1).max(120),
    reading: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('value'), value: z.number().min(-1_000_000).max(1_000_000) }).strict(),
      z.object({ kind: z.literal('offline') }).strict(),
    ]),
  }).strict(),
  /** A control set to a value. */
  z.object({ ...itemBase, type: z.literal('control'), control: z.enum(CONTROL_KEYS), value: z.number().min(-1_000_000).max(1_000_000) }).strict(),
]);
export type SimulationItem = z.infer<typeof SimulationItemSchema>;
export type ItemType = SimulationItem['type'];
export type WeatherItem = Extract<SimulationItem, { type: 'weather' }>;
export type EquipmentItem = Extract<SimulationItem, { type: 'equipment' }>;
export type UtilityItem = Extract<SimulationItem, { type: 'utility' }>;
export type SensorItem = Extract<SimulationItem, { type: 'sensor' }>;
export type ControlItem = Extract<SimulationItem, { type: 'control' }>;
export type SensorReading = SensorItem['reading'];

/** What is saved and what a run takes: the window and the items. */
export const SimulationConfigSchema = z
  .object({
    window: SimulationWindowSchema,
    items: z.array(SimulationItemSchema).max(MAX_SIMULATION_ITEMS, `A simulation holds at most ${MAX_SIMULATION_ITEMS} items`),
  })
  .strict();
export type SimulationConfig = z.infer<typeof SimulationConfigSchema>;

const Name = z.string().trim().min(1, 'Give the simulation a name').max(MAX_NAME_LENGTH, `A name is at most ${MAX_NAME_LENGTH} characters`);
const Description = z.string().trim().max(MAX_DESCRIPTION_LENGTH, `A description is at most ${MAX_DESCRIPTION_LENGTH} characters`);

/** Body of `POST /api/simulations`. */
export const SimulationCreateSchema = z
  .object({ buildingId: z.string().min(1).max(120), name: Name, description: Description.optional(), window: SimulationWindowSchema, items: SimulationConfigSchema.shape.items })
  .strict();
export type SimulationCreate = z.infer<typeof SimulationCreateSchema>;

/** Body of `PUT /api/simulations/[id]`: the whole simulation is replaced (the building cannot change). */
export const SimulationUpdateSchema = z
  .object({ name: Name, description: Description.optional(), window: SimulationWindowSchema, items: SimulationConfigSchema.shape.items })
  .strict();
export type SimulationUpdate = z.infer<typeof SimulationUpdateSchema>;

// ─── a saved simulation ──────────────────────────────────────────────────────

export type RunResolution = '15min' | 'hour' | 'day';

/** What a list shows of a run without loading it. */
export interface RunHeader {
  id: string;
  /** When it was run (ISO). */
  startedAt: string;
  /** Who ran it (the person's name). */
  ranBy: string;
  /** The window that was simulated (ISO). */
  windowFrom: string;
  windowTo: string;
  resolution: RunResolution;
  /** The worst finding's severity and title. */
  worst: FindingSeverity;
  headline: string;
  findingCounts: Record<FindingSeverity, number>;
  /** `updatedAt` of the simulation when it ran: differs from the simulation's own once it has been edited since. */
  configUpdatedAt: string;
}

export interface Simulation {
  id: string;
  tenantId: string;
  buildingId: string;
  name: string;
  description: string;
  window: SimulationWindow;
  items: SimulationItem[];
  /** Which of the starter simulations it began as (it can be edited since); null for one made by hand or copied. */
  starterKey: string | null;
  /** Name of who created it. */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastRun: RunHeader | null;
}

/** One thing a simulation includes, named for a list or a chip. */
export interface ItemChip {
  itemId: string;
  type: ItemType;
  /** "Cold snap: 20–32 °F", "Out of service: Aria Roof Boilers B-1/2 (1 unit)", "Gas supply lost", … */
  label: string;
  /** When it applies, in words; null for the whole window. */
  when: string | null;
  /** The node or sensor the item is about, for the 3D view. */
  nodeId?: string;
  sensorId?: string;
}

/** A simulation as the API returns it: the saved record plus its window and items in words. */
export interface SimulationView extends Simulation {
  /** "From now, 48 hours" · "1 Jan 2026, 3 months". */
  windowLabel: string;
  includes: ItemChip[];
}

// ─── the result of a run ─────────────────────────────────────────────────────

/** Mean, lowest and highest of a temperature over a stored row. */
export interface Spread {
  mean: number;
  min: number;
  max: number;
}
/** Mean and highest of a rate (kW, kBtu/h, therms/h) over a stored row. */
export interface Level {
  mean: number;
  peak: number;
}

/** One run (baseline or scenario) over one stored row. At 15-minute resolution a row is one model step, so mean = min = max = peak. */
export interface SeriesSide {
  outdoorF: Spread;
  loopSupplyF: Spread;
  /** Mean loop return temperature. */
  loopReturnF: number;
  heatingKbtuH: Level;
  coolingKbtuH: Level;
  unmetHeatingKbtuH: Level;
  unmetCoolingKbtuH: Level;
  heatRejectedKbtuH: Level;
  /** Least heat rejection in service in the row, and the most the loads called for. */
  heatRejectionCapacityMinKbtuH: number;
  heatRejectionNeededPeakKbtuH: number;
  /** Most boilers firing, fewest able to fire, most the loads called for. */
  boilersFiringPeak: number;
  boilersAvailableMin: number;
  boilersNeededPeak: number;
  electricKw: Level;
  gasThermsH: Level;
  /** Totals over the row: they add up to the run's totals. */
  electricityKwh: number;
  gasTherms: number;
  unmetHeatingKbtu: number;
  unmetCoolingKbtu: number;
  /** Mean electric demand of each structure (each structure's peak over the run is in the comparison). */
  structureKw: Record<string, number>;
}

/** One stored row: a 15-minute step, an hour or a Seattle calendar day (see `SimulationResult.resolution`). */
export interface SeriesRow {
  /** Start of the row (epoch ms). */
  t: number;
  /** 15-minute model steps in the row. */
  steps: number;
  /** Where the baseline's outdoor temperature comes from in this row ('mixed': more than one origin). */
  weatherOrigin: 'real' | 'forecast' | 'generated' | 'mixed';
  baseline: SeriesSide;
  scenario: SeriesSide;
}

/**
 * The rows of a run as they are stored and sent: one array per measure instead
 * of one object per row, which is a quarter of the size. `unpackSeries()`
 * (`./aggregate.ts`) turns it back into `SeriesRow[]`.
 *
 * `baseline` and `scenario` map a measure's path in `SeriesSide`
 * ("outdoorF.mean", "electricityKwh", "structureKw.aria") to its values, one
 * per row. At 15-minute resolution a row is one step, so the ".min", ".max"
 * and ".peak" columns are left out: they equal ".mean".
 */
export interface SeriesTable {
  /** Number of rows. */
  rows: number;
  t: number[];
  steps: number[];
  /** One letter per row: r(eal), f(orecast), g(enerated), m(ixed). */
  weatherOrigin: string;
  baseline: Record<string, number[]>;
  scenario: Record<string, number[]>;
}

export interface SimulationFinding {
  id: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
  structureIds?: string[];
  /** The items of the simulation the finding is about, when it is about particular ones. */
  itemIds?: string[];
}

/** An item as a run applied it. */
export interface AppliedItem {
  itemId: string;
  type: ItemType;
  label: string;
  /** When it applied, in words (null: the whole window), and on the time axis (epoch ms, `to` exclusive). */
  when: string | null;
  from: number;
  to: number;
  /**
   * What the behaviour model does with it:
   *  'modelled' — it changes the model run; 'partly' — part of it does (see `effect`);
   *  'not-modelled' — the model has no counterpart, only the drawing or the alarm rules answer;
   *  'no-effect' — it is set to what the baseline already has.
   */
  model: 'modelled' | 'partly' | 'not-modelled' | 'no-effect';
  /** One plain sentence on what it does in this run. */
  effect: string;
  nodeId?: string;
  sensorId?: string;
}

/** Equipment taken out: the drawing's answer for it. */
export interface EquipmentOutcome {
  itemId: string;
  from: number;
  to: number;
  dependencies: DependencyResult;
}

/** A lost utility: everything drawn downstream of where it enters the building, and what the model makes of it. */
export interface UtilityOutcome {
  itemId: string;
  utility: Utility;
  from: number;
  to: number;
  /** Always "per the twin's drawing". */
  basis: string;
  /** Where the supply enters, per the drawing. */
  sources: Array<{ id: string; name: string }>;
  /** Everything downstream of the sources; 'other-feed' when the drawing shows another feed (a generator, …). */
  dependents: DependentNode[];
  hardCount: number;
  floors: Array<{ id: string; name: string; structureId: string | null }>;
  structures: Array<{ id: string; name: string }>;
  /** What the behaviour model does for this loss, in one sentence. */
  modelEffect: string;
  /** What this answer cannot tell. */
  limits: string[];
}

/** An alarm the monitoring rules would raise for a forced reading. Nothing is raised: this is a report. */
export interface SensorAlarm {
  faultType: FaultType;
  severity: Severity;
  title: string;
  summary: string;
  /** First sample of the episode, when the rule fired, and when it cleared (null: still present when the check ended). ISO. */
  startedAt: string;
  detectedAt: string;
  clearedAt: string | null;
  threshold: AlertThreshold | null;
  evidence: string[];
}

/** What the alarm rules make of one sensor item. */
export interface SensorOutcome {
  itemId: string;
  sensorId: string;
  sensorName: string;
  sensorType: string;
  unit: string;
  floorId: string;
  floorName: string;
  structureId: string | null;
  structureName: string | null;
  reading: SensorReading;
  /** When the point is taken to read that (epoch ms, `to` exclusive). */
  from: number;
  to: number;
  /** The reading was checked up to here (epoch ms): its end, or 24 hours after `from` when it lasts longer. */
  checkedTo: number;
  /** Alarms that would be raised, worst first. Empty: none. */
  alarms: SensorAlarm[];
  /** One plain sentence: the outcome and what the check covers. */
  note: string;
}

export interface SimulationResult {
  buildingId: string;
  /** When the run was computed (ISO). */
  generatedAt: string;
  /** The configuration that ran. */
  config: SimulationConfig;
  window: {
    /** First and last instant simulated (epoch ms, both on the 15-minute grid, both included). */
    from: number;
    to: number;
    hours: number;
    /** "From now, 48 hours" · "1 Jan 2026, 3 months". */
    label: string;
  };
  /** The model's own step. The summary, comparison and findings are always worked out from these steps. */
  stepMinutes: number;
  /** What one row of `series` is. */
  resolution: RunResolution;
  resolutionNote: string;
  items: AppliedItem[];
  /** Where the baseline's outdoor temperature comes from, and what the scenario's weather is. */
  weather: {
    status: 'real' | 'mixed' | 'generated';
    points: { real: number; forecast: number; generated: number };
    source: SourceInfo | null;
    error: string | null;
    detail: string;
    /** True when the scenario's outdoor temperature differs from the baseline's. */
    scenarioChanged: boolean;
    scenarioDetail: string;
  };
  /** One line that goes with every modelled figure. */
  outputDetail: string;
  plant: {
    loopLowF: number;
    loopHighF: number;
    loopTripLowF: number;
    loopTripHighF: number;
    boilerCount: number;
    boilerOutputKbtuH: number;
    heatRejectionKbtuH: number;
    evChargerCount: number;
    serviceCapacityKw: number;
  };
  structures: Array<{ id: string; name: string }>;
  /** The stored rows, packed; `unpackSeries(result.series)` gives `SeriesRow[]`. */
  series: SeriesTable;
  /** Baseline against scenario — the same shape a what-if run returns. */
  comparison: WhatIfComparison;
  /** Worst first: problem, watch, info. */
  findings: SimulationFinding[];
  equipment: EquipmentOutcome[];
  utilities: UtilityOutcome[];
  sensors: SensorOutcome[];
  /** Everything this run could not follow, in plain sentences (each is also an `info` finding). */
  limits: string[];
  assumptionsUsed: AssumptionUsed[];
}

/** A stored run. */
export interface SimulationRun {
  header: RunHeader;
  simulationId: string;
  /** Name of the simulation when it ran. */
  simulationName: string;
  result: SimulationResult;
}

// ─── the catalog: what a simulation can include ──────────────────────────────

export interface Position3 {
  x: number;
  y: number;
  z: number;
}

export interface CatalogEquipment {
  id: string;
  name: string;
  /** The node's kind in the drawing: source, panel, equipment, riser, … */
  kind: string;
  description: string;
  floorNumber: number;
  floorId: string | null;
  floorName: string | null;
  structureId: string | null;
  structureName: string | null;
  /** Units the node stands for (two boilers, two cells, six chargers); null for a single item. */
  units: { count: number; unitName: string; tags: string[] } | null;
  /** What the behaviour model takes it for; null: the model has no counterpart, only the drawing answers. */
  modelKind: ModelEquipmentKind | null;
  position: Position3;
}

export interface CatalogSensor {
  id: string;
  name: string;
  type: string;
  role: string | null;
  unit: string;
  /** The range the point usually reads in. */
  min: number;
  max: number;
  floorId: string;
  floorName: string;
  structureId: string | null;
  structureName: string | null;
  /** The levels at which the monitoring rules raise an alarm on its value. Empty: only "not reporting" is watched. */
  alarmLimits: Array<{ severity: Severity; direction: 'above' | 'below'; value: number; label: string }>;
  /** Alarm rules that have no fixed level (a reading well above the usual for the time of day, a frozen value); null when there is none. */
  alarmNote: string | null;
  position: Position3;
}

export interface CatalogControl {
  key: ControlKey;
  label: string;
  group: 'Plant' | 'Use of the space' | 'Setpoints';
  unit: string;
  min: number;
  max: number;
  step: number;
  /** What the baseline has: an item set to this changes nothing. */
  default: number;
  /** One line under the control. */
  help: string;
  /** How items for this control that overlap in time combine. */
  combine: 'add' | 'multiply' | 'last';
}

export interface SimulationCatalog {
  buildingId: string;
  equipment: Array<{ systemType: string; nodes: CatalogEquipment[] }>;
  sensors: CatalogSensor[];
  utilities: Array<{
    utility: Utility;
    label: string;
    systemType: string;
    sources: Array<{ id: string; name: string; position: Position3 }>;
    /** What the behaviour model does when it is lost. */
    modelEffect: string;
  }>;
  controls: CatalogControl[];
  designWeather: Array<{ id: (typeof DESIGN_WEATHER)[number]; label: string; lowF: number; highF: number; detail: string }>;
  limits: { maxItems: number; maxWindowDays: number; maxWindowHours: number; maxWindowMonths: number; maxRunsKept: number; nameLength: number; descriptionLength: number };
}

// ─── errors ──────────────────────────────────────────────────────────────────

export interface SimulationIssue {
  /** The item the sentence belongs next to; null for the simulation as a whole (its window, its name). */
  itemId: string | null;
  /** The field of that item (or of the simulation) it is about, when there is one. */
  field: string | null;
  message: string;
}

/** A configuration the building cannot take. The API answers 400 with `{ error, issues }`. */
export class SimulationInputError extends Error {
  constructor(readonly issues: SimulationIssue[]) {
    super(issues.map((i) => i.message).join(' '));
    this.name = 'SimulationInputError';
  }
}
