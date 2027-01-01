/**
 * A what-if run: the behaviour model twice over the same hours — once as things
 * are (the baseline) and once with the changes — and the two compared.
 *
 * Both runs share the warm-up before now, so they start from the same loop
 * temperature; every change takes effect from now on. Pure and deterministic:
 * the same building, weather, time and changes give the same answer. Nothing
 * here fetches, stores or touches the alerts.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { SourceResult, WeatherData } from '@/lib/realworld/types';
import { assumptionRows, type AssumptionValues } from '@/lib/model/assumptions';
import { generatedSolar, seattleTime } from '@/lib/model/climate';
import { buildInputs, STEP_MINUTES, summariseOrigins } from '@/lib/model/inputs';
import { buildPlant } from '@/lib/model/plant';
import { simulate } from '@/lib/model/simulate';
import type { ModelInputPoint, ModelInputs, ModelStep, PlantParams, StepEquipment, UseKind } from '@/lib/model/types';
import { whatIfAssumptionRows, whatIfAssumptionValues, type WhatIfAssumptionValues } from './assumptions';
import {
  DEFAULT_WHATIF_HOURS, DESIGN_WEATHER_INFO, MAX_WHATIF_HOURS, describeChanges, normaliseChanges,
  type DesignWeather, type OccupancyGroup, type WhatIfChanges,
} from './changes';
import { dependentsOf, equipmentChanges, type DependencyResult } from './dependencies';
import { findingsOf } from './findings';
import type {
  AffectedStructure, RunSummary, ShortfallSummary, WhatIfComparison, WhatIfInputRow, WhatIfResponse, WhatIfRow,
} from './types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Hours simulated before now so both runs start from a settled loop (as the model's own API does). */
export const WHATIF_WARMUP_HOURS = 12;
/** The loop counts as outside its band beyond this much, so rounding at a setpoint does not. */
const BAND_TOLERANCE_F = 0.05;
/** A shortfall smaller than this is rounding, not a consequence. */
const SHORTFALL_FLOOR_KBTU_H = 0.5;

/** A change that cannot be applied to this building (more boilers out than it has, …). */
export class WhatIfInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WhatIfInputError';
  }
}

const round = (v: number, digits: number) => {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
};

// ─── scenario inputs ─────────────────────────────────────────────────────────

/** Outdoor temperature of a design day: lowest at about 3 am Seattle time, highest at about 3 pm. */
export function designOutdoorF(kind: DesignWeather, ms: number): number {
  const { lowF, highF } = DESIGN_WEATHER_INFO[kind];
  return (lowF + highF) / 2 + ((highF - lowF) / 2) * Math.cos((2 * Math.PI * (seattleTime(ms).hour - 15)) / 24);
}

/** Sun of the season a design day belongs to: mid-January for the cold snap, late July for the heat wave. */
export function designSolar(kind: DesignWeather, ms: number): number {
  const year = new Date(ms).getUTCFullYear();
  const day = kind === 'cold-snap' ? Date.UTC(year, 0, 15) : Date.UTC(year, 6, 21);
  return generatedSolar(day + (((ms % DAY) + DAY) % DAY));
}

const USES_OF: Record<OccupancyGroup, UseKind[]> = { hotel: ['hotel'], homes: ['residential'], shops: ['grocery', 'retail'] };

/**
 * The baseline inputs with the scenario's weather and use of the space applied
 * from `nowMs` on. Weather is eased in over the ramp; a point whose outdoor
 * temperature changed is marked 'generated'.
 */
