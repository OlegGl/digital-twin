/** The pure logic of the run-and-results screen: the time axis, the data table, grouping and wording. */
import { describe, expect, it } from 'vitest';
import {
  cellDiffers, countsInWords, failureOf, figure, groupChips, initialMeasureIds, measuresFor, mergeRuns, momentWords, pageOf, pageWith,
  rowSpanWords, rowTimeWords, seattleParts, shadedSpans, tableRows, timeAxis, worstFirst,
} from '@/components/simulations/results/logic';
import { SimulationApiError } from '@/lib/simulations/client';
import type { RunHeader, SeriesRow, SeriesSide } from '@/lib/simulations/types';
import { addSeattleMonths, seattleMidnight } from '@/lib/simulations/window';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('Seattle time in words', () => {
  it('reads the wall clock in winter and in summer', () => {
    // 1 Jan 2026 08:00 UTC is midnight in Seattle (UTC−8); 1 Jul 2026 07:00 UTC is midnight (UTC−7).
    expect(seattleParts(Date.UTC(2026, 0, 1, 8))).toMatchObject({ year: 2026, month: 0, day: 1, hour: 0, minute: 0, weekday: 4 });
    expect(seattleParts(Date.UTC(2026, 6, 1, 7))).toMatchObject({ month: 6, day: 1, hour: 0 });
  });

  it('always names the date and the year', () => {
    const t = seattleMidnight('2026-01-02');
    expect(momentWords(t)).toBe('Fri 2 Jan 2026, 12 am');
    expect(momentWords(t + 3.25 * HOUR)).toBe('Fri 2 Jan 2026, 3:15 am');
    expect(momentWords(t + 15 * HOUR)).toBe('Fri 2 Jan 2026, 3 pm');
    expect(rowTimeWords(t, 'day')).toBe('Fri 2 Jan 2026');
    expect(rowTimeWords(t + HOUR, 'hour')).toBe('Fri 2 Jan 2026, 1 am');
    expect(rowSpanWords(t, 'day')).toBe('Fri 2 Jan 2026 — the whole day');
    expect(rowSpanWords(t + HOUR, 'hour')).toBe('Fri 2 Jan 2026, 1 am — the hour from then');
    expect(rowSpanWords(t + HOUR, '15min')).toBe('Fri 2 Jan 2026, 1 am');
  });
});

describe('the time axis of a chart', () => {
  const labels = (from: number, to: number, max?: number) => {
    const axis = timeAxis(from, to, max);
    return { unit: axis.unit, step: axis.step, dated: axis.dated, labels: axis.ticks.map(axis.format) };
  };

  it('48 hours from mid-morning: half days, with the date at each midnight', () => {
    const from = seattleMidnight('2027-01-01') + 11 * HOUR;
    expect(labels(from, from + 48 * HOUR)).toEqual({ unit: 'hour', step: 12, dated: true, labels: ['12 pm', 'Sat 2 Jan', '12 pm', 'Sun 3 Jan'] });
  });

  it('a few hours: times of day on round hours', () => {
    const from = seattleMidnight('2027-01-01') + 9.25 * HOUR;
    const six = labels(from, from + 6 * HOUR);
    expect(six.unit).toBe('hour');
    expect(six.dated).toBe(false);
    expect(six.labels).toEqual(['10 am', '11 am', '12 pm', '1 pm', '2 pm', '3 pm']);
    expect(labels(from, from + 6 * HOUR, 4).labels).toEqual(['10 am', '12 pm', '2 pm']);
    const one = labels(from, from + HOUR);
    expect(one).toMatchObject({ unit: 'minute', step: 15 });
    expect(one.labels).toEqual(['9:15 am', '9:30 am', '9:45 am', '10 am', '10:15 am']);
  });

  it('a week and a fortnight: dates, never a bare weekday', () => {
    const from = seattleMidnight('2026-03-02');
    expect(labels(from, from + 7 * DAY).labels).toEqual(['2 Mar', '4 Mar', '6 Mar', '8 Mar']);
    const fortnight = labels(from, from + 14 * DAY);
    expect(fortnight).toMatchObject({ unit: 'day', step: 7, dated: true });
    expect(fortnight.labels).toEqual(['2 Mar', '9 Mar', '16 Mar']);
  });

  it('three months: the months with the year, or the 1st and 15th where there is room', () => {
    const from = seattleMidnight('2026-01-01');
    const to = addSeattleMonths(from, 3);
    expect(labels(from, to)).toEqual({ unit: 'month', step: 1, dated: true, labels: ['Jan 2026', 'Feb', 'Mar', 'Apr'] });
    expect(labels(from, to, 8)).toMatchObject({ unit: 'half-month', labels: ['1 Jan', '15 Jan', '1 Feb', '15 Feb', '1 Mar', '15 Mar', '1 Apr'] });
  });

  it('a year: every other month, the year on the first tick and on each January', () => {
    const from = seattleMidnight('2025-11-01');
    const year = labels(from, addSeattleMonths(from, 12));
    expect(year).toMatchObject({ unit: 'month', step: 3, dated: true });
    expect(year.labels).toEqual(['Nov 2025', 'Feb', 'May', 'Aug', 'Nov']);
    expect(labels(from, addSeattleMonths(from, 12), 8).labels).toEqual(['Nov 2025', 'Jan 2026', 'Mar', 'May', 'Jul', 'Sep', 'Nov']);
  });

  it('ticks stay inside the run, in order, and on Seattle midnights across a clock change', () => {
    const from = seattleMidnight('2026-03-05'); // the clocks go forward on 8 March
    const axis = timeAxis(from, from + 6 * DAY);
    expect(axis.ticks.every((t) => t >= from && t <= from + 6 * DAY)).toBe(true);
    expect([...axis.ticks].sort((a, b) => a - b)).toEqual(axis.ticks);
    for (const t of axis.ticks) expect(seattleParts(t)).toMatchObject({ hour: 0, minute: 0 });
    expect(axis.ticks.length).toBeLessThanOrEqual(6);
  });

  it('never returns more ticks than asked for, whatever the length', () => {
    const from = seattleMidnight('2026-01-01') + 7 * HOUR;
    for (const hours of [1, 2, 5, 12, 24, 36, 48, 72, 168, 336, 720, 2160, 4380, 8784]) {
      for (const max of [4, 6, 8]) {
        const axis = timeAxis(from, from + hours * HOUR, max);
        expect(axis.ticks.length, `${hours} h, max ${max}`).toBeLessThanOrEqual(max);
        expect(axis.ticks.length, `${hours} h, max ${max}`).toBeGreaterThanOrEqual(1);
        if (hours > 36) expect(axis.dated, `${hours} h is dated`).toBe(true);
      }
    }
  });
});

