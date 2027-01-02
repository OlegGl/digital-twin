/**
 * Run a saved simulation and review its results — `/whatif/<id>`.
 *
 * The simulations are made through the API in each test (and deleted at its
 * end); the screen itself is driven only through `data-testid`s:
 *
 *   simres-page            `data-state` (loading | running | ready | empty | error | not-found), `data-run-id`, `data-resolution`
 *   simres-name, simres-description, simres-window, simres-back, simres-edit
 *   simres-includes        > simres-include-group (`data-type`) > simres-chip (`data-type`, `data-item-id`)
 *   simres-run             "Run" / "Run again";  simres-running;  simres-invite, simres-invite-run
 *   simres-runs-toggle, simres-runs (`data-count`), simres-run-option (`data-run-id`, `data-current`, `data-worst`)
 *   simres-run-when, simres-stale, simres-run-missing
 *   simres-error (`data-kind`), simres-issues, simres-issue, simres-error-edit, simres-no-model, simres-not-found, simres-load-error
 *   simres-results (`data-run-id`), simres-banner
 *   simres-findings (`data-count`), simres-finding (`data-severity`, `data-finding-id`), simres-finding-level, simres-finding-item
 *   simres-summary, simres-tile-{peak,electricity,gas,loop-min,loop-max,band}, simres-cost
 *   simres-charts (`data-resolution`, `data-axis-unit`, `data-axis-dated`, `data-axis-ticks`), simres-chart-{outdoor,loop,boilers,unmet,electric,gas}
 *   simres-weather (`data-status`)
 *   simres-items, simres-item (`data-item-id`, `data-type`, `data-model`), simres-item-model
 *   simres-sensors (`data-alarms`), simres-none-raised, simres-sensor (`data-alarms`), simres-alarm (`data-severity`), simres-sensor-quiet
 *   simres-dependents, simres-equipment (`data-node-id`, `data-redundancy`), simres-redundancy, simres-utility (`data-utility`), simres-dependent
 *   simres-limits, simres-assumptions
 *   simres-data (`data-rows`, `data-differing`), simres-resolution (`data-resolution`), simres-only-differing, simres-differing-count,
 *   simres-first-differing, simres-page-size, simres-measures, simres-measure-<id>, simres-measures-all, simres-measures-reset,
 *   simres-table (`data-page`, `data-pages`), simres-column (`data-measure`), simres-row (`data-index`, `data-differs`), simres-table-empty,
 *   simres-page-{first,prev,next,last}, simres-page-info
 *   simres-export, simres-export-csv, simres-export-json
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { WESTLAKE, selectBuilding, uniqueText } from './helpers';

const RUN = { timeout: 45_000 };
const HOT_BAR = 'w22-wfm-f1-hvac-2'; // Prepared Foods & Hot Bar — zone temperature, warning above 80 °F
const ARIA_BOILERS = 'w22-hvac-blr';
const FROM_NOW_48H = { start: { kind: 'now' }, length: { value: 48, unit: 'hours' } };

interface Created { id: string; name: string }

async function createSimulation(page: Page, body: { name?: string; description?: string; window?: unknown; items: unknown[] }): Promise<Created> {
  const name = body.name ?? uniqueText('E2E results');
  const res = await page.request.post('/api/simulations', { data: { buildingId: WESTLAKE, window: FROM_NOW_48H, ...body, name } });
  expect(res.status(), await res.text()).toBe(201);
  return { id: (await res.json()).simulation.id as string, name };
}

const removeSimulation = (page: Page, id: string) => page.request.delete(`/api/simulations/${id}`);

async function storedRuns(page: Page, id: string): Promise<Array<{ id: string; worst: string }>> {
  const res = await page.request.get(`/api/simulations/${id}/runs`);
  expect(res.ok()).toBe(true);
  return (await res.json()).runs;
}

/** The screen shows a finished run. */
async function settled(page: Page): Promise<string> {
  await expect(page.locator('[data-testid="simres-page"][data-state="ready"]')).toBeVisible(RUN);
  await expect(page.getByTestId('simres-findings')).toBeVisible(RUN);
  return (await page.getByTestId('simres-page').getAttribute('data-run-id')) ?? '';
}