export function scenarioInputs(inputs: ModelInputs, changes: WhatIfChanges, nowMs: number, rampHours: number): ModelInputs {
  const c = normaliseChanges(changes);
  if (!c.weather && !c.outdoorOffsetF && !c.occupancyPct) return inputs;
  const scale: Partial<Record<UseKind, number>> = {};
  for (const group of Object.keys(USES_OF) as OccupancyGroup[]) {
    const pct = c.occupancyPct?.[group];
    if (pct !== undefined) for (const kind of USES_OF[group]) scale[kind] = pct / 100;
  }
  const points = inputs.points.map((p): ModelInputPoint => {
    if (p.t < nowMs) return p;
    const w = rampHours > 0 ? Math.min(1, (p.t - nowMs) / (rampHours * HOUR)) : 1;
    let outdoorF = p.outdoorF;
    let solar = p.solar;
    if (c.weather) {
      outdoorF += (designOutdoorF(c.weather, p.t) - outdoorF) * w;
      solar += (designSolar(c.weather, p.t) - solar) * w;
    }
    if (c.outdoorOffsetF) outdoorF += c.outdoorOffsetF * w;
    const occupancy = { ...p.occupancy };
    for (const kind of Object.keys(scale) as UseKind[]) occupancy[kind] = Math.min(1.5, Math.max(0, p.occupancy[kind] * scale[kind]!));
    return { ...p, outdoorF, solar, occupancy, origin: outdoorF === p.outdoorF ? p.origin : 'generated' };
  });
  return { ...inputs, points };
}

// ─── summaries ───────────────────────────────────────────────────────────────

/** Equipment in service at one step, as a row reports it. */
export interface RowEquipment {
  boilersAvailable: number;
  heatRejectionShare: number;
}
type Equipment = RowEquipment;

/** One model step as a what-if row (full precision; see `roundRow`). */
export function toRow(step: ModelStep, plant: PlantParams, equipment: Equipment): WhatIfRow {
  const v = plant.values;
  const fromLoop = step.heatingKbtuH * (1 - 1 / v.copHeating);
  const toLoop = step.coolingKbtuH * (1 + 1 / v.copCooling);
  return {
    t: step.t,
    outdoorF: step.outdoorF,
    loopSupplyF: step.loopSupplyF,
    loopReturnF: step.loopReturnF,
    heatingKbtuH: step.heatingKbtuH,
    coolingKbtuH: step.coolingKbtuH,
    unmetHeatingKbtuH: step.unmetHeatingKbtuH,
    unmetCoolingKbtuH: step.unmetCoolingKbtuH,
    boilersFiring: step.boilersFiring,
    boilersAvailable: equipment.boilersAvailable,
    boilersNeeded: Math.max(0, Math.ceil((fromLoop - toLoop) / plant.boilerOutputKbtuH - 1e-9)),
    heatRejectedKbtuH: step.heatRejectedKbtuH,
    heatRejectionCapacityKbtuH: plant.heatRejectionKbtuH * equipment.heatRejectionShare,
    heatRejectionNeededKbtuH: Math.max(0, toLoop - fromLoop),
    gasThermsH: step.gasThermsH,
    electricKw: step.electricKw,
    structureKw: Object.fromEntries(Object.entries(step.structures).map(([id, s]) => [id, s.electricKw])),
  };
}

function shortfall(rows: WhatIfRow[], dtH: number, pick: (r: WhatIfRow) => [unmet: number, load: number]): ShortfallSummary {
  const s: ShortfallSummary = { peakKbtuH: 0, peakAt: null, peakSharePct: 0, hours: 0, totalKbtu: 0, from: null, to: null };
  for (const r of rows) {
    const [unmet, load] = pick(r);
    if (unmet < SHORTFALL_FLOOR_KBTU_H) continue;
    s.hours += dtH;
    s.totalKbtu += unmet * dtH;
    s.from ??= r.t;
    s.to = r.t;
    if (unmet > s.peakKbtuH) {
      s.peakKbtuH = unmet;
      s.peakAt = r.t;
      s.peakSharePct = load > 0 ? (unmet / load) * 100 : 0;
    }
  }
  return s;
}

