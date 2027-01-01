/**
 * A run of a saved simulation: the behaviour model twice over the window —
 * once as things are (the baseline) and once with everything the simulation
 * includes — and the two compared. Built on the what-if run (`src/lib/whatif`)
 * and the model (`src/lib/model`); a starter simulation gives exactly the
 * comparison and findings `runWhatIf` gives for the preset it came from.
 *
 * Pure and deterministic: the same building, weather, time and simulation give
 * the same answer. Nothing here fetches, stores, raises an alert or touches
 * the simulator.
 *
 * ── How items combine, per 15-minute step ──
 *
 *  weather     Applied in list order. Each eases from what is there towards its
 *              own condition over the ramp (6 h), holds it for its time, and —
 *              when it ends before the window does — eases back out over the
 *              same ramp. Where two are fully in effect, the LAST in the list wins.
 *  equipment   Each item takes units of its node out for its own time. The same
 *              node in two overlapping items: the LARGER number of units counts
 *              (a unit cannot be out twice). Different nodes: boilers out ADD UP
 *              (with the `boilersOut` control, capped at the boiler count), the
 *              shares of heat rejection left MULTIPLY, chargers out ADD UP.
 *  utility     gas: no boiler can fire and no gas is burnt. electricity: nothing
 *              electric runs (see `StepEquipment.electricityAvailable`). water:
 *              no model effect. A lost supply overrides whatever else is set.
 *  sensor      The model does not react. The alarm rules are asked what they
 *              would raise (`./sensors.ts`). Same point twice at once: the LAST
 *              in the list wins.
 *  control     See `./controls.ts`: boilers out and extra chargers ADD UP, heat
 *              rejection shares MULTIPLY, occupancy and setpoints: LAST wins.
 *
 * An item applies from its start up to, not including, its end; one that runs
 * to the end of the window includes the window's last step (as a what-if
 * outage does).
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { SourceResult, WeatherData } from '@/lib/realworld/types';
import { assumptionRows } from '@/lib/model/assumptions';
import { buildInputs, STEP_MINUTES, summariseOrigins } from '@/lib/model/inputs';
import { buildPlant } from '@/lib/model/plant';
import { simulate } from '@/lib/model/simulate';
import type { ModelInputPoint, ModelInputs, ModelStep, StepEquipment, UseKind } from '@/lib/model/types';
import { whatIfAssumptionRows, whatIfAssumptionValues } from '@/lib/whatif/assumptions';
import { DESIGN_WEATHER_INFO, type DesignWeather, type OccupancyGroup } from '@/lib/whatif/changes';
import { buildDependencyGraph, dependentsOf, modelEquipment, type DependencyResult, type ModelEquipmentKind } from '@/lib/whatif/dependencies';
import { driftText, findingsOf, shortfallSpan, statusLine } from '@/lib/whatif/findings';
import {
  WHATIF_WARMUP_HOURS, baselineWeatherDetail, compareRuns, designOutdoorF, designSolar, summarise, toRow,
} from '@/lib/whatif/run';
import type { FindingSeverity } from '@/lib/whatif/types';
import { aggregateSeries, packSeries } from './aggregate';
import { controlDefs, controlLabel } from './controls';
import { UTILITY_LABEL, itemLabel, nameIndex } from './describe';
import { sensorOutcomes, type SensorItemSpan } from './sensors';
import type {
  AppliedItem, ControlItem, ControlKey, EquipmentOutcome, SensorOutcome, SimulationConfig, SimulationFinding, SimulationResult,
  UtilityOutcome, WeatherItem,
} from './types';
import { utilityOutcome } from './utilities';
import { assertValidSimulation } from './validate';
import {
  HOUR, RESOLUTION_NOTE, clockFor, inSpan, itemSpan, lengthInWords, resolutionFor, resolveWindow, whenLabel, windowLabel, type ItemSpan,
} from './window';

export interface RunSimulationArgs {
  building: BuildingConfig;
  /** Result of the weather source, or null when it was not asked. */
  weather: SourceResult<WeatherData> | null;
  nowMs: number;
  /** The window and the items (a saved `Simulation` fits). */
  simulation: SimulationConfig;
}