describe('the shaded spans of a chart', () => {
  const window = { from: 0, to: 100 };
  it('shades items that apply to part of the window and merges what overlaps', () => {
    expect(shadedSpans([
      { from: 10, to: 20, model: 'modelled' },
      { from: 15, to: 30, model: 'partly' },
      { from: 30, to: 35, model: 'modelled' },
      { from: 60, to: 200, model: 'modelled' },
    ], window)).toEqual([{ from: 10, to: 35 }, { from: 60, to: 100 }]);
  });
  it('shades nothing for whole-window items and for items the model does not follow', () => {
    expect(shadedSpans([
      { from: 0, to: 100, model: 'modelled' },
      { from: 10, to: 20, model: 'not-modelled' },
      { from: 10, to: 20, model: 'no-effect' },
    ], window)).toEqual([]);
  });
});

const side = (over: Partial<SeriesSide> = {}): SeriesSide => ({
  outdoorF: { mean: 40, min: 38, max: 42 }, loopSupplyF: { mean: 65, min: 65, max: 65 }, loopReturnF: 70,
  heatingKbtuH: { mean: 100, peak: 120 }, coolingKbtuH: { mean: 0, peak: 0 },
  unmetHeatingKbtuH: { mean: 0, peak: 0 }, unmetCoolingKbtuH: { mean: 0, peak: 0 }, heatRejectedKbtuH: { mean: 0, peak: 0 },
  heatRejectionCapacityMinKbtuH: 1000, heatRejectionNeededPeakKbtuH: 0,
  boilersFiringPeak: 3, boilersAvailableMin: 8, boilersNeededPeak: 3,
  electricKw: { mean: 900, peak: 950 }, gasThermsH: { mean: 50, peak: 55 },
  electricityKwh: 900, gasTherms: 50, unmetHeatingKbtu: 0, unmetCoolingKbtu: 0, structureKw: { aria: 300 },
  ...over,
});
const row = (t: number, scenario: Partial<SeriesSide> = {}): SeriesRow => ({ t, steps: 4, weatherOrigin: 'generated', baseline: side(), scenario: side(scenario) });

