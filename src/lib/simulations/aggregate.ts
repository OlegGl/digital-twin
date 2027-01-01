/**
 * The rows a run keeps. A short run keeps every 15-minute step; a longer one
 * keeps hours or Seattle calendar days, each row holding what is honest for
 * the measure: mean and lowest / highest for temperatures, mean and peak for
 * rates (kW, kBtu/h, therms/h), totals for energy (kWh, therms, kBtu). Totals
 * of the rows add up to the run's totals. Pure.
 */
import type { InputOrigin } from '@/lib/model/types';
import type { WhatIfRow } from '@/lib/whatif/types';
import type { Level, RunResolution, SeriesRow, SeriesSide, SeriesTable, Spread } from './types';
import { HOUR, seattleDayIndex } from './window';

const round = (v: number, digits: number) => {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
};

/** Which stored row a step belongs to. */
function bucketOf(t: number, resolution: RunResolution): number {
  if (resolution === '15min') return t;
  if (resolution === 'hour') return Math.floor(t / HOUR);
  return seattleDayIndex(t);
}

function sideOf(rows: WhatIfRow[], from: number, to: number, dtH: number): SeriesSide {
  const n = to - from;
  const spread = (pick: (r: WhatIfRow) => number, digits: number): Spread => {
    let sum = 0, min = Infinity, max = -Infinity;
    for (let i = from; i < to; i++) {
      const v = pick(rows[i]);
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { mean: round(sum / n, digits), min: round(min, digits), max: round(max, digits) };
  };
  const level = (pick: (r: WhatIfRow) => number, digits: number): Level => {
    let sum = 0, peak = -Infinity;
    for (let i = from; i < to; i++) {
      const v = pick(rows[i]);
      sum += v;
      if (v > peak) peak = v;
    }
    return { mean: round(sum / n, digits), peak: round(peak, digits) };
  };
  const total = (pick: (r: WhatIfRow) => number, digits: number): number => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += pick(rows[i]) * dtH;
    return round(sum, digits);
  };
  const most = (pick: (r: WhatIfRow) => number): number => {
    let v = -Infinity;
    for (let i = from; i < to; i++) v = Math.max(v, pick(rows[i]));
    return v;
  };
  const least = (pick: (r: WhatIfRow) => number): number => {
    let v = Infinity;
    for (let i = from; i < to; i++) v = Math.min(v, pick(rows[i]));
    return v;
  };
  const structureKw: Record<string, number> = {};
  for (const id of Object.keys(rows[from].structureKw)) structureKw[id] = level((r) => r.structureKw[id] ?? 0, 1).mean;
  return {
    outdoorF: spread((r) => r.outdoorF, 1),
    loopSupplyF: spread((r) => r.loopSupplyF, 2),
    loopReturnF: spread((r) => r.loopReturnF, 2).mean,
    heatingKbtuH: level((r) => r.heatingKbtuH, 1),
    coolingKbtuH: level((r) => r.coolingKbtuH, 1),
    unmetHeatingKbtuH: level((r) => r.unmetHeatingKbtuH, 1),
    unmetCoolingKbtuH: level((r) => r.unmetCoolingKbtuH, 1),
    heatRejectedKbtuH: level((r) => r.heatRejectedKbtuH, 1),
    heatRejectionCapacityMinKbtuH: round(least((r) => r.heatRejectionCapacityKbtuH), 1),
    heatRejectionNeededPeakKbtuH: round(most((r) => r.heatRejectionNeededKbtuH), 1),
    boilersFiringPeak: most((r) => r.boilersFiring),
    boilersAvailableMin: least((r) => r.boilersAvailable),
    boilersNeededPeak: most((r) => r.boilersNeeded),
    electricKw: level((r) => r.electricKw, 1),
    gasThermsH: level((r) => r.gasThermsH, 2),
    electricityKwh: total((r) => r.electricKw, 2),
    gasTherms: total((r) => r.gasThermsH, 3),
    unmetHeatingKbtu: total((r) => r.unmetHeatingKbtuH, 1),
    unmetCoolingKbtu: total((r) => r.unmetCoolingKbtuH, 1),
    structureKw,
  };
}

/**
 * The stored rows of a run from its full-precision 15-minute rows.
 * `baseline`, `scenario` and `origins` are parallel: one entry per model step.
 */