function watch(page: Page) {
  const errors: string[] = [];
  const writes: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => { if (r.method() !== 'GET') writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  return { errors, writes };
}

test('"?run=new" runs once and becomes the stored run; a hard case reads worst first, in words', async ({ page }) => {
  const { errors, writes } = watch(page);
  await selectBuilding(page, WESTLAKE);
  const sim = await createSimulation(page, {
    description: '20 °F nights with half the boilers',
    items: [{ id: 'wx', type: 'weather', design: 'cold-snap' }, { id: 'b', type: 'control', control: 'boilersOut', value: 4 }],
  });
  try {
    await page.goto(`/whatif/${sim.id}?run=new`);
    const runId = await settled(page);
    expect(runId).not.toBe('');
    await expect(page).toHaveURL(new RegExp(`/whatif/${sim.id}\\?run=${runId}$`));
    expect((await storedRuns(page, sim.id)).map((r) => r.id)).toEqual([runId]);

    // Header: what it is, what the run included (grouped by kind), its window in words, the ways out.
    await expect(page.getByTestId('simres-name')).toHaveText(sim.name);
    await expect(page.getByTestId('simres-description')).toContainText('half the boilers');
    await expect(page.getByTestId('simres-window')).toContainText('From now, 48 hours');
    await expect(page.getByTestId('simres-window')).toContainText('Seattle time');
    await expect(page.locator('[data-testid="simres-include-group"][data-type="weather"]').getByTestId('simres-chip')).toContainText('Cold snap');
    await expect(page.locator('[data-testid="simres-include-group"][data-type="control"]').getByTestId('simres-chip')).toContainText('4 boilers out');
    await expect(page.getByTestId('simres-back')).toHaveAttribute('href', '/whatif');
    await expect(page.getByTestId('simres-edit')).toHaveAttribute('href', `/whatif/${sim.id}/edit`);
    await expect(page.getByTestId('simres-run')).toHaveText('Run again');

    // A simulation, said in so many words, and marked as modelled.
    await expect(page.getByTestId('simres-banner')).toContainText('simulation of a hypothetical, not a measurement');
    await expect(page.getByTestId('origin-legend')).toBeVisible();
    await expect(page.getByTestId('simres-summary').locator('[data-testid="data-origin"][data-origin="test"]').first()).toBeVisible();
    await expect(page.getByTestId('simres-tile-peak')).toContainText('kW');
    await expect(page.getByTestId('simres-tile-gas')).toContainText('Gas over 48 hours');

    // Findings: worst first, the level in words, the old page's problem for this case.
    const findings = page.getByTestId('simres-findings');
    const problem = findings.locator('[data-testid="simres-finding"][data-severity="problem"]').first();
    await expect(problem.getByTestId('simres-finding-level')).toHaveText('Problem');
    await expect(problem).toContainText(/Heating falls short by up to [\d,]+ kBtu\/h/);
    await expect(problem).toContainText('Aria Tower');
    const levels = await findings.getByTestId('simres-finding').evaluateAll((els) => els.map((el) => el.getAttribute('data-severity')));
    const rank = { problem: 0, watch: 1, info: 2 } as Record<string, number>;
    expect(levels.length).toBeGreaterThan(1);
    expect(levels.map((l) => rank[l ?? ''])).toEqual([...levels].map((l) => rank[l ?? '']).sort((a, b) => a - b));
    await expect(findings.locator('[data-testid="simres-finding"][data-severity="info"]').first().getByTestId('simres-finding-level')).toHaveText('Info');

    // One scroll bar: the page scrolls, and the area around it (`main`) has nothing left to scroll.
    const scroll = await page.evaluate(() => {
      const main = document.querySelector('[data-testid="app-main"]')!;
      const results = document.querySelector('[data-testid="simres-page"]')!;
      return { main: main.scrollHeight - main.clientHeight, page: results.scrollHeight - results.clientHeight, gap: window.innerWidth - results.getBoundingClientRect().right };
    });
    expect(scroll.main, 'the area around the page does not scroll').toBe(0);
    expect(scroll.page, 'the page itself scrolls').toBeGreaterThan(0);
    expect(scroll.gap, 'the scroll bar is at the edge of the window').toBe(0);

    // A 48-hour run keeps every step; its charts tick in times of day with the date at midnight.
    await expect(page.getByTestId('simres-page')).toHaveAttribute('data-resolution', '15min');
    const charts = page.getByTestId('simres-charts');
    await expect(charts).toHaveAttribute('data-axis-unit', 'hour');
    await expect(charts).toHaveAttribute('data-axis-dated', 'true');
    await expect(page.getByTestId('simres-chart-unmet')).toBeVisible();
    await expect(page.getByTestId('simres-chart-loop')).toBeVisible();
    await expect(page.getByTestId('simres-weather')).toContainText('Baseline outdoor temperature');
    await expect(page.getByTestId('simres-weather')).toContainText('cold snap');

    // What each item did, and that the model followed it.
    await expect(page.getByTestId('simres-item')).toHaveCount(2);
    await expect(page.locator('[data-testid="simres-item"][data-item-id="b"]')).toHaveAttribute('data-model', 'modelled');
    await expect(page.locator('[data-testid="simres-item"][data-item-id="b"]').getByTestId('simres-item-model')).toHaveText('The model followed it');

    // Assumptions are there, folded away.
    await expect(page.getByTestId('simres-assumptions')).not.toHaveAttribute('open', '');
    await expect(page.getByTestId('simres-assumptions').locator('summary')).toContainText('Assumptions behind these figures');

    // A reload shows the same run and does not run again; neither does Back.
    await page.reload();
    expect(await settled(page)).toBe(runId);
    expect(await storedRuns(page, sim.id)).toHaveLength(1);

    // The only thing the screen ever sent is the run itself — once.
    expect(writes).toEqual([`POST /api/simulations/${sim.id}/runs`]);
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await removeSimulation(page, sim.id);
  }
});

test('three months from a past date: hourly rows, dated axes, would-be alarms, dependents and a paged table', async ({ page }) => {
  const { errors, writes } = watch(page);
  await selectBuilding(page, WESTLAKE);
  const sim = await createSimulation(page, {
    window: { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } },
    items: [
      { id: 'eq', type: 'equipment', nodeId: ARIA_BOILERS, when: { kind: 'range', startHours: 240, durationHours: 120 } },
      { id: 'gas', type: 'utility', utility: 'gas', when: { kind: 'range', startHours: 720, durationHours: 48 } },
      { id: 'hot', type: 'sensor', sensorId: HOT_BAR, reading: { kind: 'value', value: 88 }, when: { kind: 'range', startHours: 24, durationHours: 6 } },
    ],
  });
  try {
    await page.goto(`/whatif/${sim.id}?run=new`);
    await settled(page);

    // The window in words and in dates; the three kinds of item, each in its group.
    await expect(page.getByTestId('simres-window')).toContainText('1 Jan 2026, 3 months');
    await expect(page.getByTestId('simres-window')).toContainText('Thu 1 Jan 2026, 12 am to Wed 1 Apr 2026, 12 am');
    const groups = await page.getByTestId('simres-include-group').evaluateAll((els) => els.map((el) => el.getAttribute('data-type')));
    expect(groups).toEqual(['equipment', 'utility', 'sensor']);

    // Hourly resolution, stated; the axes carry dates.
    await expect(page.getByTestId('simres-page')).toHaveAttribute('data-resolution', 'hour');
    await expect(page.getByTestId('simres-resolution')).toHaveAttribute('data-resolution', 'hour');
    await expect(page.getByTestId('simres-resolution')).toContainText('Each row is one hour');
    const charts = page.getByTestId('simres-charts');
    await expect(charts).toHaveAttribute('data-axis-dated', 'true');
    expect(['half-month', 'month']).toContain(await charts.getAttribute('data-axis-unit'));
    expect(await charts.getAttribute('data-axis-ticks')).toMatch(/Jan.*Feb.*Mar/);
    // … and the drawn axis really shows them.
    await expect(page.getByTestId('simres-chart-loop').locator('svg text').filter({ hasText: /^(1 |15 )?Feb$/ }).first()).toBeVisible();
    await expect(page.getByTestId('simres-chart-loop').locator('svg text').filter({ hasText: /^\d{1,2} (am|pm)$/ })).toHaveCount(0);
    await expect(charts).toContainText('each point is 1 hour');

    // The forced reading: the alarm the rules would raise — and the plain statement that nothing was.
    const sensors = page.getByTestId('simres-sensors');
    await expect(page.getByTestId('simres-none-raised')).toContainText('None of these was actually raised');
    await expect(page.getByTestId('simres-none-raised')).toContainText('no alert, no incident and no work order');
    const sensor = sensors.locator(`[data-testid="simres-sensor"][data-sensor-id="${HOT_BAR}"]`);
    await expect(sensor).toContainText('Prepared Foods & Hot Bar');
    await expect(sensor).toContainText('taken as reading 88 °F');
    const alarm = sensor.getByTestId('simres-alarm').first();
    await expect(alarm).toHaveAttribute('data-severity', 'critical');
    await expect(alarm).toContainText('Would be critical');
    await expect(alarm).toContainText('Would be raised at Fri 2 Jan 2026');
    // The finding about it leads to the item it is about.
    const alarmFinding = page.locator('[data-testid="simres-finding"][data-finding-id^="sensor-alarm:hot"]');
    await expect(alarmFinding).toContainText('Would raise a critical alarm');
    await expect(alarmFinding.getByTestId('simres-finding-item')).toHaveAttribute('href', '#simres-item-hot');
    await expect(page.locator('[data-testid="simres-item"][data-item-id="hot"]')).toHaveAttribute('data-model', 'not-modelled');
    await expect(page.locator('[data-testid="simres-item"][data-item-id="gas"]').getByTestId('simres-item-model')).toHaveText('The model followed part of it');

    // Equipment and utility: dependents per the twin's drawing, with their limits.
    const equipment = page.getByTestId('simres-equipment');
    await expect(equipment).toHaveAttribute('data-node-id', ARIA_BOILERS);
    await expect(equipment).toContainText('Aria Roof Boilers B-1/2');
    await expect(equipment).toContainText('per the twin’s drawing');
    await expect(equipment.getByTestId('simres-redundancy')).toContainText('the other 6 carry the load');
    const utility = page.locator('[data-testid="simres-utility"][data-utility="gas"]');
    await expect(utility).toContainText('per the twin’s drawing');
    await expect(utility).toContainText('PSE Gas Service');
    await expect(utility.getByTestId('simres-dependent').first()).toBeVisible();
    await expect(utility.getByTestId('simres-utility-limits')).toContainText('not in the behaviour model');
    await expect(page.getByTestId('simres-limits')).toContainText('A forced reading is checked against the monitoring rules only');

    // The data: a page at a time, baseline and scenario side by side.
    const data = page.getByTestId('simres-data');
    await expect(data).toHaveAttribute('data-rows', '2160');
    const table = page.getByTestId('simres-table');
    await expect(table.getByTestId('simres-row')).toHaveCount(50);
    await expect(table).toHaveAttribute('data-pages', '44');
    await expect(page.getByTestId('simres-page-info')).toContainText('Rows 1–50 of 2,160 · page 1 of 44');
    await expect(table.getByTestId('simres-row').first()).toContainText('Thu 1 Jan 2026, 12 am');
    await expect(table.locator('thead')).toContainText('baseline');
    await expect(table.locator('thead')).toContainText('scenario');
    await page.getByTestId('simres-page-next').click();
    await expect(page.getByTestId('simres-page-info')).toContainText('Rows 51–100 of 2,160 · page 2 of 44');
    await expect(table.getByTestId('simres-row').first()).toHaveAttribute('data-index', '50');
    await page.getByTestId('simres-page-last').click();
    await expect(table.getByTestId('simres-row')).toHaveCount(10);
    await expect(table.getByTestId('simres-row').last()).toContainText('Wed 1 Apr 2026, 12 am'); // the window's closing instant is simulated too
    await expect(page.getByTestId('simres-resolution')).toContainText('The last row is the closing moment of the window');

    // Only the rows that differ — there are some, far fewer than all, and every one shown is marked.
    await page.getByTestId('simres-only-differing').check();
    const differing = Number(await data.getAttribute('data-differing'));
    expect(differing).toBeGreaterThan(40);
    expect(differing).toBeLessThan(2160);
    await expect(page.getByTestId('simres-page-info')).toContainText(`of ${differing.toLocaleString('en-US')}`);
    await expect(table.locator('[data-testid="simres-row"][data-differs="false"]')).toHaveCount(0);
    await expect(table.getByTestId('simres-row').first()).toContainText('Jan 2026');

    // Choosing the measures: one more column, then one fewer.
    await expect(table.getByTestId('simres-column')).toHaveCount(6);
    await page.getByTestId('simres-measures').locator('summary').click();
    await page.getByTestId('simres-measure-loop-min').check();
    await expect(table.locator('[data-testid="simres-column"][data-measure="loop-min"]')).toContainText('Loop supply, lowest');
    await page.getByTestId('simres-measure-outdoor').uncheck();
    await expect(table.locator('[data-testid="simres-column"][data-measure="outdoor"]')).toHaveCount(0);
    await expect(table.getByTestId('simres-column')).toHaveCount(6);

    expect(writes).toEqual([`POST /api/simulations/${sim.id}/runs`]);
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await removeSimulation(page, sim.id);
  }
});