describe('the data table', () => {
  const structures = [{ id: 'aria', name: 'Aria Tower — 1 Hotel Seattle' }];

  it('offers lowest / highest / peak columns only when a row is more than one step', () => {
    const quarter = measuresFor('15min', structures).map((m) => m.id);
    const hourly = measuresFor('hour', structures).map((m) => m.id);
    expect(quarter).not.toContain('loop-min');
    expect(quarter).not.toContain('kw-peak');
    expect(hourly).toEqual(expect.arrayContaining(['loop-min', 'loop-max', 'kw-peak', 'outdoor-min']));
    expect(hourly).toContain('kw-aria');
    expect(measuresFor('hour', structures).find((m) => m.id === 'kw-aria')?.label).toBe('Aria Tower');
    expect(new Set(hourly).size).toBe(hourly.length);
    expect(initialMeasureIds(measuresFor('day', structures))).toEqual(['outdoor', 'loop', 'unmet-heating', 'boilers-firing', 'kw', 'gas']);
  });

  it('marks and filters the rows in which the two sides differ — in any measure, shown or not', () => {
    const measures = measuresFor('hour', structures);
    const rows = [
      row(0),
      row(1, { structureKw: { aria: 310 } }), // differs only in a measure that is not shown at first
      row(2),
      row(3, { loopSupplyF: { mean: 60, min: 45, max: 65 } }),
    ];
    const all = tableRows(rows, measures, false);
    expect(all.differing).toBe(2);
    expect(all.rows.map((r) => r.differs)).toEqual([false, true, false, true]);
    const only = tableRows(rows, measures, true);
    expect(only.rows.map((r) => r.index)).toEqual([1, 3]);
    const loop = measures.find((m) => m.id === 'loop')!;
    expect(cellDiffers(rows[3], loop)).toBe(true);
    expect(cellDiffers(rows[1], loop)).toBe(false);
  });

  it('pages, and brings a page that does not exist back inside', () => {
    const items = Array.from({ length: 2160 }, (_, i) => i);
    expect(pageOf(items, 1, 50)).toMatchObject({ page: 1, pages: 44, first: 1, last: 50, total: 2160 });
    expect(pageOf(items, 44, 50)).toMatchObject({ page: 44, first: 2151, last: 2160 });
    expect(pageOf(items, 44, 50).items).toHaveLength(10);
    expect(pageOf(items, 99, 50).page).toBe(44);
    expect(pageOf(items, 0, 50).page).toBe(1);
    expect(pageOf(items, Number.NaN, 50).page).toBe(1);
    expect(pageOf([], 3, 50)).toMatchObject({ page: 1, pages: 1, first: 0, last: 0, total: 0, items: [] });
    expect(pageWith(0, 50)).toBe(1);
    expect(pageWith(49, 50)).toBe(1);
    expect(pageWith(50, 50)).toBe(2);
    expect(pageOf(items, pageWith(733, 50), 50).items).toContain(733);
  });

  it('writes figures with fixed decimals and a true minus', () => {
    expect(figure(1234.56, 0)).toBe('1,235');
    expect(figure(65, 1)).toBe('65.0');
    expect(figure(-3.21, 1)).toBe('−3.2');
    expect(figure(-0.01, 1)).toBe('0.0');
    expect(figure(Number.NaN, 1)).toBe('—');
  });
});

describe('chips, findings and runs', () => {
  it('groups what a simulation includes by kind, in a fixed order', () => {
    const groups = groupChips([
      { itemId: 'c', type: 'control', label: '2 boilers out', when: null },
      { itemId: 's', type: 'sensor', label: 'Hot room', when: 'The first 6 h' },
      { itemId: 'w', type: 'weather', label: 'Cold snap', when: null },
      { itemId: 'c2', type: 'control', label: '+6 EV chargers', when: null },
    ]);
    expect(groups.map((g) => [g.label, g.chips.map((c) => c.itemId)])).toEqual([['Weather', ['w']], ['Sensors', ['s']], ['Controls', ['c', 'c2']]]);
    expect(groupChips([])).toEqual([]);
  });

  it('puts findings worst first and keeps the order within a level', () => {
    const sorted = worstFirst([
      { id: 'a', severity: 'info' as const }, { id: 'b', severity: 'problem' as const }, { id: 'c', severity: 'watch' as const },
      { id: 'd', severity: 'problem' as const }, { id: 'e', severity: 'info' as const },
    ]);
    expect(sorted.map((f) => f.id)).toEqual(['b', 'd', 'c', 'a', 'e']);
  });

  it('counts findings in words', () => {
    expect(countsInWords({ problem: 2, watch: 1, info: 4 })).toBe('2 problems, 1 to watch, 4 notes');
    expect(countsInWords({ problem: 1, watch: 0, info: 1 })).toBe('1 problem, 1 note');
    expect(countsInWords({ problem: 0, watch: 0, info: 0 })).toBe('no findings');
  });

  it('merges run headers newest first, each once', () => {
    const h = (id: string, startedAt: string) => ({ id, startedAt }) as RunHeader;
    const merged = mergeRuns([h('new', '2027-01-03T00:00:00.000Z')], [h('b', '2027-01-02T00:00:00.000Z'), h('new', '2027-01-03T00:00:00.000Z'), h('a', '2027-01-01T00:00:00.000Z')]);
    expect(merged.map((r) => r.id)).toEqual(['new', 'b', 'a']);
  });
});

describe('what went wrong with a call', () => {
  it('tells a missing simulation from a building without a model, and a configuration that no longer holds', () => {
    expect(failureOf(new SimulationApiError('No such simulation', 404)).kind).toBe('not-found');
    expect(failureOf(new SimulationApiError('No behaviour model is configured for this building', 404)).kind).toBe('no-model');
    const issues = [{ itemId: 'eq1', field: 'nodeId', message: 'This building has no equipment “x”.' }];
    expect(failureOf(new SimulationApiError('This building has no equipment “x”.', 400, issues))).toEqual({ kind: 'invalid', message: 'This building has no equipment “x”.', issues });
    expect(failureOf(new SimulationApiError('Something went wrong — nothing was changed', 500))).toMatchObject({ kind: 'error', message: 'Something went wrong — nothing was changed' });
    expect(failureOf(new TypeError('Failed to fetch'))).toMatchObject({ kind: 'error', message: 'Failed to fetch', issues: [] });
    expect(failureOf(null)).toMatchObject({ kind: 'error', message: 'The request failed' });
  });
});
