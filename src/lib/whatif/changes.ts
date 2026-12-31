/**
 * The changes a what-if run can make, how they are validated, named, kept in a
 * URL and offered as presets. Shared by the API and the page; nothing here runs
 * the model.
 */
import { z } from 'zod';
import { seattleTime } from '@/lib/model/climate';
import { WHATIF_ASSUMPTIONS } from './assumptions';

export const DEFAULT_WHATIF_HOURS = 48;
export const MAX_WHATIF_HOURS = 168;

export const DESIGN_WEATHER = ['cold-snap', 'heat-wave'] as const;
export type DesignWeather = (typeof DESIGN_WEATHER)[number];

export const OCCUPANCY_GROUPS = ['hotel', 'homes', 'shops'] as const;
export type OccupancyGroup = (typeof OCCUPANCY_GROUPS)[number];

const pct = z.number().min(0).max(150);

export const WhatIfChangesSchema = z
  .object({
    /** A named design condition replacing the outdoor temperature (and the sun of the season it belongs to). */
    weather: z.enum(DESIGN_WEATHER).optional(),
    /** Outdoor temperature shifted by this many °F (on top of `weather`, when both are given). */
    outdoorOffsetF: z.number().min(-40).max(40).optional(),
    /** Loop boilers out of service. */
    boilersOut: z.number().int().min(0).max(40).optional(),
    /** Heat-rejection capacity in service, percent of the installed capacity. */
    heatRejectionPct: z.number().min(0).max(100).optional(),
    /** DC fast chargers added to the garage. */
    extraEvChargers: z.number().int().min(0).max(100).optional(),
    /** Use of the space, percent of the typical schedule: hotel floors, homes, shops (grocery and retail). */
    occupancyPct: z.object({ hotel: pct.optional(), homes: pct.optional(), shops: pct.optional() }).strict().optional(),
    /** When equipment is out: from `startHours` after now, for `durationHours`. Without it: from now to the end. */
    window: z
      .object({ startHours: z.number().min(0).max(MAX_WHATIF_HOURS), durationHours: z.number().positive().max(MAX_WHATIF_HOURS) })
      .strict()
      .optional(),
    /** One piece of equipment of the twin taken out of service; `units` for a node that stands for several. */
    equipmentOut: z.object({ nodeId: z.string().min(1).max(120), units: z.number().int().min(1).max(64).optional() }).strict().optional(),
  })
  .strict();

export type WhatIfChanges = z.infer<typeof WhatIfChangesSchema>;

/** The same changes without the ones that change nothing (0 °F, 100 %, an outage window with no outage). */
export function normaliseChanges(raw: WhatIfChanges): WhatIfChanges {
  const out: WhatIfChanges = {};
  if (raw.weather) out.weather = raw.weather;
  if (raw.outdoorOffsetF) out.outdoorOffsetF = raw.outdoorOffsetF;
  if (raw.boilersOut) out.boilersOut = raw.boilersOut;
  if (raw.heatRejectionPct !== undefined && raw.heatRejectionPct < 100) out.heatRejectionPct = raw.heatRejectionPct;
  if (raw.extraEvChargers) out.extraEvChargers = raw.extraEvChargers;
  const occ: NonNullable<WhatIfChanges['occupancyPct']> = {};
  for (const g of OCCUPANCY_GROUPS) {
    const v = raw.occupancyPct?.[g];
    if (v !== undefined && v !== 100) occ[g] = v;
  }
  if (Object.keys(occ).length > 0) out.occupancyPct = occ;
  if (raw.equipmentOut) out.equipmentOut = { nodeId: raw.equipmentOut.nodeId, ...(raw.equipmentOut.units ? { units: raw.equipmentOut.units } : {}) };
  if (raw.window && (out.boilersOut || out.heatRejectionPct !== undefined || out.equipmentOut)) out.window = { ...raw.window };
  return out;
}

export function hasChanges(changes: WhatIfChanges): boolean {
  return Object.keys(normaliseChanges(changes)).length > 0;
}

// ─── names ───────────────────────────────────────────────────────────────────

const A = WHATIF_ASSUMPTIONS;
export const DESIGN_WEATHER_INFO: Record<DesignWeather, { label: string; lowF: number; highF: number; detail: string }> = {
  'cold-snap': {
    label: 'Cold snap',
    lowF: A.coldSnapLowF.value,
    highF: A.coldSnapHighF.value,
    detail: `${A.coldSnapLowF.value} °F overnight low, ${A.coldSnapHighF.value} °F afternoon high, January sun`,
  },
  'heat-wave': {
    label: 'Heat wave',
    lowF: A.heatWaveLowF.value,
    highF: A.heatWaveHighF.value,
    detail: `${A.heatWaveHighF.value} °F afternoon high, ${A.heatWaveLowF.value} °F overnight low, July sun`,
  },
};