export function aggregateSeries(
  baseline: WhatIfRow[], scenario: WhatIfRow[], origins: InputOrigin[], resolution: RunResolution, stepMinutes: number,
): SeriesRow[] {
  const dtH = stepMinutes / 60;
  const out: SeriesRow[] = [];
  let from = 0;
  while (from < baseline.length) {
    const bucket = bucketOf(baseline[from].t, resolution);
    let to = from + 1;
    while (to < baseline.length && bucketOf(baseline[to].t, resolution) === bucket) to++;
    let weatherOrigin: SeriesRow['weatherOrigin'] = origins[from];
    for (let i = from + 1; i < to; i++) if (origins[i] !== weatherOrigin) weatherOrigin = 'mixed';
    out.push({
      t: baseline[from].t,
      steps: to - from,
      weatherOrigin,
      baseline: sideOf(baseline, from, to, dtH),
      scenario: sideOf(scenario, from, to, dtH),
    });
    from = to;
  }
  return out;
}

// ─── packing: one array per measure ──────────────────────────────────────────

const ORIGIN_LETTER: Record<SeriesRow['weatherOrigin'], string> = { real: 'r', forecast: 'f', generated: 'g', mixed: 'm' };
const ORIGIN_OF: Record<string, SeriesRow['weatherOrigin']> = { r: 'real', f: 'forecast', g: 'generated', m: 'mixed' };
/** Columns that equal ".mean" when a row is a single step. */
const SAME_AS_MEAN = /\.(min|max|peak)$/;

function flatten(side: SeriesSide): Array<[path: string, value: number]> {
  const out: Array<[string, number]> = [];
  for (const [key, value] of Object.entries(side)) {
    if (typeof value === 'number') out.push([key, value]);
    else for (const [sub, v] of Object.entries(value as Record<string, number>)) out.push([`${key}.${sub}`, v]);
  }
  return out;
}

function packSide(rows: SeriesRow[], side: 'baseline' | 'scenario', singleStep: boolean): Record<string, number[]> {
  const columns: Record<string, number[]> = {};
  rows.forEach((row, i) => {
    for (const [path, value] of flatten(row[side])) {
      if (singleStep && SAME_AS_MEAN.test(path)) continue;
      (columns[path] ??= new Array<number>(rows.length).fill(0))[i] = value;
    }
  });
  return columns;
}

/** Rows as a table of columns — what a run stores and sends. */
export function packSeries(rows: SeriesRow[], resolution: RunResolution): SeriesTable {
  const singleStep = resolution === '15min';
  return {
    rows: rows.length,
    t: rows.map((r) => r.t),
    steps: rows.map((r) => r.steps),
    weatherOrigin: rows.map((r) => ORIGIN_LETTER[r.weatherOrigin]).join(''),
    baseline: packSide(rows, 'baseline', singleStep),
    scenario: packSide(rows, 'scenario', singleStep),
  };
}

function unpackSide(columns: Record<string, number[]>, i: number): SeriesSide {
  const side: Record<string, number | Record<string, number>> = {};
  for (const [path, values] of Object.entries(columns)) {
    const dot = path.indexOf('.');
    if (dot < 0) side[path] = values[i];
    else ((side[path.slice(0, dot)] ??= {}) as Record<string, number>)[path.slice(dot + 1)] = values[i];
  }
  // A single-step row was stored without the columns that equal its mean.
  const spread = (key: 'outdoorF' | 'loopSupplyF') => {
    const v = side[key] as Partial<Spread> & { mean: number };
    side[key] = { mean: v.mean, min: v.min ?? v.mean, max: v.max ?? v.mean };
  };
  const level = (key: string) => {
    const v = side[key] as Partial<Level> & { mean: number };
    side[key] = { mean: v.mean, peak: v.peak ?? v.mean };
  };
  spread('outdoorF');
  spread('loopSupplyF');
  for (const key of ['heatingKbtuH', 'coolingKbtuH', 'unmetHeatingKbtuH', 'unmetCoolingKbtuH', 'heatRejectedKbtuH', 'electricKw', 'gasThermsH']) level(key);
  side.structureKw ??= {};
  return side as unknown as SeriesSide;
}

/** The stored table as one object per row. */
export function unpackSeries(table: SeriesTable): SeriesRow[] {
  return table.t.map((t, i) => ({
    t,
    steps: table.steps[i],
    weatherOrigin: ORIGIN_OF[table.weatherOrigin[i]] ?? 'generated',
    baseline: unpackSide(table.baseline, i),
    scenario: unpackSide(table.scenario, i),
  }));
}
