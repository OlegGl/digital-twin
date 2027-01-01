/**
 * The consequences of a what-if run in plain words, worst first. Everything is
 * worked out from the comparison of the two runs; nothing here is measured.
 */
import { seattleTime } from '@/lib/model/climate';
import type { PlantParams } from '@/lib/model/types';
import type { WhatIfAssumptionValues } from './assumptions';
import { hasChanges } from './changes';
import type { AffectedStructure, FindingSeverity, RunSummary, ShortfallSummary, WhatIfFinding, WhatIfResponse } from './types';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Thu 3 am", in Seattle time, to the nearest quarter hour. */
export function seattleClock(ms: number): string {
  const time = seattleTime(ms);
  const minutes = Math.round((time.hour * 60) / 15) * 15;
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const weekday = WEEKDAYS[(time.weekday + (minutes >= 24 * 60 ? 1 : 0)) % 7];
  return `${weekday} ${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

const int = (v: number) => Math.round(v).toLocaleString('en-US');
const one = (v: number) => (Math.round(v * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
const hours = (v: number) => `${one(v)} h`;
const signed = (v: number, format: (n: number) => string = int) => `${v >= 0 ? '+' : '−'}${format(Math.abs(v))}`;
const shortName = (name: string) => name.split(' — ')[0];
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const names = (list: string[]) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

const RANK: Record<FindingSeverity, number> = { problem: 0, watch: 1, info: 2 };

/** The parts of a run the findings are worked out from — a `WhatIfResponse` without its findings fits. */
export type FindingsContext = Pick<WhatIfResponse, 'comparison' | 'changes' | 'dependencies' | 'structures'>;

export interface FindingsOptions {
  /** How an instant is written ("Thu 3 am"). Default `seattleClock`; a run longer than a week needs the date too. */
  clock?: (ms: number) => string;
  /** Whether the run changes anything. Default: whether `ctx.changes` has changes. */
  changed?: boolean;
}

/** "between Thu 2 am and Thu 9 am" — when a shortfall happens. */
export function shortfallSpan(s: ShortfallSummary, clock: (ms: number) => string): string {
  if (s.from === null || s.to === null) return '';
  return s.from === s.to ? `at ${clock(s.from)}` : `between ${clock(s.from)} and ${clock(s.to)}`;
}

export function driftText(affected: AffectedStructure[], mode: 'heating' | 'cooling'): { text: string; ids: string[] } {
  const mine = affected.filter((a) => a.mode === mode);
  if (mine.length === 0) return { text: '', ids: [] };
  const worst = [...mine].sort((x, y) => y.driftFPerHour - x.driftFPerHour)[0];
  const direction = mode === 'heating' ? 'cool' : 'warm';
  const end = mode === 'heating' ? 'colder' : 'warmer';
  const listed = mine.map((a) => `${shortName(a.name)} (${int(a.shortfallKbtuH)} kBtu/h)`);
  return {
    text:
      ` Affected: ${names(listed)}.` +
      ` Estimate: rooms would ${direction} by up to about ${one(worst.driftFPerHour)} °F per hour at first (${shortName(worst.name)})` +
      ` and settle roughly ${int(worst.settleF)} °F ${end} than their setpoint if the shortfall lasted.`,
    ids: mine.map((a) => a.id),
  };
}

/** The findings of a run, sorted problem → watch → info. */
export function findingsOf(ctx: FindingsContext, plant: PlantParams, w: WhatIfAssumptionValues, options: FindingsOptions = {}): WhatIfFinding[] {
  const v = plant.values;
  const { baseline: base, scenario: scen, delta, affected, identical, horizonHours } = ctx.comparison;
  const changed = options.changed ?? hasChanges(ctx.changes);
  const clock = options.clock ?? seattleClock;
  const out: WhatIfFinding[] = [];
  const add = (severity: FindingSeverity, id: string, title: string, detail: string, structureIds?: string[]) =>
    out.push({ id, severity, title, detail, ...(structureIds && structureIds.length > 0 ? { structureIds } : {}) });
  const alsoBaseline = (inBaseline: boolean) => (changed && inBaseline ? ' The baseline shows this too.' : '');
  const band = `${v.loopLowF}–${v.loopHighF} °F`;

  // ── equipment out: the drawing's answer ──
  const dep = ctx.dependencies;
  if (dep) {
    const where = dep.structures.length > 0 ? ` Structures touched: ${names(dep.structures.map((s) => shortName(s.name)))}.` : '';
    add(
      dep.redundancy.kind === 'single-feed' ? 'watch' : 'info',
      'dependents',
      dep.dependents.length === 0
        ? `${dep.node.name} out of service: nothing drawn downstream`
        : `${dep.node.name} out of service: ${plural(dep.dependents.length, 'item')} downstream, ${dep.hardCount} with no other feed`,
      `Per the twin’s drawing. ${dep.redundancy.summary}${where} ${dep.modelNote}`,
      dep.structures.map((s) => s.id),
    );
  }

  // ── heating and cooling that goes unmet ──
  if (scen.unmetHeating.hours > 0) {
    const drift = driftText(affected, 'heating');
    add(
      'problem', 'unmet-heating',
      `Heating falls short by up to ${int(scen.unmetHeating.peakKbtuH)} kBtu/h`,
      `The loop falls to ${one(scen.loopMinF)} °F and reaches the ${v.loopTripLowF} °F at which heat pumps can no longer heat from it: ` +
        `up to ${int(scen.unmetHeating.peakKbtuH)} kBtu/h (${int(scen.unmetHeating.peakSharePct)} % of the heating load) goes unmet for ${hours(scen.unmetHeating.hours)}, ${shortfallSpan(scen.unmetHeating, clock)}, worst at ${clock(scen.unmetHeating.peakAt!)}.` +
        drift.text + alsoBaseline(base.unmetHeating.hours > 0),
      drift.ids,
    );
  } else if (scen.hoursBelowBand > 0) {
    add(
      'watch', 'loop-low',
      `Loop falls ${one(scen.maxBelowBandF)} °F below its ${v.loopLowF} °F setpoint`,
      `The loop is below its ${band} band for ${hours(scen.hoursBelowBand)}, lowest ${one(scen.loopMinF)} °F at ${clock(scen.loopMinAt)}. ` +
        `That is still above the ${v.loopTripLowF} °F at which heat pumps stop heating, so no heating goes unmet.` + alsoBaseline(base.hoursBelowBand > 0),
    );
  }
  if (scen.unmetCooling.hours > 0) {
    const drift = driftText(affected, 'cooling');
    add(
      'problem', 'unmet-cooling',
      `Cooling falls short by up to ${int(scen.unmetCooling.peakKbtuH)} kBtu/h`,
      `The loop rises to ${one(scen.loopMaxF)} °F and reaches the ${v.loopTripHighF} °F above which heat pumps can no longer cool into it: ` +
        `up to ${int(scen.unmetCooling.peakKbtuH)} kBtu/h (${int(scen.unmetCooling.peakSharePct)} % of the cooling load) goes unmet for ${hours(scen.unmetCooling.hours)}, ${shortfallSpan(scen.unmetCooling, clock)}, worst at ${clock(scen.unmetCooling.peakAt!)}.` +
        drift.text + alsoBaseline(base.unmetCooling.hours > 0),
      drift.ids,
    );
  } else if (scen.hoursAboveBand > 0) {
    add(
      'watch', 'loop-high',
      `Loop rises ${one(scen.maxAboveBandF)} °F above its ${v.loopHighF} °F setpoint`,
      `The loop is above its ${band} band for ${hours(scen.hoursAboveBand)}, highest ${one(scen.loopMaxF)} °F at ${clock(scen.loopMaxAt)}. ` +
        `That is still below the ${v.loopTripHighF} °F at which heat pumps stop cooling, so no cooling goes unmet.` + alsoBaseline(base.hoursAboveBand > 0),
    );
  }

  // ── boilers needed against boilers in service ──
  const boilersTouched = scen.boilersAvailableMin < v.boilerCount || scen.boilersNeededPeak !== base.boilersNeededPeak;
  if (changed && boilersTouched && scen.boilersNeededPeak > 0) {
    const inService = scen.boilersAvailableMin;
    const needText = `The loads call for up to ${scen.boilersNeededPeak} of the ${v.boilerCount} boilers (baseline: ${base.boilersNeededPeak})`;
    if (scen.boilersSpareMin < 0) {
      add(
        scen.unmetHeating.hours > 0 ? 'problem' : 'watch', 'boilers',
        `${plural(-scen.boilersSpareMin, 'boiler')} short at the worst hour`,
        `${needText}; ${inService} ${inService === 1 ? 'is' : 'are'} in service when it matters. ` +
          (scen.unmetHeating.hours > 0
            ? 'The water in the loop covers the gap only briefly.'
            : 'The heat stored in the loop covers the gap this time, but there is nothing in reserve.'),
      );
    } else if (scen.boilersSpareMin === 0) {
      add(
        'watch', 'boilers',
        'No spare boiler',
        `${needText}; with ${inService} in service every one of them is needed at the worst hour. There is no N+1 margin: one more failure and heating falls short.`,
      );
    } else {
      add(
        'info', 'boilers',
        `${plural(scen.boilersSpareMin, 'boiler')} spare`,
        `${needText}; at least ${scen.boilersSpareMin} of those in service ${scen.boilersSpareMin === 1 ? 'stays' : 'stay'} spare at every hour, so the N+1 margin holds.`,
      );
    }
  }

  // ── heat rejection needed against capacity in service ──
  const rejectionTouched = scen.heatRejectionCapacityMinKbtuH < plant.heatRejectionKbtuH - 1e-6
    || Math.abs(scen.heatRejectionNeededPeakKbtuH - base.heatRejectionNeededPeakKbtuH) > 1;
  if (changed && rejectionTouched && scen.heatRejectionNeededPeakKbtuH > 0) {
    const cap = scen.heatRejectionCapacityMinKbtuH;
    const need = scen.heatRejectionNeededPeakKbtuH;
    const capText = `${int(cap)} kBtu/h in service (${int((cap / plant.heatRejectionKbtuH) * 100)} % of the installed ${int(plant.heatRejectionKbtuH)})`;
    if (scen.heatRejectionSpareMinKbtuH < 0) {
      add(
        scen.unmetCooling.hours > 0 ? 'problem' : 'watch', 'heat-rejection',
        `Heat rejection ${int(-scen.heatRejectionSpareMinKbtuH)} kBtu/h short at the worst hour`,
        `The loads put up to ${int(need)} kBtu/h into the loop; ${capText}. ` +
          (scen.unmetCooling.hours > 0 ? 'The water in the loop absorbs the difference only briefly.' : 'The loop absorbs the difference this time by warming up.') +
          (base.heatRejectionSpareMinKbtuH < 0 ? ' The baseline is short too: the installed capacity is an inferred figure.' : ''),
      );
    } else if (need > 0.9 * cap) {
      add('watch', 'heat-rejection', 'Heat rejection close to its limit', `The loads put up to ${int(need)} kBtu/h into the loop; ${capText}: less than 10 % to spare.`);
    } else if (scen.heatRejectionCapacityMinKbtuH < plant.heatRejectionKbtuH - 1e-6) {
      add('info', 'heat-rejection', 'Heat rejection keeps up', `The loads put up to ${int(need)} kBtu/h into the loop; ${capText} is enough.`);
    }
  }

  // ── electric demand ──
  const servicePct = ctx.comparison.serviceLoadPct;
  if (Math.abs(delta.peakKw) >= 1 || servicePct >= 90) {
    const biggest = ctx.structures
      .map((s) => ({ name: shortName(s.name), d: delta.peakKwByStructure[s.id] ?? 0 }))
      .filter((s) => Math.abs(s.d) >= 1)
      .sort((x, y) => Math.abs(y.d) - Math.abs(x.d))
      .slice(0, 3);
    const severity: FindingSeverity = servicePct > 100 ? 'problem' : servicePct >= 90 ? 'watch' : 'info';
    add(
      severity, 'electric-peak',
      Math.abs(delta.peakKw) >= 1
        ? `Peak electric demand ${signed(delta.peakKw)} kW (${signed(delta.peakKwPct, one)} %)`
        : `Peak electric demand at ${int(servicePct)} % of the service`,
      `Peak ${int(scen.peakKw)} kW at ${clock(scen.peakKwAt)}, against ${int(base.peakKw)} kW in the baseline. ` +
        `That is ${int(servicePct)} % of an assumed ${int(w.serviceCapacityKw)} kW service (estimate)` +
        (servicePct > 100 ? ' — more than the service can carry.' : servicePct >= 90 ? ' — close to its limit.' : '.') +
        (biggest.length > 0 ? ` By structure (each at its own peak): ${names(biggest.map((s) => `${s.name} ${signed(s.d)} kW`))}.` : ''),
    );
  }

  // ── gas and electricity over the horizon ──
  if (Math.abs(delta.gasTherms) >= 1 || Math.abs(delta.electricityKwh) >= 10) {
    add(
      'info', 'energy',
      `Over the ${horizonHours} h: gas ${signed(delta.gasTherms)} therms, electricity ${signed(delta.electricityKwh)} kWh`,
      `Gas ${int(scen.gasTherms)} therms (${signed(delta.gasPct, one)} %), electricity ${int(scen.electricityKwh)} kWh (${signed(delta.electricityPct, one)} %) against the baseline. ` +
        `About $${int(Math.abs(delta.costUsd))} ${delta.costUsd >= 0 ? 'more' : 'less'} at assumed prices of $${w.electricityUsdPerKwh}/kWh and $${w.gasUsdPerTherm}/therm (estimate; demand charges left out).` +
        (scen.unmetHeating.hours + scen.unmetCooling.hours > 0 ? ' Part of the difference is load that was not served.' : ''),
    );
  }

  // ── the bottom line when nothing is wrong ──
  const trouble = out.some((f) => f.severity !== 'info');
  if (!changed) {
    add(
      'info', 'no-change',
      'No difference: nothing is changed from the baseline',
      `Baseline for the next ${horizonHours} h: ${statusLine(base, band, v.boilerCount)}. Pick a preset or change a control to see what it would do.`,
    );
  } else if (identical && dep && !dep.model) {
    add(
      'info', 'no-model-run',
      'No model run for this equipment',
      'The behaviour model has no counterpart for this equipment, so the modelled plant below is the baseline’s. What the drawing shows downstream is what this outage tells.',
    );
  } else if (identical) {
    add(
      'info', 'rides-through',
      'The plant rides through this',
      `The plant rides through this without any modelled figure moving over the next ${horizonHours} h: ${statusLine(scen, band, v.boilerCount)}.`,
    );
  } else if (!trouble) {
    add(
      'info', 'rides-through',
      'The plant rides through this',
      `The plant rides through this: ${statusLine(scen, band, v.boilerCount)}.`,
    );
  }

  // Worst first; the bottom line leads the informational ones.
  const lead = new Set(['rides-through', 'no-change', 'no-model-run']);
  return out
    .map((f, i) => ({ f, i }))
    .sort((x, y) => RANK[x.f.severity] - RANK[y.f.severity] || Number(lead.has(y.f.id)) - Number(lead.has(x.f.id)) || x.i - y.i)
    .map(({ f }) => f);
}

/** A run in one line: the loop against its band, unmet load, boilers, peak demand. */
export function statusLine(s: RunSummary, band: string, boilerCount: number): string {
  const loop = s.hoursOutsideBand === 0
    ? `the loop stays within its ${band} band (${one(s.loopMinF)}–${one(s.loopMaxF)} °F)`
    : `the loop is outside its ${band} band for ${hours(s.hoursOutsideBand)} (${one(s.loopMinF)}–${one(s.loopMaxF)} °F)`;
  const unmet = s.unmetHeating.hours + s.unmetCooling.hours === 0 ? 'no heating or cooling goes unmet' : 'some heating or cooling goes unmet';
  const boilers = s.boilersNeededPeak > 0
    ? `the loads call for up to ${s.boilersNeededPeak} of ${boilerCount} boilers with ${s.boilersSpareMin >= 0 ? `${s.boilersSpareMin} spare` : `${-s.boilersSpareMin} short`}`
    : 'no boiler is needed';
  return `${loop}, ${unmet}, ${boilers}, and electric demand peaks at ${int(s.peakKw)} kW`;
}