const OCCUPANCY_LABEL: Record<OccupancyGroup, string> = { hotel: 'Hotel use', homes: 'Use of the homes', shops: 'Use of the shops' };
const signedInt = (v: number) => `${v > 0 ? '+' : '−'}${Math.abs(v)}`;
const hoursText = (h: number) => `${Math.round(h * 10) / 10} h`;

export type ChangeKey = 'weather' | 'outdoorOffsetF' | 'boilersOut' | 'heatRejectionPct' | 'extraEvChargers' | `occupancy-${OccupancyGroup}` | 'window' | 'equipmentOut';

export interface ChangeChip {
  key: ChangeKey;
  label: string;
}

/** What differs from the baseline, one short label each, in a fixed order. */
export function describeChanges(raw: WhatIfChanges, equipmentName?: string | null): ChangeChip[] {
  const c = normaliseChanges(raw);
  const chips: ChangeChip[] = [];
  if (c.equipmentOut) {
    chips.push({ key: 'equipmentOut', label: `Out of service: ${equipmentName ?? c.equipmentOut.nodeId}${c.equipmentOut.units ? ` (${c.equipmentOut.units} unit${c.equipmentOut.units === 1 ? '' : 's'})` : ''}` });
  }
  if (c.weather) chips.push({ key: 'weather', label: `${DESIGN_WEATHER_INFO[c.weather].label}: ${DESIGN_WEATHER_INFO[c.weather].lowF}–${DESIGN_WEATHER_INFO[c.weather].highF} °F` });
  if (c.outdoorOffsetF) chips.push({ key: 'outdoorOffsetF', label: `Outdoor ${signedInt(c.outdoorOffsetF)} °F` });
  if (c.boilersOut) chips.push({ key: 'boilersOut', label: `${c.boilersOut} boiler${c.boilersOut === 1 ? '' : 's'} out` });
  if (c.heatRejectionPct !== undefined) chips.push({ key: 'heatRejectionPct', label: `Heat rejection at ${c.heatRejectionPct} %` });
  if (c.extraEvChargers) chips.push({ key: 'extraEvChargers', label: `+${c.extraEvChargers} EV charger${c.extraEvChargers === 1 ? '' : 's'}` });
  for (const g of OCCUPANCY_GROUPS) {
    const v = c.occupancyPct?.[g];
    if (v !== undefined) chips.push({ key: `occupancy-${g}`, label: `${OCCUPANCY_LABEL[g]} ${v} %` });
  }
  if (c.window) {
    chips.push({
      key: 'window',
      label: c.window.startHours > 0
        ? `Outage starts in ${hoursText(c.window.startHours)}, lasts ${hoursText(c.window.durationHours)}`
        : `Outage lasts ${hoursText(c.window.durationHours)}`,
    });
  }
  return chips;
}

/** The changes without the one a chip stands for. */
export function removeChange(raw: WhatIfChanges, key: ChangeKey): WhatIfChanges {
  const c: WhatIfChanges = { ...raw, occupancyPct: raw.occupancyPct ? { ...raw.occupancyPct } : undefined };
  if (key.startsWith('occupancy-')) {
    delete c.occupancyPct?.[key.slice('occupancy-'.length) as OccupancyGroup];
  } else {
    delete c[key as Exclude<ChangeKey, `occupancy-${OccupancyGroup}`>];
  }
  return normaliseChanges(c);
}

// ─── URL ─────────────────────────────────────────────────────────────────────

/** Query parameter of each change; a run is fully described by its query string. */
const PARAM = {
  weather: 'wx', outdoorOffsetF: 'dt', boilersOut: 'b', heatRejectionPct: 'hr', extraEvChargers: 'ev',
  hotel: 'hotel', homes: 'homes', shops: 'shops', windowStart: 'ws', windowDuration: 'wd', node: 'node', units: 'units', hours: 'h',
} as const;

export interface WhatIfQuery {
  changes: WhatIfChanges;
  hours: number;
}

/** Reads a run from a query string. Anything missing, malformed or out of range is left out. */
export function queryToRun(params: { get(name: string): string | null }): WhatIfQuery {
  const num = (name: string): number | undefined => {
    const raw = params.get(name);
    if (raw === null || raw.trim() === '') return undefined;
    const v = Number(raw);
    return Number.isFinite(v) ? v : undefined;
  };
  const candidate: Record<string, unknown> = {};
  const wx = params.get(PARAM.weather);
  if (wx) candidate.weather = wx;
  const put = (key: string, v: number | undefined) => { if (v !== undefined) candidate[key] = v; };
  put('outdoorOffsetF', num(PARAM.outdoorOffsetF));
  put('boilersOut', num(PARAM.boilersOut));
  put('heatRejectionPct', num(PARAM.heatRejectionPct));
  put('extraEvChargers', num(PARAM.extraEvChargers));
  const occ: Record<string, number> = {};
  for (const g of OCCUPANCY_GROUPS) {
    const v = num(PARAM[g]);
    if (v !== undefined) occ[g] = v;
  }
  if (Object.keys(occ).length > 0) candidate.occupancyPct = occ;
  const wd = num(PARAM.windowDuration);
  if (wd !== undefined) candidate.window = { startHours: num(PARAM.windowStart) ?? 0, durationHours: wd };
  const node = params.get(PARAM.node);
  if (node) {
    const units = num(PARAM.units);
    candidate.equipmentOut = { nodeId: node, ...(units !== undefined ? { units } : {}) };
  }
  // Keep every part that is valid on its own, so one bad parameter does not void a shared link.
  const changes: WhatIfChanges = {};
  for (const [key, value] of Object.entries(candidate)) {
    const parsed = WhatIfChangesSchema.safeParse({ [key]: value });
    if (parsed.success) Object.assign(changes, parsed.data);
  }
  const h = num(PARAM.hours);
  const hours = h !== undefined && Number.isInteger(h) && h >= 1 && h <= MAX_WHATIF_HOURS ? h : DEFAULT_WHATIF_HOURS;
  return { changes: normaliseChanges(changes), hours };
}