export function summarise(rows: WhatIfRow[], plant: PlantParams, w: WhatIfAssumptionValues, stepMinutes: number): RunSummary {
  const v = plant.values;
  const dtH = stepMinutes / 60;
  const first = rows[0];
  const s: RunSummary = {
    loopMinF: first.loopSupplyF, loopMinAt: first.t, loopMaxF: first.loopSupplyF, loopMaxAt: first.t,
    hoursBelowBand: 0, hoursAboveBand: 0, hoursOutsideBand: 0, maxBelowBandF: 0, maxAboveBandF: 0,
    unmetHeating: shortfall(rows, dtH, (r) => [r.unmetHeatingKbtuH, r.heatingKbtuH]),
    unmetCooling: shortfall(rows, dtH, (r) => [r.unmetCoolingKbtuH, r.coolingKbtuH]),
    boilersFiringPeak: 0, boilersNeededPeak: 0, boilersAvailableMin: Infinity, boilersSpareMin: Infinity,
    heatRejectionNeededPeakKbtuH: 0, heatRejectionCapacityMinKbtuH: Infinity, heatRejectionSpareMinKbtuH: Infinity,
    peakKw: -Infinity, peakKwAt: first.t, peakKwByStructure: {},
    electricityKwh: 0, gasTherms: 0, costUsd: 0,
  };
  for (const r of rows) {
    if (r.loopSupplyF < s.loopMinF) { s.loopMinF = r.loopSupplyF; s.loopMinAt = r.t; }
    if (r.loopSupplyF > s.loopMaxF) { s.loopMaxF = r.loopSupplyF; s.loopMaxAt = r.t; }
    if (r.loopSupplyF < v.loopLowF - BAND_TOLERANCE_F) s.hoursBelowBand += dtH;
    if (r.loopSupplyF > v.loopHighF + BAND_TOLERANCE_F) s.hoursAboveBand += dtH;
    s.boilersFiringPeak = Math.max(s.boilersFiringPeak, r.boilersFiring);
    s.boilersNeededPeak = Math.max(s.boilersNeededPeak, r.boilersNeeded);
    s.boilersAvailableMin = Math.min(s.boilersAvailableMin, r.boilersAvailable);
    s.boilersSpareMin = Math.min(s.boilersSpareMin, r.boilersAvailable - r.boilersNeeded);
    s.heatRejectionNeededPeakKbtuH = Math.max(s.heatRejectionNeededPeakKbtuH, r.heatRejectionNeededKbtuH);
    s.heatRejectionCapacityMinKbtuH = Math.min(s.heatRejectionCapacityMinKbtuH, r.heatRejectionCapacityKbtuH);
    s.heatRejectionSpareMinKbtuH = Math.min(s.heatRejectionSpareMinKbtuH, r.heatRejectionCapacityKbtuH - r.heatRejectionNeededKbtuH);
    if (r.electricKw > s.peakKw) { s.peakKw = r.electricKw; s.peakKwAt = r.t; }
    for (const [id, kw] of Object.entries(r.structureKw)) s.peakKwByStructure[id] = Math.max(s.peakKwByStructure[id] ?? 0, kw);
    s.electricityKwh += r.electricKw * dtH;
    s.gasTherms += r.gasThermsH * dtH;
  }
  s.hoursOutsideBand = s.hoursBelowBand + s.hoursAboveBand;
  s.maxBelowBandF = Math.max(0, v.loopLowF - s.loopMinF);
  s.maxAboveBandF = Math.max(0, s.loopMaxF - v.loopHighF);
  if (s.maxBelowBandF <= BAND_TOLERANCE_F) s.maxBelowBandF = 0;
  if (s.maxAboveBandF <= BAND_TOLERANCE_F) s.maxAboveBandF = 0;
  s.costUsd = s.electricityKwh * w.electricityUsdPerKwh + s.gasTherms * w.gasUsdPerTherm;
  return s;
}

/**
 * Each structure's share of the largest shortfall, with two estimates of what
 * its rooms would do: how fast they drift at first (shortfall ÷ heat stored
 * indoors per °F) and where they would settle if it lasted (shortfall ÷ heat
 * lost per °F through envelope and outdoor air).
 */
export function affectedBy(
  mode: 'heating' | 'cooling', summary: ShortfallSummary, steps: ModelStep[], plant: PlantParams, w: WhatIfAssumptionValues,
): AffectedStructure[] {
  if (summary.peakAt === null) return [];
  const step = steps.find((s) => s.t === summary.peakAt);
  if (!step) return [];
  const v = plant.values;
  const total = mode === 'heating' ? step.heatingKbtuH : step.coolingKbtuH;
  if (total <= 0) return [];
  const share = summary.peakKbtuH / total;
  const ua: Record<UseKind, number> = { hotel: v.uaHotel, residential: v.uaResidential, grocery: v.uaGrocery, retail: v.uaRetail, garage: 0 };
  return plant.structures
    .flatMap((s): AffectedStructure[] => {
      const load = mode === 'heating' ? step.structures[s.id]?.heatingKbtuH ?? 0 : step.structures[s.id]?.coolingKbtuH ?? 0;
      const short = load * share;
      if (short < SHORTFALL_FLOOR_KBTU_H) return [];
      const conditioned = s.uses.filter((u) => u.kind !== 'garage');
      const lossPerF = conditioned.reduce((sum, u) => sum + (u.areaSqFt * ua[u.kind]) / 1000, 0);
      const storedPerF = conditioned.reduce((sum, u) => sum + (u.areaSqFt * w.indoorMassBtuPerSqFtF) / 1000, 0);
      return [{
        id: s.id, name: s.name, mode, shortfallKbtuH: short,
        driftFPerHour: storedPerF > 0 ? short / storedPerF : 0,
        settleF: lossPerF > 0 ? short / lossPerF : 0,
      }];
    })
    .sort((x, y) => y.shortfallKbtuH - x.shortfallKbtuH);
}