test('an unrun simulation invites a run; "Run again" adds to the earlier runs, which reopen; an edit since is said', async ({ page }) => {
  const { errors, writes } = watch(page);
  await selectBuilding(page, WESTLAKE);
  const sim = await createSimulation(page, { items: [{ id: 'ev', type: 'control', control: 'extraEvChargers', value: 6 }] });
  try {
    // Nothing stored yet: an invitation, and nothing runs by itself.
    await page.goto(`/whatif/${sim.id}`);
    await expect(page.locator('[data-testid="simres-page"][data-state="empty"]')).toBeVisible(RUN);
    await expect(page.getByTestId('simres-invite')).toContainText('has not been run yet');
    await expect(page.getByTestId('simres-run')).toHaveText('Run');
    await expect(page.getByTestId('simres-runs-toggle')).toHaveCount(0);
    await expect(page.locator('[data-testid="simres-include-group"][data-type="control"]')).toContainText('+6 EV chargers');
    expect(await storedRuns(page, sim.id)).toHaveLength(0);

    await page.getByTestId('simres-invite-run').click();
    const first = await settled(page);
    await expect(page).toHaveURL(new RegExp(`run=${first}$`));
    await expect(page.getByTestId('simres-run-when')).toContainText('the latest');
    await expect(page.getByTestId('simres-run-when')).toContainText('Demo admin');

    await page.getByTestId('simres-run').click();
    await expect(page.getByTestId('simres-page')).not.toHaveAttribute('data-run-id', first, RUN);
    const second = await settled(page);
    expect(second).not.toBe(first);
    await expect(page).toHaveURL(new RegExp(`run=${second}$`));
    expect((await storedRuns(page, sim.id)).map((r) => r.id)).toEqual([second, first]);

    // The selector: both runs, newest first, with who ran them and their worst finding; the earlier one reopens.
    await page.getByTestId('simres-runs-toggle').click();
    const options = page.getByTestId('simres-run-option');
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toHaveAttribute('data-run-id', second);
    await expect(options.nth(0)).toHaveAttribute('data-current', 'true');
    await expect(options.nth(1)).toHaveAttribute('data-run-id', first);
    await expect(options.nth(1)).toContainText('Demo admin');
    await expect(options.nth(1)).toContainText(/(Problem|Watch|Info):/);
    await options.nth(1).click();
    await expect(page.getByTestId('simres-page')).toHaveAttribute('data-run-id', first, RUN);
    await expect(page).toHaveURL(new RegExp(`run=${first}$`));
    await expect(page.getByTestId('simres-run-when')).toContainText('an earlier one');
    await expect(page.getByTestId('simres-stale')).toHaveCount(0);

    // Without a run in the address: the latest.
    await page.goto(`/whatif/${sim.id}`);
    expect(await settled(page)).toBe(second);

    // Edited since (through the API, as the edit screen would): said so, and the run still shows what IT included.
    const put = await page.request.put(`/api/simulations/${sim.id}`, {
      data: { name: `${sim.name} — edited`, window: FROM_NOW_48H, items: [{ id: 'ev', type: 'control', control: 'extraEvChargers', value: 12 }] },
    });
    expect(put.ok()).toBe(true);
    await page.goto(`/whatif/${sim.id}?run=${first}`);
    await settled(page);
    await expect(page.getByTestId('simres-name')).toContainText('— edited');
    await expect(page.getByTestId('simres-stale')).toContainText('edited since this run');
    await expect(page.getByTestId('simres-includes')).toContainText('+6 EV chargers');
    await expect(page.getByTestId('simres-includes')).not.toContainText('+12 EV chargers');

    // A run that is not stored (any more): said, with the way to the latest.
    await page.goto(`/whatif/${sim.id}?run=00000000-0000-4000-8000-000000000000`);
    await expect(page.getByTestId('simres-run-missing')).toContainText('no longer stored', RUN);

    expect(new Set(writes)).toEqual(new Set([`POST /api/simulations/${sim.id}/runs`]));
    expect(writes).toHaveLength(2);
    // The one failed request is the run that does not exist — asked for on purpose.
    expect(errors.filter((e) => !/404/.test(e)), errors.join('\n')).toEqual([]);
  } finally {
    await removeSimulation(page, sim.id);
  }
});