/** The query string of a run (without "?"); empty for the baseline at the default horizon. */
export function runToQuery({ changes, hours }: WhatIfQuery): string {
  const c = normaliseChanges(changes);
  const q = new URLSearchParams();
  if (c.equipmentOut) {
    q.set(PARAM.node, c.equipmentOut.nodeId);
    if (c.equipmentOut.units) q.set(PARAM.units, String(c.equipmentOut.units));
  }
  if (c.weather) q.set(PARAM.weather, c.weather);
  if (c.outdoorOffsetF) q.set(PARAM.outdoorOffsetF, String(c.outdoorOffsetF));
  if (c.boilersOut) q.set(PARAM.boilersOut, String(c.boilersOut));
  if (c.heatRejectionPct !== undefined) q.set(PARAM.heatRejectionPct, String(c.heatRejectionPct));
  if (c.extraEvChargers) q.set(PARAM.extraEvChargers, String(c.extraEvChargers));
  for (const g of OCCUPANCY_GROUPS) {
    const v = c.occupancyPct?.[g];
    if (v !== undefined) q.set(PARAM[g], String(v));
  }
  if (c.window) {
    if (c.window.startHours > 0) q.set(PARAM.windowStart, String(c.window.startHours));
    q.set(PARAM.windowDuration, String(c.window.durationHours));
  }
  if (hours !== DEFAULT_WHATIF_HOURS) q.set(PARAM.hours, String(hours));
  return q.toString();
}

// ─── presets ─────────────────────────────────────────────────────────────────

/**
 * The coming night as an outage window: from 8 pm Seattle time (now, when the
 * night has already begun) to 8 am. Hours are whole, counted from `nowMs`.
 */
export function tonightWindow(nowMs: number): { startHours: number; durationHours: number } {
  const hour = seattleTime(nowMs).hour;
  if (hour >= 20) return { startHours: 0, durationHours: Math.max(1, Math.round(32 - hour)) };
  if (hour < 6) return { startHours: 0, durationHours: Math.max(1, Math.round(8 - hour)) };
  return { startHours: Math.max(0, Math.round(20 - hour)), durationHours: 12 };
}

export interface WhatIfPreset {
  id: string;
  label: string;
  /** One line under the button's name. */
  hint: string;
  changes: (nowMs: number) => WhatIfChanges;
}

export const WHATIF_PRESETS: WhatIfPreset[] = [
  {
    id: 'cold-snap-2-boilers',
    label: 'Cold snap, 2 boilers out',
    hint: `${A.coldSnapLowF.value} °F nights with six of eight boilers`,
    changes: () => ({ weather: 'cold-snap', boilersOut: 2 }),
  },
  {
    id: 'cold-snap-4-boilers',
    label: 'Cold snap, 4 boilers out',
    hint: `${A.coldSnapLowF.value} °F nights with half the boilers`,
    changes: () => ({ weather: 'cold-snap', boilersOut: 4 }),
  },
  {
    id: 'heat-wave-half-rejection',
    label: 'Heat wave, half heat rejection',
    hint: `${A.heatWaveHighF.value} °F afternoons with one of two tower cells`,
    changes: () => ({ weather: 'heat-wave', heatRejectionPct: 50 }),
  },
  {
    id: 'six-more-chargers',
    label: 'Six more EV chargers',
    hint: 'Twelve DC fast chargers in the garage',
    changes: () => ({ extraEvChargers: 6 }),
  },
  {
    id: 'sold-out-weekend',
    label: 'Sold-out weekend',
    hint: 'Hotel at 130 %, shops at 120 % of a typical day',
    changes: () => ({ occupancyPct: { hotel: 130, shops: 120 } }),
  },
  {
    id: 'lose-boiler-tonight',
    label: 'Lose one boiler tonight',
    hint: 'One boiler out from 8 pm to 8 am',
    changes: (nowMs) => ({ boilersOut: 1, window: tonightWindow(nowMs) }),
  },
];