/** The two summaries side by side: what moved, who is affected, and how loaded the service is. */
export function compareRuns({ identical, hours, baseline, scenario, scenarioSteps, plant, w }: {
  /** True when the scenario's steps equal the baseline's. */
  identical: boolean;
  hours: number;
  baseline: RunSummary;
  scenario: RunSummary;
  scenarioSteps: ModelStep[];
  plant: PlantParams;
  w: WhatIfAssumptionValues;
}): WhatIfComparison {
  const pctOf = (delta: number, base: number) => (base > 0 ? (delta / base) * 100 : 0);
  return {
    identical,
    horizonHours: hours,
    baseline,
    scenario,
    delta: {
      peakKw: scenario.peakKw - baseline.peakKw,
      peakKwPct: pctOf(scenario.peakKw - baseline.peakKw, baseline.peakKw),
      peakKwByStructure: Object.fromEntries(plant.structures.map((s) => [s.id, (scenario.peakKwByStructure[s.id] ?? 0) - (baseline.peakKwByStructure[s.id] ?? 0)])),
      electricityKwh: scenario.electricityKwh - baseline.electricityKwh,
      electricityPct: pctOf(scenario.electricityKwh - baseline.electricityKwh, baseline.electricityKwh),
      gasTherms: scenario.gasTherms - baseline.gasTherms,
      gasPct: pctOf(scenario.gasTherms - baseline.gasTherms, baseline.gasTherms),
      costUsd: scenario.costUsd - baseline.costUsd,
      loopMinF: scenario.loopMinF - baseline.loopMinF,
      loopMaxF: scenario.loopMaxF - baseline.loopMaxF,
      hoursOutsideBand: scenario.hoursOutsideBand - baseline.hoursOutsideBand,
    },
    affected: [
      ...affectedBy('heating', scenario.unmetHeating, scenarioSteps, plant, w),
      ...affectedBy('cooling', scenario.unmetCooling, scenarioSteps, plant, w),
    ],
    serviceLoadPct: (scenario.peakKw / w.serviceCapacityKw) * 100,
  };
}

/** One line on where the baseline's outdoor temperature comes from. */
export function baselineWeatherDetail(overall: 'real' | 'mixed' | 'generated', sourceUnavailable: boolean): string {
  return overall === 'real'
    ? 'Baseline outdoor temperature is real: observed now, then the published forecast.'
    : overall === 'mixed'
      ? 'Baseline outdoor temperature is real where it is published (observed now, then the forecast) and generated from a Seattle climate profile beyond the forecast.'
      : sourceUnavailable
        ? 'The weather source is not answering: the baseline outdoor temperature is generated from a Seattle climate profile.'
        : 'Baseline outdoor temperature is generated from a Seattle climate profile.';
}

/** A row rounded the way a response carries it. */
export function roundRow(r: WhatIfRow): WhatIfRow {
  return {
    ...r,
    outdoorF: round(r.outdoorF, 1),
    loopSupplyF: round(r.loopSupplyF, 2),
    loopReturnF: round(r.loopReturnF, 2),
    heatingKbtuH: round(r.heatingKbtuH, 1),
    coolingKbtuH: round(r.coolingKbtuH, 1),
    unmetHeatingKbtuH: round(r.unmetHeatingKbtuH, 1),
    unmetCoolingKbtuH: round(r.unmetCoolingKbtuH, 1),
    heatRejectedKbtuH: round(r.heatRejectedKbtuH, 1),
    heatRejectionCapacityKbtuH: round(r.heatRejectionCapacityKbtuH, 1),
    heatRejectionNeededKbtuH: round(r.heatRejectionNeededKbtuH, 1),
    gasThermsH: round(r.gasThermsH, 2),
    electricKw: round(r.electricKw, 1),
    structureKw: Object.fromEntries(Object.entries(r.structureKw).map(([id, kw]) => [id, round(kw, 1)])),
  };
}