test('CSV and JSON download, named after the simulation, and say what they are', async ({ page }) => {
  const { errors } = watch(page);
  await selectBuilding(page, WESTLAKE);
  const sim = await createSimulation(page, {
    name: uniqueText('E2E Export check'),
    items: [{ id: 'b', type: 'control', control: 'boilersOut', value: 1, when: { kind: 'tonight' } }],
  });
  const slug = sim.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  try {
    await page.goto(`/whatif/${sim.id}?run=new`);
    await settled(page);
    const box = page.getByTestId('simres-export');
    await expect(box).toContainText('For a spreadsheet');
    await expect(box).toContainText('193 rows'); // 48 hours of 15-minute steps, both ends included
    await expect(box).toContainText('For another program');

    const [csv] = await Promise.all([page.waitForEvent('download'), page.getByTestId('simres-export-csv').click()]);
    expect(csv.suggestedFilename()).toMatch(new RegExp(`^simulation-${slug}-\\d{4}-\\d{2}-\\d{2}T\\d{4}\\.csv$`));
    const csvLines = readFileSync(await csv.path(), 'utf8').split('\n');
    expect(csvLines[0]).toBe(`# Simulation: ${sim.name}`);
    expect(csvLines[1]).toMatch(/^# Window: From now, 48 hours/);
    expect(csvLines.some((l) => /modelled — not a measurement/.test(l))).toBe(true);
    const header = csvLines.find((l) => l.startsWith('time,'))!;
    expect(header).toContain('baseline_loop_supply_f_mean');
    expect(header).toContain('scenario_loop_supply_f_mean');
    expect(csvLines.filter((l) => /^\d{4}-\d{2}-\d{2}T/.test(l))).toHaveLength(193);

    const [json] = await Promise.all([page.waitForEvent('download'), page.getByTestId('simres-export-json').click()]);
    expect(json.suggestedFilename()).toMatch(new RegExp(`^simulation-${slug}-\\d{4}-\\d{2}-\\d{2}T\\d{4}\\.json$`));
    const text = readFileSync(await json.path(), 'utf8');
    expect(text.startsWith('{"header":{"id":"')).toBe(true);
    const stored = JSON.parse(text) as { simulationId: string; simulationName: string; header: { id: string }; result: { series: { rows: number } } };
    expect(stored.simulationId).toBe(sim.id);
    expect(stored.simulationName).toBe(sim.name);
    expect(stored.header.id).toBe(await page.getByTestId('simres-page').getAttribute('data-run-id'));
    expect(stored.result.series.rows).toBe(193);

    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await removeSimulation(page, sim.id);
  }
});

test('a configuration the building no longer takes: the API’s sentences, a way to edit, and nothing retried', async ({ page }) => {
  await selectBuilding(page, WESTLAKE);
  const sim = await createSimulation(page, { items: [{ id: 'eq', type: 'equipment', nodeId: ARIA_BOILERS }] });
  try {
    // The building cannot be changed under the test, so the API's own answer for that case is put in its place.
    let posts = 0;
    await page.route(`**/api/simulations/${sim.id}/runs`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts += 1;
      await route.fulfill({
        status: 400, contentType: 'application/json',
        body: JSON.stringify({ error: 'This building has no equipment “w22-hvac-blr”.', issues: [{ itemId: 'eq', field: 'nodeId', message: 'This building has no equipment “w22-hvac-blr”.' }] }),
      });
    });
    await page.goto(`/whatif/${sim.id}?run=new`);
    const error = page.getByTestId('simres-error');
    await expect(error).toHaveAttribute('data-kind', 'invalid', RUN);
    await expect(error).toContainText('cannot be run as it is saved');
    await expect(error.getByTestId('simres-issue')).toHaveText('This building has no equipment “w22-hvac-blr”.');
    await expect(error.getByTestId('simres-error-edit')).toHaveAttribute('href', `/whatif/${sim.id}/edit`);
    // "?run=new" is gone from the address, so a reload does not try again by itself.
    await expect(page).toHaveURL(new RegExp(`/whatif/${sim.id}$`));
    await expect(page.getByTestId('simres-invite')).toBeVisible();
    expect(posts).toBe(1);
  } finally {
    await removeSimulation(page, sim.id);
  }
});

test('a simulation that does not exist says so', async ({ page }) => {
  await selectBuilding(page, WESTLAKE);
  await page.goto('/whatif/00000000-0000-4000-8000-000000000000?run=new');
  await expect(page.getByTestId('simres-not-found')).toContainText('No such simulation', RUN);
  await expect(page.getByTestId('simres-page')).toHaveAttribute('data-state', 'not-found');
  await expect(page.getByTestId('simres-results')).toHaveCount(0);
});

test.describe('a role without simulations', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('a technician gets the "no access" page, and the screen asks for nothing', async ({ page }) => {
    const signIn = await page.request.post('/api/auth/demo', { data: { persona: 'technician' } });
    expect(signIn.ok()).toBe(true);
    const asked: string[] = [];
    page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/simulations')) asked.push(r.url()); });
    await page.goto('/whatif/00000000-0000-4000-8000-000000000000?run=new');
    await expect(page.getByTestId('no-access')).toContainText('No access');
    await expect(page.getByTestId('no-access')).toContainText('Your role (Technician) does not include simulations');
    await expect(page.getByTestId('simres-page')).toHaveCount(0);
    expect(asked).toEqual([]);
  });
});