const USES_OF: Record<OccupancyGroup, UseKind[]> = { hotel: ['hotel'], homes: ['residential'], shops: ['grocery', 'retail'] };
const OCCUPANCY_GROUP: Partial<Record<ControlKey, OccupancyGroup>> = {
  'occupancy.hotel': 'hotel', 'occupancy.homes': 'homes', 'occupancy.shops': 'shops',
};
const SETPOINT_FIELD: Partial<Record<ControlKey, 'loopLowF' | 'loopHighF' | 'heatingSetpointF' | 'coolingSetpointF'>> = {
  'setpoint.loopLowF': 'loopLowF', 'setpoint.loopHighF': 'loopHighF', 'setpoint.heatingF': 'heatingSetpointF', 'setpoint.coolingF': 'coolingSetpointF',
};
const RANK: Record<FindingSeverity, number> = { problem: 0, watch: 1, info: 2 };
const ALARM_SEVERITY = { critical: 'problem', warning: 'watch', info: 'info' } as const;

const int = (v: number) => Math.round(v).toLocaleString('en-US');
const one = (v: number) => (Math.round(v * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const names = (list: string[]) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);
const shortName = (name: string) => name.split(' — ')[0];

/** How far a weather item is in effect at `t`, 0…1: eased in from its start, eased back out after its end. */
function weatherWeight(span: ItemSpan, t: number, rampHours: number): number {
  if (t < span.from) return 0;
  const ramp = rampHours * HOUR;
  if (inSpan(span, t)) return ramp > 0 ? Math.min(1, (t - span.from) / ramp) : 1;
  if (ramp <= 0) return 0;
  const reached = Math.min(1, (span.to - span.from) / ramp);
  return Math.max(0, reached * (1 - (t - span.to) / ramp));
}

/** What the scenario has in service at one step. */
interface StepState {
  boilersAvailable: number;
  heatRejectionShare: number;
  evChargers: number;
  gas: boolean;
  electricity: boolean;
  loopLowF?: number;
  loopHighF?: number;
  heatingSetpointF?: number;
  coolingSetpointF?: number;
}

function sameSteps(a: ModelStep[], b: ModelStep[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as unknown as Record<string, unknown>;
    const y = b[i] as unknown as Record<string, unknown>;
    for (const key of Object.keys(x)) {
      if (key === 'structures') continue;
      if (x[key] !== y[key]) return false;
    }
    for (const id of Object.keys(a[i].structures)) {
      const s = a[i].structures[id];
      const o = b[i].structures[id];
      if (!o || s.heatingKbtuH !== o.heatingKbtuH || s.coolingKbtuH !== o.coolingKbtuH || s.electricKw !== o.electricKw) return false;
    }
  }
  return true;
}

/**
 * Baseline and scenario over the simulation's window, their comparison and its findings.
 *
 * @throws SimulationInputError when the building cannot take the configuration
 * (unknown equipment or sensor, too many units, a control outside its range, a window that is too long).
 */
export function runSimulation({ building, weather, nowMs, simulation }: RunSimulationArgs): SimulationResult {
  const config: SimulationConfig = { window: simulation.window, items: simulation.items };
  assertValidSimulation(building, config, nowMs);

  const plant = buildPlant(building);
  const v = plant.values;
  const w = whatIfAssumptionValues();
  const window = resolveWindow(config.window, nowMs);
  const { from: start, to: end, hours } = window;
  const clock = clockFor(hours);
  const nameOf = nameIndex(building);
  const graph = buildDependencyGraph(building);
  const defaults = new Map(controlDefs(v).map((c) => [c.key, c.default]));

  // ── every item on the time axis ──
  const spans = new Map<string, ItemSpan | null>(config.items.map((item) => [item.id, itemSpan(item.when, window)]));
  const active = (item: { id: string }): boolean => spans.get(item.id) !== null;
  const spanOf = (id: string) => spans.get(id)!;

  const weatherItems = config.items.filter((i): i is WeatherItem => i.type === 'weather' && active(i) && (!!i.design || !!i.offsetF));
  const controlItems = config.items.filter((i): i is ControlItem => i.type === 'control' && active(i) && i.value !== defaults.get(i.control));
  const equipmentItems = config.items.flatMap((item) => {
    if (item.type !== 'equipment' || !active(item)) return [];
    const dependencies = dependentsOf(building, item.nodeId, item.units);
    const equipment = modelEquipment(graph.nodes.get(item.nodeId)!);
    const out = equipment ? Math.min(equipment.units.count, item.units ?? equipment.units.count) : 0;
    return [{ item, span: spanOf(item.id), dependencies, kind: equipment?.kind ?? null, total: equipment?.units.count ?? 0, out }];
  });
  const modelledEquipment = equipmentItems.filter((e): e is typeof e & { kind: ModelEquipmentKind } => e.kind !== null);
  const utilityItems = config.items.flatMap((item) => (item.type === 'utility' && active(item) ? [{ item, span: spanOf(item.id) }] : []));
  const sensorItems: SensorItemSpan[] = config.items.flatMap((item) => (item.type === 'sensor' && active(item) ? [{ item, span: spanOf(item.id) }] : []));
  const gasLost = utilityItems.filter((u) => u.item.utility === 'gas');
  const powerLost = utilityItems.filter((u) => u.item.utility === 'electricity');

  /** The scenario's equipment, supplies and setpoints at one step of the window. */
  const stateAt = (t: number): StepState => {
    let boilersOut = 0;
    let share = 1;
    let extraChargers = 0;
    const state: StepState = { boilersAvailable: v.boilerCount, heatRejectionShare: 1, evChargers: v.evChargerCount, gas: true, electricity: true };
    for (const c of controlItems) {
      if (!inSpan(spanOf(c.id), t)) continue;
      const setpoint = SETPOINT_FIELD[c.control];
      if (c.control === 'boilersOut') boilersOut += c.value;
      else if (c.control === 'heatRejectionPct') share *= c.value / 100;
      else if (c.control === 'extraEvChargers') extraChargers += c.value;
      else if (setpoint) state[setpoint] = c.value;
    }
    // Equipment: the larger number of units where the same node is out twice at once.
    let unitsOut: Map<string, { kind: ModelEquipmentKind; total: number; out: number }> | null = null;
    for (const e of modelledEquipment) {
      if (!inSpan(e.span, t)) continue;
      unitsOut ??= new Map();
      const known = unitsOut.get(e.item.nodeId);
      if (!known || e.out > known.out) unitsOut.set(e.item.nodeId, { kind: e.kind, total: e.total, out: e.out });
    }
    let chargersOut = 0;
    for (const e of unitsOut?.values() ?? []) {
      if (e.kind === 'boilers') boilersOut += e.out;
      // The share left, in whole percent — the figure a what-if run uses for the same outage.
      else if (e.kind === 'heat-rejection') share *= Math.round((1 - e.out / e.total) * 100) / 100;
      else chargersOut += e.out;
    }
    state.boilersAvailable = v.boilerCount - Math.min(v.boilerCount, boilersOut);
    state.heatRejectionShare = share;
    state.evChargers = Math.max(0, v.evChargerCount + extraChargers - chargersOut);
    // A lost supply overrides the rest.
    if (gasLost.some((u) => inSpan(u.span, t))) {
      state.gas = false;
      state.boilersAvailable = 0;
    }
    if (powerLost.some((u) => inSpan(u.span, t))) {
      state.electricity = false;
      state.boilersAvailable = 0;
      state.heatRejectionShare = 0;
      state.evChargers = 0;
    }
    return state;
  };

  // ── inputs: the baseline's, and the scenario's weather and use of the space ──
  const realWeather = weather?.status === 'ok' ? weather.data : null;
  const baseInputs = buildInputs({ fromMs: start - WHATIF_WARMUP_HOURS * HOUR, toMs: end, weather: realWeather });
  const occupancyItems = controlItems.filter((c) => OCCUPANCY_GROUP[c.control]);
  const scenInputs: ModelInputs = weatherItems.length === 0 && occupancyItems.length === 0
    ? baseInputs
    : {
        ...baseInputs,
        points: baseInputs.points.map((p): ModelInputPoint => {
          if (p.t < start) return p;
          let outdoorF = p.outdoorF;
          let solar = p.solar;
          for (const item of weatherItems) {
            const weight = weatherWeight(spanOf(item.id), p.t, w.weatherRampHours);
            if (weight <= 0) continue;
            if (item.design) {
              outdoorF += (designOutdoorF(item.design, p.t) - outdoorF) * weight;
              solar += (designSolar(item.design, p.t) - solar) * weight;
            }
            if (item.offsetF) outdoorF += item.offsetF * weight;
          }
          const occupancy = { ...p.occupancy };
          for (const c of occupancyItems) {
            if (!inSpan(spanOf(c.id), p.t)) continue;
            // Scaled from the typical schedule each time, so the last item in the list is the one that stands.
            for (const kind of USES_OF[OCCUPANCY_GROUP[c.control]!]) occupancy[kind] = Math.min(1.5, Math.max(0, p.occupancy[kind] * (c.value / 100)));
          }
          return { ...p, outdoorF, solar, occupancy, origin: outdoorF === p.outdoorF ? p.origin : 'generated' };
        }),
      };

  // ── the two runs ──
  const first = baseInputs.points.findIndex((p) => p.t >= start);
  const states = baseInputs.points.slice(first).map((p) => stateAt(p.t));
  const baseRun = simulate(plant, baseInputs);
  const scenRun = simulate(plant, scenInputs, {
    equipmentAt: (_point, index): StepEquipment | undefined => {
      if (index < first) return undefined;
      const s = states[index - first];
      return {
        boilersAvailable: s.boilersAvailable,
        heatRejectionAvailable: s.heatRejectionShare,
        evChargers: s.evChargers,
        ...(s.gas ? {} : { gasAvailable: false }),
        ...(s.electricity ? {} : { electricityAvailable: false }),
        ...(s.loopLowF !== undefined ? { loopLowF: s.loopLowF } : {}),
        ...(s.loopHighF !== undefined ? { loopHighF: s.loopHighF } : {}),
        ...(s.heatingSetpointF !== undefined ? { heatingSetpointF: s.heatingSetpointF } : {}),
        ...(s.coolingSetpointF !== undefined ? { coolingSetpointF: s.coolingSetpointF } : {}),
      };
    },
  });
  const baseSteps = baseRun.steps.slice(first);
  const scenSteps = scenRun.steps.slice(first);
  const baseRows = baseSteps.map((s) => toRow(s, plant, { boilersAvailable: v.boilerCount, heatRejectionShare: 1 }));
  const scenRows = scenSteps.map((s, i) => toRow(s, plant, states[i]));

  const comparison = compareRuns({
    identical: sameSteps(baseSteps, scenSteps),
    hours,
    baseline: summarise(baseRows, plant, w, STEP_MINUTES),
    scenario: summarise(scenRows, plant, w, STEP_MINUTES),
    scenarioSteps: scenSteps,
    plant,
    w,
  });
  const { baseline: base, scenario: scen } = comparison;

  // ── what is not the model's: the drawing and the alarm rules ──
  const equipment: EquipmentOutcome[] = equipmentItems.map((e) => ({ itemId: e.item.id, from: e.span.from, to: e.span.to, dependencies: e.dependencies }));
  const utilities: UtilityOutcome[] = utilityItems.map((u) => utilityOutcome(building, u.item.id, u.item.utility, u.span.from, u.span.to));
  const sensors: SensorOutcome[] = sensorOutcomes(building, sensorItems, clock);

  // ── every item as it was applied ──
  const loopSetpointChanged = controlItems.some((c) => c.control === 'setpoint.loopLowF' || c.control === 'setpoint.loopHighF');
  const items: AppliedItem[] = config.items.map((item): AppliedItem => {
    const span = spans.get(item.id) ?? null;
    const shared = {
      itemId: item.id, type: item.type, label: itemLabel(item, nameOf), when: whenLabel(item.when),
      from: span?.from ?? end, to: span?.to ?? end,
      ...(item.type === 'equipment' ? { nodeId: item.nodeId } : {}),
      ...(item.type === 'sensor' ? { sensorId: item.sensorId } : {}),
    };
    if (!span) return { ...shared, model: 'no-effect', effect: 'Its time falls after the end of the window, so it does nothing in this run.' };
    switch (item.type) {
      case 'weather': {
        const parts = [
          ...(item.design ? [`a ${DESIGN_WEATHER_INFO[item.design].label.toLowerCase()} design day (${DESIGN_WEATHER_INFO[item.design].detail})`] : []),
          ...(item.offsetF ? [`the outdoor temperature shifted ${item.offsetF > 0 ? '+' : '−'}${Math.abs(item.offsetF)} °F`] : []),
        ];
        return {
          ...shared, model: 'modelled',
          effect: `Scenario weather is generated: ${parts.join(', ')}, eased in over ${w.weatherRampHours} h${span.toEnd ? '' : ' and back out after it ends'}.`,
        };
      }
      case 'equipment': {
        const e = equipmentItems.find((x) => x.item.id === item.id)!;
        return { ...shared, model: e.dependencies.model ? 'modelled' : 'not-modelled', effect: e.dependencies.modelNote };
      }
      case 'utility':
        return { ...shared, model: item.utility === 'water' ? 'not-modelled' : 'partly', effect: utilities.find((u) => u.itemId === item.id)!.modelEffect };
      case 'sensor':
        return { ...shared, model: 'not-modelled', effect: sensors.find((s) => s.itemId === item.id)?.note ?? 'The behaviour model does not react to a sensor reading.' };
      case 'control':
        return item.value === defaults.get(item.control)
          ? { ...shared, model: 'no-effect', effect: 'This is what the baseline already has, so it changes nothing.' }
          : { ...shared, model: 'modelled', effect: `The model runs with: ${controlLabel(item.control, item.value)}.` };
    }
  });
  const changesModel = items.some((i) => i.model === 'modelled' || i.model === 'partly');

  // ── findings ──
  const band = `${v.loopLowF}–${v.loopHighF} °F`;
  const structures = plant.structures.map((s) => ({ id: s.id, name: s.name }));
  const found: SimulationFinding[] = [];
  const add = (f: SimulationFinding) => found.push({ ...f, ...(f.structureIds && f.structureIds.length === 0 ? { structureIds: undefined } : {}) });
  const during = (span: ItemSpan) => (span.from === start && span.toEnd ? '' : ` from ${clock(span.from)} to ${clock(span.to)}`);

  for (const e of equipmentItems) {
    const dep: DependencyResult = e.dependencies;
    const where = dep.structures.length > 0 ? ` Structures touched: ${names(dep.structures.map((s) => shortName(s.name)))}.` : '';
    add({
      id: `dependents:${e.item.id}`,
      severity: dep.redundancy.kind === 'single-feed' ? 'watch' : 'info',
      title: dep.dependents.length === 0
        ? `${dep.node.name} out of service: nothing drawn downstream`
        : `${dep.node.name} out of service: ${plural(dep.dependents.length, 'item')} downstream, ${dep.hardCount} with no other feed`,
      detail: `Per the twin’s drawing. ${dep.redundancy.summary}${where} ${dep.modelNote}`,
      structureIds: dep.structures.map((s) => s.id),
      itemIds: [e.item.id],
    });
  }
  for (const u of utilities) {
    const span = spanOf(u.itemId);
    const label = UTILITY_LABEL[u.utility];
    const where = u.structures.length > 0 ? ` Structures touched: ${names(u.structures.map((s) => shortName(s.name)))}.` : '';
    add({
      id: `utility:${u.itemId}`,
      severity: u.hardCount > 0 ? 'watch' : 'info',
      title: u.dependents.length === 0
        ? `${label} supply lost${during(span)}: nothing drawn downstream`
        : `${label} supply lost${during(span)}: ${plural(u.dependents.length, 'item')} downstream, ${u.hardCount} with no other feed`,
      detail: `Per the twin’s drawing, from ${names(u.sources.map((s) => s.name)) || 'no source drawn'}.${where} ${u.modelEffect}`,
      structureIds: u.structures.map((s) => s.id),
      itemIds: [u.itemId],
    });
  }
  for (const s of sensors) {
    for (const alarm of s.alarms) {
      add({
        id: `sensor-alarm:${s.itemId}:${alarm.faultType}:${alarm.startedAt}`,
        severity: ALARM_SEVERITY[alarm.severity],
        title: `Would raise a ${alarm.severity} alarm: ${alarm.title}`,
        detail: `With ${s.sensorName} ${s.reading.kind === 'offline' ? 'not reporting' : `reading ${s.reading.value} ${s.unit}`} from ${clock(s.from)}, ` +
          `the monitoring rules would raise this at ${clock(Date.parse(alarm.detectedAt))}` +
          (alarm.clearedAt ? ` and clear it at ${clock(Date.parse(alarm.clearedAt))}` : '') +
          `. ${alarm.summary} Nothing is raised by a simulation: no alert is created.`,
        ...(s.structureId ? { structureIds: [s.structureId] } : {}),
        itemIds: [s.itemId],
      });
    }
  }

  // The model's own findings, exactly as a what-if run words them.
  const modelFindings = findingsOf({ comparison, changes: {}, dependencies: null, structures }, plant, w, { clock, changed: changesModel });
  for (const f of modelFindings) {
    if (f.id === 'no-change') {
      // Worded for a saved simulation; "nothing changes the model" is not "nothing is included".
      add(config.items.length === 0
        ? {
            id: 'no-change', severity: 'info', title: 'No difference: this simulation includes nothing yet',
            detail: `Baseline for the ${lengthInWords(hours)}: ${statusLine(base, band, v.boilerCount)}. Add weather, equipment, a lost utility, a sensor reading or a control to see what it would do.`,
          }
        : {
            id: 'no-model-run', severity: 'info', title: 'No model run for what this simulation includes',
            detail: `Nothing in it changes the behaviour model, so the modelled plant is the baseline’s: ${statusLine(base, band, v.boilerCount)}. What the drawing and the alarm rules say is listed with each item.`,
          });
      continue;
    }
    const shortfall = f.id === 'unmet-heating' ? scen.unmetHeating : f.id === 'unmet-cooling' ? scen.unmetCooling : null;
    // The model words a shortfall as the loop running out of range. Where the worst of it falls while the
    // electricity is off, the reason is another: the heat pumps have no power.
    if (shortfall && shortfall.peakAt !== null && powerLost.some((u) => inSpan(u.span, shortfall.peakAt!))) {
      const heating = f.id === 'unmet-heating';
      const short = shortfall;
      const drift = driftText(comparison.affected, heating ? 'heating' : 'cooling');
      const loopToo = heating ? scen.loopMinF <= v.loopTripLowF + 0.05 : scen.loopMaxF >= v.loopTripHighF - 0.05;
      add({
        ...f,
        detail: `With the electricity off the heat pumps do not run, so no ${heating ? 'heating' : 'cooling'} is delivered: ` +
          `up to ${int(short.peakKbtuH)} kBtu/h (${int(short.peakSharePct)} % of the ${heating ? 'heating' : 'cooling'} load) goes unmet for ${one(short.hours)} h, ` +
          `${shortfallSpan(short, clock)}, worst at ${clock(short.peakAt!)}.` +
          (loopToo ? ` That includes hours in which the loop itself was too ${heating ? 'cold to heat from' : 'warm to cool into'}.` : '') +
          drift.text,
        itemIds: powerLost.map((u) => u.item.id),
      });
      continue;
    }
    // A long window reads better in days than in hours.
    const inDays = lengthInWords(hours).endsWith('days');
    add(inDays ? { ...f, title: f.title.replace(`the ${hours} h`, `the ${lengthInWords(hours)}`), detail: f.detail.replace(`the next ${hours} h`, `the ${lengthInWords(hours)}`) } : f);
  }
  for (const s of sensors) {
    if (s.alarms.length > 0) continue;
    add({ id: `sensor-quiet:${s.itemId}`, severity: 'info', title: `${s.sensorName}: no alarm would be raised`, detail: s.note, itemIds: [s.itemId] });
  }

  // ── what this run could not follow: each is a finding of its own ──
  const limits: Array<{ id: string; title: string; text: string; itemIds: string[] }> = [];
  const unmodelled = equipmentItems.filter((e) => !e.dependencies.model);
  if (unmodelled.length > 0) {
    limits.push({
      id: 'limit:equipment', title: 'Equipment the model cannot follow',
      text: `The behaviour model has no counterpart for ${names([...new Set(unmodelled.map((e) => e.dependencies.node.name))])}: taking ${unmodelled.length === 1 ? 'it' : 'them'} out changes none of the modelled figures. Only what the drawing shows downstream is reported.`,
      itemIds: unmodelled.map((e) => e.item.id),
    });
  }
  for (const utility of ['electricity', 'gas', 'water'] as const) {
    const mine = utilities.filter((u) => u.utility === utility);
    if (mine.length === 0) continue;
    limits.push({
      id: `limit:${utility}`, title: `${UTILITY_LABEL[utility]} lost: what the model cannot follow`,
      text: mine[0].limits.join(' '), itemIds: mine.map((u) => u.itemId),
    });
  }
  if (sensors.length > 0) {
    limits.push({
      id: 'limit:sensors', title: 'Sensor readings: what is and is not checked',
      text: 'A forced reading is checked against the monitoring rules only. The behaviour model does not react to it and no other point moves with it. ' +
        'The point’s usual pattern is the twin’s generated telemetry (also for a point fed real readings), and the check covers the first 24 hours of the reading.',
      itemIds: sensors.map((s) => s.itemId),
    });
  }
  if (loopSetpointChanged) {
    limits.push({
      id: 'limit:loop-setpoint', title: 'Hours outside the loop band are counted against the usual band',
      text: `This simulation moves a loop setpoint. "Below" and "above the band" in the findings and the summary still mean the plant’s usual ${band} band, so a loop held at another setpoint on purpose shows as outside it.`,
      itemIds: controlItems.filter((c) => c.control === 'setpoint.loopLowF' || c.control === 'setpoint.loopHighF').map((c) => c.id),
    });
  }
  for (const l of limits) add({ id: l.id, severity: 'info', title: l.title, detail: l.text, itemIds: l.itemIds });

  // Worst first; the bottom line leads the informational ones (as in a what-if run).
  const lead = new Set(['rides-through', 'no-change', 'no-model-run']);
  const findings = found
    .map((f, i) => ({ f, i }))
    .sort((x, y) => RANK[x.f.severity] - RANK[y.f.severity] || Number(lead.has(y.f.id)) - Number(lead.has(x.f.id)) || x.i - y.i)
    .map(({ f }) => {
      const { structureIds, itemIds, ...rest } = f;
      return { ...rest, ...(structureIds ? { structureIds } : {}), ...(itemIds ? { itemIds } : {}) };
    });

  // ── weather: where the baseline's comes from, what the scenario's is ──
  const shownBase = baseInputs.points.slice(first);
  const shownScen = scenInputs.points.slice(first);
  const origins = summariseOrigins(shownBase);
  const weatherText = (item: WeatherItem) => {
    const span = spanOf(item.id);
    const what = item.design
      ? `a ${DESIGN_WEATHER_INFO[item.design as DesignWeather].label.toLowerCase()} design day (${DESIGN_WEATHER_INFO[item.design as DesignWeather].detail})${item.offsetF ? `, shifted ${item.offsetF > 0 ? '+' : '−'}${Math.abs(item.offsetF)} °F` : ''}`
      : `the baseline shifted ${item.offsetF! > 0 ? '+' : '−'}${Math.abs(item.offsetF!)} °F`;
    return `${what}${during(span)}`;
  };
  const scenarioDetail = weatherItems.length === 0
    ? 'Scenario weather is the baseline’s.'
    : `Scenario weather is generated: ${weatherItems.map(weatherText).join('; then ')}, eased in over ${weatherItems.length === 1 ? 'the first ' : ''}${w.weatherRampHours} h.`;

  const resolution = resolutionFor(hours);
  return {
    buildingId: building.id,
    generatedAt: new Date(nowMs).toISOString(),
    config,
    window: { from: start, to: end, hours, label: windowLabel(config.window) },
    stepMinutes: STEP_MINUTES,
    resolution,
    resolutionNote: RESOLUTION_NOTE[resolution],
    items,
    weather: {
      status: origins.overall,
      points: { real: origins.real, forecast: origins.forecast, generated: origins.generated },
      source: weather?.source ?? null,
      error: weather?.status === 'unavailable' ? weather.error : null,
      detail: baselineWeatherDetail(origins.overall, weather?.status === 'unavailable'),
      scenarioChanged: shownScen.some((p, i) => p.outdoorF !== shownBase[i].outdoorF),
      scenarioDetail,
    },
    outputDetail: 'modelled — a simulation, not a measurement',
    plant: {
      loopLowF: v.loopLowF,
      loopHighF: v.loopHighF,
      loopTripLowF: v.loopTripLowF,
      loopTripHighF: v.loopTripHighF,
      boilerCount: v.boilerCount,
      boilerOutputKbtuH: plant.boilerOutputKbtuH,
      heatRejectionKbtuH: plant.heatRejectionKbtuH,
      evChargerCount: v.evChargerCount,
      serviceCapacityKw: w.serviceCapacityKw,
    },
    structures,
    series: packSeries(aggregateSeries(baseRows, scenRows, shownBase.map((p) => p.origin), resolution, STEP_MINUTES), resolution),
    comparison,
    findings,
    equipment,
    utilities,
    sensors,
    limits: limits.map((l) => l.text),
    assumptionsUsed: [...whatIfAssumptionRows(), ...assumptionRows(v)],
  };
}