// ─── the run ─────────────────────────────────────────────────────────────────

export interface RunWhatIfArgs {
  building: BuildingConfig;
  /** Result of the weather source, or null when it was not asked. */
  weather: SourceResult<WeatherData> | null;
  nowMs: number;
  /** Hours simulated from now on. */
  hours?: number;
  changes?: WhatIfChanges;
  /** Changes to the model's own assumptions, applied to both runs. */
  assumptions?: Partial<AssumptionValues>;
}

/**
 * Baseline and scenario over the same hours, their comparison and its findings.
 *
 * @throws WhatIfInputError for a change the building cannot take;
 * @throws UnknownNodeError when `changes.equipmentOut` names no node of the building.
 */
export function runWhatIf({ building, weather, nowMs, hours = DEFAULT_WHATIF_HOURS, changes: rawChanges = {}, assumptions }: RunWhatIfArgs): WhatIfResponse {
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_WHATIF_HOURS) {
    throw new WhatIfInputError(`hours must be a whole number from 1 to ${MAX_WHATIF_HOURS}`);
  }
  const plant = buildPlant(building, assumptions);
  const v = plant.values;
  const w = whatIfAssumptionValues();
  const changes = normaliseChanges(rawChanges);

  // Equipment out, per the drawing; and what the model makes of it.
  const dependencies: DependencyResult | null = changes.equipmentOut
    ? dependentsOf(building, changes.equipmentOut.nodeId, changes.equipmentOut.units)
    : null;
  if (dependencies && changes.equipmentOut?.units && dependencies.node.units && changes.equipmentOut.units > dependencies.node.units.count) {
    throw new WhatIfInputError(`${dependencies.node.name} has ${dependencies.node.units.count} ${dependencies.node.units.unitName}s, not ${changes.equipmentOut.units}`);
  }
  if ((changes.boilersOut ?? 0) > v.boilerCount) {
    throw new WhatIfInputError(`boilersOut must be from 0 to ${v.boilerCount}: the block has ${v.boilerCount} boilers`);
  }
  const equipment = equipmentChanges(dependencies?.model ?? null);
  const boilersOut = Math.min(v.boilerCount, (changes.boilersOut ?? 0) + (equipment.boilersOut ?? 0));
  const rejectionShare = ((changes.heatRejectionPct ?? 100) / 100) * ((equipment.heatRejectionPct ?? 100) / 100);
  const extraChargers = changes.extraEvChargers ?? 0;
  const equipmentChanged = boilersOut > 0 || rejectionShare < 1 || equipment.chargersOut > 0;

  const step = STEP_MINUTES * 60_000;
  const now = Math.floor(nowMs / step) * step;
  const end = now + hours * HOUR;
  const outage = equipmentChanged
    ? changes.window
      ? { from: now + changes.window.startHours * HOUR, to: Math.min(end, now + (changes.window.startHours + changes.window.durationHours) * HOUR) }
      : { from: now, to: end }
    : null;
  const out = (t: number) => outage !== null && t >= outage.from && (t < outage.to || outage.to === end);
  const scenarioEquipment = (t: number): Equipment & { evChargers: number } =>
    t < now
      ? { boilersAvailable: v.boilerCount, heatRejectionShare: 1, evChargers: v.evChargerCount }
      : {
          boilersAvailable: out(t) ? v.boilerCount - boilersOut : v.boilerCount,
          heatRejectionShare: out(t) ? rejectionShare : 1,
          evChargers: Math.max(0, v.evChargerCount + extraChargers - (out(t) ? equipment.chargersOut : 0)),
        };

  const realWeather = weather?.status === 'ok' ? weather.data : null;
  const baseInputs = buildInputs({ fromMs: now - WHATIF_WARMUP_HOURS * HOUR, toMs: end, weather: realWeather });
  const scenInputs = scenarioInputs(baseInputs, changes, now, w.weatherRampHours);

  const baseRun = simulate(plant, baseInputs);
  const scenRun = simulate(plant, scenInputs, {
    equipmentAt: (point): StepEquipment | undefined => {
      if (point.t < now) return undefined;
      const e = scenarioEquipment(point.t);
      return { boilersAvailable: e.boilersAvailable, heatRejectionAvailable: e.heatRejectionShare, evChargers: e.evChargers };
    },
  });

  const first = baseInputs.points.findIndex((p) => p.t >= now);
  const baseSteps = baseRun.steps.slice(first);
  const scenSteps = scenRun.steps.slice(first);
  const baseRows = baseSteps.map((s) => toRow(s, plant, { boilersAvailable: v.boilerCount, heatRejectionShare: 1 }));
  const scenRows = scenSteps.map((s) => toRow(s, plant, scenarioEquipment(s.t)));

  const baseline = summarise(baseRows, plant, w, STEP_MINUTES);
  const scenario = summarise(scenRows, plant, w, STEP_MINUTES);
  const comparison = compareRuns({
    identical: JSON.stringify(baseSteps) === JSON.stringify(scenSteps),
    hours, baseline, scenario, scenarioSteps: scenSteps, plant, w,
  });

  const shownBase = baseInputs.points.slice(first);
  const shownScen = scenInputs.points.slice(first);
  const origins = summariseOrigins(shownBase);
  const weatherChanged = shownScen.some((p, i) => p.outdoorF !== shownBase[i].outdoorF);
  const weatherDetail = baselineWeatherDetail(origins.overall, weather?.status === 'unavailable');
  const scenarioDetail = changes.weather
    ? `Scenario weather is generated: a ${DESIGN_WEATHER_INFO[changes.weather].label.toLowerCase()} design day (${DESIGN_WEATHER_INFO[changes.weather].detail})${changes.outdoorOffsetF ? `, shifted ${changes.outdoorOffsetF > 0 ? '+' : '−'}${Math.abs(changes.outdoorOffsetF)} °F` : ''}, eased in over the first ${w.weatherRampHours} h.`
    : changes.outdoorOffsetF
      ? `Scenario weather is generated: the baseline shifted ${changes.outdoorOffsetF > 0 ? '+' : '−'}${Math.abs(changes.outdoorOffsetF)} °F, eased in over the first ${w.weatherRampHours} h.`
      : 'Scenario weather is the baseline’s.';

  const inputRow = (p: ModelInputPoint): WhatIfInputRow => ({
    t: p.t,
    outdoorF: round(p.outdoorF, 1),
    origin: p.origin,
    solar: round(p.solar, 3),
    occupancy: Object.fromEntries(Object.entries(p.occupancy).map(([k, o]) => [k, round(o, 3)])) as Record<UseKind, number>,
  });
  const outRow = roundRow;

  const response: Omit<WhatIfResponse, 'findings'> = {
    buildingId: building.id,
    generatedAt: new Date(nowMs).toISOString(),
    nowMs: now,
    stepMinutes: STEP_MINUTES,
    hours,
    changes,
    changeList: describeChanges(changes, dependencies?.node.name),
    outage: changes.window ? outage : null,
    weather: {
      status: origins.overall,
      points: { real: origins.real, forecast: origins.forecast, generated: origins.generated },
      source: weather?.source ?? null,
      error: weather?.status === 'unavailable' ? weather.error : null,
      detail: weatherDetail,
    },
    inputs: {
      baseline: shownBase.map(inputRow),
      scenario: shownScen.map(inputRow),
      weatherChanged,
      scenarioDetail,
      scheduleOrigin: 'generated',
    },
    outputDetail: 'modelled — what-if scenario, not a measurement',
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
    structures: plant.structures.map((s) => ({ id: s.id, name: s.name })),
    baseline: { rows: baseRows.map(outRow) },
    scenario: { rows: scenRows.map(outRow) },
    comparison,
    dependencies,
    assumptionsUsed: [...whatIfAssumptionRows(), ...assumptionRows(v)],
  };
  return { ...response, findings: findingsOf(response, plant, w) };
}
