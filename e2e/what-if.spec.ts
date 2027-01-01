/**
 * Simulation (README "What if"): saved simulations are managed in a list,
 * set up in an editor with the building in 3D beside it, and run as often as
 * needed — none of it touches the building or the alerts.
 *
 * This file covers the list (`/whatif`) and the editor (`/whatif/new`,
 * `/whatif/<id>/edit`). Running and reading results (`/whatif/<id>`) is the
 * results screen's own spec; here "Run" and "Save and run" are only followed
 * as far as the address they go to.
 *
 * Driven through `data-testid`s:
 *
 *  list    `sim-list-page` (`data-loading`), `sim-list` (`data-count`), `sim-card` (`data-sim-id`, `data-starter-key`),
 *          `sim-card-name`, `sim-card-window`, `sim-chip` (`data-type`), `sim-last-run` (`data-worst`), `sim-edited-since`,
 *          `sim-run`, `sim-results`, `sim-edit`, `sim-duplicate`, `sim-delete`, `sim-delete-panel`, `sim-delete-confirm`,
 *          `sim-delete-cancel`, `sim-new`, `sim-restore`, `sim-notice`, `whatif-unsupported`, `origin-legend`, `data-origin`
 *  editor  `sim-editor` (`data-loading`, `data-dirty`, `data-mode`), `sim-name`, `sim-description`, `sim-start-now`,
 *          `sim-start-date`, `sim-start-date-value`, `sim-length-value`, `sim-length-unit`, `sim-window`, `sim-window-summary`,
 *          `sim-window-resolution`, `sim-add-weather|utility|control`, `sim-search`, `sim-search-result` (`data-kind`, `data-id`,
 *          `data-included`), `sim-item` (`data-item-id`, `data-type`, `data-selected`, `data-invalid`, `data-node-id`,
 *          `data-sensor-id`), `sim-item-title`, `sim-item-remove`, `sim-item-show`, `sim-item-issue`, `sim-item-when`,
 *          `sim-item-when-start`, `sim-item-when-start-unit`, `sim-item-when-duration`, `sim-item-when-words`,
 *          `sim-field-design|units|utility|control|value`, `sim-equipment-model` (`data-model`), `sim-sensor-limits`,
 *          `sim-sensor-limit`, `sim-sensor-trip` (`data-tripped`), `sim-issue`, `sim-save-blocked`, `sim-save`, `sim-save-run`,
 *          `sim-cancel`, `sim-leave-dialog`, `sim-leave-stay`
 *  3D      `sim-scene` (`data-ready`, `data-camera`, `data-marks`, `data-sensors`), `sim-scene-label` (`data-item-id`,
 *          `data-included`, `data-selected`), `sim-scene-offer` (`data-id`), `sim-scene-offer-add`, `sim-scene-offer-dismiss`,
 *          `sim-scene-also-item` (`data-item-id`, `data-selected`), `sim-scene-sensors`, `sim-scene-frame`, `sim-scene-toggle`
 *
 * The tests of this file change one shared list (they delete and restore a
 * starter simulation), so they run one after another.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { WESTLAKE, selectBuilding, uniqueText } from './helpers';

// One after another in one worker (the config runs files fully parallel); a failure does not skip the rest.
test.describe.configure({ mode: 'default' });

const ARTE_BOILERS = 'w22-hvac-arte-blr'; // Arte Roof Boilers B-3/4: the model follows them
const GENERATOR = 'w22-elec-gen'; // no counterpart in the model
const FREEZER = 'w22-wfm-f1-hvac-9'; // cold storage, alarm above 5 °F
const STARTERS = ['cold-snap-2-boilers', 'cold-snap-4-boilers', 'heat-wave-half-rejection', 'six-more-chargers', 'sold-out-weekend', 'lose-boiler-tonight'];
const SCENE = { timeout: 60_000 };

/** Console errors and page errors; a browser dialog counts as one. Writes are collected to see what the pages send. */
function watch(page: Page) {
  const errors: string[] = [];
  const writes: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => { errors.push(`a browser ${d.type()} dialog opened: ${d.message()}`); void d.dismiss(); });
  page.on('request', (r) => { if (r.method() !== 'GET') writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  return { errors, writes };
}

async function listLoaded(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="sim-list-page"][data-loading="false"]')).toBeVisible();
}
async function openList(page: Page): Promise<void> {
  await page.goto('/whatif');
  await listLoaded(page);
}
async function editorReady(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="sim-editor"][data-loading="false"]')).toBeVisible();
  await expect(page.getByTestId('sim-name')).toBeVisible();
}
const starter = (page: Page, key: string) => page.locator(`[data-testid="sim-card"][data-starter-key="${key}"]`);
const cardNamed = (page: Page, name: string) => page.getByTestId('sim-card').filter({ has: page.getByTestId('sim-card-name').getByText(name, { exact: true }) });
const item = (page: Page, type: string) => page.locator(`[data-testid="sim-item"][data-type="${type}"]`);
const idOf = async (card: Locator) => (await card.getAttribute('data-sim-id')) as string;

/** Types into the search box and takes the result for one piece of equipment or sensor. */
async function addBySearch(page: Page, query: string, id: string): Promise<void> {
  await page.getByTestId('sim-search').fill(query);
  await page.locator(`[data-testid="sim-search-result"][data-id="${id}"]`).click();
}

/** Brings back any starter an earlier, interrupted run left deleted. */
async function withAllStarters(page: Page): Promise<void> {
  await expect(page.getByTestId('sim-new')).toBeVisible();
  if (await page.getByTestId('sim-restore').isVisible()) {
    await page.getByTestId('sim-restore').click();
    await expect(page.getByTestId('sim-restore')).toHaveCount(0);
  }
}

test('the list holds the starter simulations: what each includes, its window, its last run, and where Run goes', async ({ page }) => {
  const { errors, writes } = watch(page);
  await selectBuilding(page, WESTLAKE);
  await openList(page);
  await withAllStarters(page);

  // The six cases of the old page are saved simulations now — same names, same effect, from now for 48 hours.
  for (const key of STARTERS) await expect(starter(page, key)).toHaveCount(1);
  const hard = starter(page, 'cold-snap-4-boilers');
  await expect(hard.getByTestId('sim-card-name')).toHaveText('Cold snap, 4 boilers out');
  await expect(hard.getByTestId('sim-card-window')).toContainText('From now, 48 hours');
  await expect(hard.getByTestId('sim-chip')).toHaveCount(2);
  await expect(hard.locator('[data-testid="sim-chip"][data-type="weather"]')).toContainText('Cold snap: 20–32 °F');
  await expect(hard.locator('[data-testid="sim-chip"][data-type="control"]')).toContainText('4 boilers out');
  await expect(starter(page, 'lose-boiler-tonight').getByTestId('sim-chip')).toContainText('The first night, 8 pm to 8 am');
  await expect(page.getByTestId('origin-legend')).toBeVisible();
  // Nothing is missing, so there is nothing to restore.
  await expect(page.getByTestId('sim-restore')).toHaveCount(0);

  // A run is the results screen's business; one is made here through the API only so that the list has a last run to show.
  const id = await idOf(hard);
  expect((await page.request.post(`/api/simulations/${id}/runs`)).ok()).toBe(true);
  await page.reload();
  await listLoaded(page);
  const lastRun = hard.getByTestId('sim-last-run');
  await expect(lastRun).toHaveAttribute('data-worst', 'problem');
  await expect(lastRun).toContainText('Problem'); // the level in words, not colour alone
  await expect(lastRun).toContainText(/Heating falls short by up to [\d,]+ kBtu\/h/);
  await expect(lastRun).toContainText('Last run');
  await expect(lastRun.locator('[data-testid="data-origin"][data-origin="test"]')).toBeVisible(); // a modelled figure carries the flask
  await expect(hard.getByTestId('sim-edited-since')).toHaveCount(0);
  await expect(hard.getByTestId('sim-results')).toHaveAttribute('href', `/whatif/${id}`);

  // Looking at the list sends nothing (the run above went through the test, not the page).
  expect(writes.filter((w) => w !== 'POST /api/simulations/restore-starters')).toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);

  // "Run" goes to the results screen and asks it for a new run.
  await hard.getByTestId('sim-run').click();
  await expect(page).toHaveURL(new RegExp(`/whatif/${id}\\?run=new$`));
});

test('a simulation is created with several items, checked, saved, edited, duplicated and deleted; a deleted starter is restored', async ({ page }) => {
  const { errors, writes } = watch(page);
  const name = uniqueText('E2E winter quarter');
  await selectBuilding(page, WESTLAKE);
  await openList(page);
  await withAllStarters(page);
  writes.length = 0;

  // ── create ──
  await page.getByTestId('sim-new').click();
  await expect(page).toHaveURL(/\/whatif\/new$/);
  await editorReady(page);
  await expect(page.getByTestId('sim-editor')).toHaveAttribute('data-mode', 'new');
  await expect(page.getByTestId('sim-editor')).toHaveAttribute('data-dirty', 'false');
  await expect(page.getByTestId('origin-legend')).toBeVisible();
  await page.getByTestId('sim-name').fill(name);
  await page.getByTestId('sim-description').fill('Three winter months with the Arte boilers out');

  // The window: a date and three months, said back in words with the resolution the results are kept at.
  await expect(page.getByTestId('sim-window-summary')).toContainText('48 hours');
  await expect(page.getByTestId('sim-window-resolution')).toContainText('every 15 minutes');
  await page.getByTestId('sim-start-date').check();
  await page.getByTestId('sim-start-date-value').fill('2026-01-01');
  await page.getByTestId('sim-length-value').fill('3');
  await page.getByTestId('sim-length-unit').selectOption('months');
  await expect(page.getByTestId('sim-window-summary')).toContainText('From midnight, 1 Jan 2026');
  await expect(page.getByTestId('sim-window-summary')).toContainText('90 days');
  await expect(page.getByTestId('sim-window-resolution')).toContainText('hour by hour');

  // Weather.
  await page.getByTestId('sim-add-weather').click();
  await expect(item(page, 'weather').getByTestId('sim-field-design')).toHaveValue('cold-snap');
  await expect(item(page, 'weather').locator('[data-testid="data-origin"][data-origin="test"]')).toBeVisible();

  // Equipment, found by searching: the model follows the boilers, and the 3D view marks and labels them.
  await addBySearch(page, 'arte roof boilers', ARTE_BOILERS);
  const boilers = page.locator(`[data-testid="sim-item"][data-node-id="${ARTE_BOILERS}"]`);
  await expect(boilers.getByTestId('sim-item-title')).toHaveText('Arte Roof Boilers B-3/4');
  await expect(boilers.getByTestId('sim-equipment-model')).toHaveAttribute('data-model', 'boilers');
  await expect(boilers).toHaveAttribute('data-selected', 'true');
  await boilers.getByTestId('sim-field-units').selectOption('1');
  const scene = page.getByTestId('sim-scene');
  await expect(page.locator('[data-testid="sim-scene"][data-ready="true"]')).toBeVisible(SCENE);
  await expect(scene).toHaveAttribute('data-marks', '1');
  const boilerLabel = page.locator(`[data-testid="sim-scene-label"][data-item-id="${ARTE_BOILERS}"]`);
  await expect(boilerLabel).toBeVisible(SCENE);
  await expect(boilerLabel).toContainText('out of service');

  // Equipment the model has no counterpart for says so.
  await addBySearch(page, 'generator', GENERATOR);
  await expect(page.locator(`[data-testid="sim-item"][data-node-id="${GENERATOR}"]`).getByTestId('sim-equipment-model')).toHaveAttribute('data-model', 'drawing-only');
  // What is already in the simulation is offered as such by the search.
  await page.getByTestId('sim-search').fill('arte roof boilers');
  await expect(page.locator(`[data-testid="sim-search-result"][data-id="${ARTE_BOILERS}"]`)).toHaveAttribute('data-included', 'true');
  await page.getByTestId('sim-search').fill('');

  // A sensor: its alarm levels are next to the value, and the page says what the value would trip.
  await addBySearch(page, FREEZER, FREEZER);
  const freezer = page.locator(`[data-testid="sim-item"][data-sensor-id="${FREEZER}"]`);
  await expect(freezer.getByTestId('sim-sensor-limits')).toContainText('Critical above 5 °F');
  await expect(freezer.getByTestId('sim-sensor-trip')).toHaveAttribute('data-tripped', 'none');
  await freezer.getByTestId('sim-sensor-limit').first().click();
  await expect(freezer.getByTestId('sim-field-value')).toHaveValue('5');
  await expect(freezer.getByTestId('sim-sensor-trip')).toHaveAttribute('data-tripped', 'critical');
  await freezer.getByTestId('sim-field-value').fill('12');
  await expect(freezer.getByTestId('sim-sensor-trip')).toHaveAttribute('data-tripped', 'critical');
  await expect(scene).toHaveAttribute('data-marks', '3');

  // A lost utility, for part of the window.
  await page.getByTestId('sim-add-utility').click();
  const utility = item(page, 'utility');
  await utility.getByTestId('sim-field-utility').selectOption('gas');
  await utility.getByTestId('sim-item-when').selectOption('range');
  await utility.getByTestId('sim-item-when-start').fill('2');
  await utility.getByTestId('sim-item-when-start-unit').selectOption('days');
  await utility.getByTestId('sim-item-when-duration').fill('6');
  await expect(utility.getByTestId('sim-item-when-words')).toContainText('Starts after 48 h, lasts 6 h');

  // A control set outside its range: the sentence is shown next to the item, and nothing is saved.
  await page.getByTestId('sim-add-control').click();
  const control = item(page, 'control');
  await expect(control.getByTestId('sim-field-control')).toHaveValue('boilersOut');
  await control.getByTestId('sim-field-value').fill('99');
  await expect(control.getByTestId('sim-item-issue')).toContainText('Boilers out of service must be from 0 to 8 boilers.');
  await expect(control).toHaveAttribute('data-invalid', 'true');
  await page.getByTestId('sim-save').click();
  await expect(page.getByTestId('sim-save-blocked')).toContainText('one thing needs to be put right');
  await expect(page).toHaveURL(/\/whatif\/new$/);
  expect(writes).toEqual([]);
  await control.getByTestId('sim-field-value').fill('2');
  await expect(control.getByTestId('sim-item-issue')).toHaveCount(0);
  await expect(page.getByTestId('sim-save-blocked')).toHaveCount(0);

  // Everything with a place in the building is marked in 3D; a label there selects its item in the list.
  await expect(page.getByTestId('sim-item')).toHaveCount(6);
  await expect(scene).toHaveAttribute('data-marks', '4');
  await expect(control).toHaveAttribute('data-selected', 'true');
  // Weather and controls have no place in the building: the view names them beside it.
  await expect(page.getByTestId('sim-scene-also-item')).toHaveText(['Cold snap', '2 boilers out']);
  await page.getByTestId('sim-scene-also-item').first().click();
  await expect(item(page, 'weather')).toHaveAttribute('data-selected', 'true');
  await page.getByTestId('sim-scene-frame').click();
  await expect(boilerLabel).toBeVisible(SCENE);
  await boilerLabel.click();
  await expect(boilers).toHaveAttribute('data-selected', 'true');
  await expect(boilerLabel).toHaveAttribute('data-selected', 'true');

  // ── save: it is in the list ──
  await expect(page.getByTestId('sim-editor')).toHaveAttribute('data-dirty', 'true');
  await page.getByTestId('sim-save').click();
  await expect(page).toHaveURL(/\/whatif$/);
  await listLoaded(page);
  await expect(page.getByTestId('sim-notice')).toContainText(`Saved “${name}”`);
  const card = cardNamed(page, name);
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('sim-card-window')).toContainText('1 Jan 2026, 3 months');
  await expect(card.getByTestId('sim-chip')).toHaveCount(6);
  await expect(card.locator('[data-testid="sim-chip"][data-type="equipment"]').first()).toContainText('Out of service: Arte Roof Boilers B-3/4 (1 unit)');
  await expect(card.locator('[data-testid="sim-chip"][data-type="sensor"]')).toContainText('reads 12 °F');
  await expect(card.locator('[data-testid="sim-chip"][data-type="utility"]')).toContainText('Gas supply lost');
  await expect(card.getByTestId('sim-last-run')).toContainText('Not run yet');
  await expect(card.getByTestId('sim-results')).toHaveCount(0);
  const id = await idOf(card);
  await expect(card.getByTestId('sim-run')).toHaveAttribute('href', `/whatif/${id}?run=new`);

  // ── edit ──
  expect((await page.request.post(`/api/simulations/${id}/runs`)).ok()).toBe(true); // so that "edited since the last run" has a run to refer to
  await card.getByTestId('sim-edit').click();
  await expect(page).toHaveURL(new RegExp(`/whatif/${id}/edit$`));
  await editorReady(page);
  await expect(page.getByTestId('sim-editor')).toHaveAttribute('data-mode', 'edit');
  await expect(page.getByTestId('sim-name')).toHaveValue(name);
  await expect(page.getByTestId('sim-start-date-value')).toHaveValue('2026-01-01');
  await expect(page.getByTestId('sim-item')).toHaveCount(6);
  await expect(item(page, 'utility').getByTestId('sim-item-when-start')).toHaveValue('2');
  await expect(page.getByTestId('sim-editor')).toHaveAttribute('data-dirty', 'false');
  // Removing an item takes it out of the list.
  await item(page, 'utility').getByTestId('sim-item-remove').click();
  await expect(page.getByTestId('sim-item')).toHaveCount(5);
  await page.getByTestId('sim-name').fill(`${name} v2`);
  await expect(page.getByTestId('sim-editor')).toHaveAttribute('data-dirty', 'true');

  // Leaving with unsaved changes asks first — in the page, for Cancel and for any link.
  await page.getByTestId('sim-cancel').click();
  await expect(page.getByTestId('sim-leave-dialog')).toBeVisible();
  await page.getByTestId('sim-leave-stay').click();
  await expect(page.getByTestId('sim-leave-dialog')).toHaveCount(0);
  await page.getByRole('navigation').getByRole('link', { name: 'Dashboard' }).filter({ visible: true }).click();
  await expect(page.getByTestId('sim-leave-dialog')).toBeVisible();
  await page.getByTestId('sim-leave-stay').click();
  await expect(page).toHaveURL(new RegExp(`/whatif/${id}/edit$`));
  await expect(page.getByTestId('sim-name')).toHaveValue(`${name} v2`);

  await page.getByTestId('sim-save').click();
  await expect(page).toHaveURL(/\/whatif$/);
  await listLoaded(page);
  const edited = cardNamed(page, `${name} v2`);
  await expect(edited).toHaveCount(1);
  await expect(cardNamed(page, name)).toHaveCount(0);
  await expect(edited.getByTestId('sim-chip')).toHaveCount(5);
  await expect(edited.getByTestId('sim-last-run')).toContainText('Last run');
  await expect(edited.getByTestId('sim-edited-since')).toBeVisible();
  await expect(edited.getByTestId('sim-results')).toBeVisible();

  // ── duplicate ──
  await edited.getByTestId('sim-duplicate').click();
  await expect(page.getByTestId('sim-notice')).toContainText(`Copied as “${name} v2 (copy)”`);
  const copy = cardNamed(page, `${name} v2 (copy)`);
  await expect(copy).toHaveCount(1);
  await expect(copy.getByTestId('sim-chip')).toHaveCount(5);
  await expect(copy.getByTestId('sim-last-run')).toContainText('Not run yet');

  // ── delete: confirmed in the page ──
  await copy.getByTestId('sim-delete').click();
  await expect(copy.getByTestId('sim-delete-panel')).toContainText('This cannot be undone');
  await copy.getByTestId('sim-delete-cancel').click();
  await expect(copy.getByTestId('sim-delete-panel')).toHaveCount(0);
  await expect(copy).toHaveCount(1);
  await copy.getByTestId('sim-delete').click();
  await copy.getByTestId('sim-delete-confirm').click();
  await expect(copy).toHaveCount(0);
  await expect(page.getByTestId('sim-notice')).toContainText(`Deleted “${name} v2 (copy)”`);
  await edited.getByTestId('sim-delete').click();
  await expect(edited.getByTestId('sim-delete-panel')).toContainText('and its stored runs');
  await edited.getByTestId('sim-delete-confirm').click();
  await expect(edited).toHaveCount(0);

  // ── a deleted starter can be brought back, and the page says which one came back ──
  const chargers = starter(page, 'six-more-chargers');
  await chargers.getByTestId('sim-delete').click();
  await chargers.getByTestId('sim-delete-confirm').click();
  await expect(chargers).toHaveCount(0);
  await expect(page.getByTestId('sim-restore')).toContainText('(1)');
  await page.getByTestId('sim-restore').click();
  await expect(page.getByTestId('sim-notice')).toContainText('Restored the starter simulation: Six more EV chargers');
  await expect(chargers).toHaveCount(1);
  await expect(page.getByTestId('sim-restore')).toHaveCount(0);
  for (const key of STARTERS) await expect(starter(page, key)).toHaveCount(1);
  await page.reload();
  await listLoaded(page);
  await expect(starter(page, 'six-more-chargers')).toHaveCount(1);

  // Everything these pages send goes to the saved simulations: nothing to the building, the alerts or the work orders.
  expect(writes.length).toBeGreaterThan(0);
  expect(writes.filter((w) => !/^(POST|PUT|DELETE) \/api\/simulations(\/|$)/.test(w))).toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a link from a piece of equipment opens a new simulation with it taken out and shown in 3D; clicking in 3D adds', async ({ page }) => {
  const { errors } = watch(page);
  await selectBuilding(page, WESTLAKE);
  // The link the 3D view's equipment panel gives for the Arte roof boilers; the rest of the query goes along.
  await page.goto(`/whatif?node=${ARTE_BOILERS}&from=panel`);
  await expect(page).toHaveURL(new RegExp(`/whatif/new\\?node=${ARTE_BOILERS}&from=panel$`));
  await editorReady(page);

  const boilers = page.locator(`[data-testid="sim-item"][data-node-id="${ARTE_BOILERS}"]`);
  await expect(page.getByTestId('sim-item')).toHaveCount(1);
  await expect(boilers.getByTestId('sim-item-title')).toHaveText('Arte Roof Boilers B-3/4');
  await expect(boilers).toHaveAttribute('data-selected', 'true');
  await expect(boilers.getByTestId('sim-equipment-model')).toContainText('per the twin’s drawing');
  await expect(page.getByTestId('sim-name')).toHaveValue('Arte Roof Boilers B-3/4 out of service');
  await expect(page.getByTestId('sim-editor')).toHaveAttribute('data-dirty', 'true');

  // The 3D view opens on it, marked and labelled.
  const scene = page.getByTestId('sim-scene');
  await expect(page.locator('[data-testid="sim-scene"][data-ready="true"]')).toBeVisible(SCENE);
  await expect(scene).toHaveAttribute('data-marks', '1');
  const label = page.locator(`[data-testid="sim-scene-label"][data-item-id="${ARTE_BOILERS}"]`);
  await expect(label).toBeVisible(SCENE);
  await expect(label).toHaveAttribute('data-included', 'true');

  // The nav has the page between Dashboard and Buildings.
  const nav = page.getByRole('navigation').getByRole('link').filter({ visible: true });
  const labels = (await nav.allTextContents()).map((t) => t.trim());
  expect(labels.indexOf('Simulation')).toBe(labels.indexOf('Dashboard') + 1);
  expect(labels.indexOf('Buildings')).toBe(labels.indexOf('Simulation') + 1);

  // Clicking in 3D: "Show in 3D" puts the boilers in the middle of the view; taken out of the simulation, they are
  // still there to be clicked — which offers to add them, and adding brings the item back.
  await page.getByTestId('sim-scene-sensors').click(); // only what is included: nothing else is in front of the boilers
  await expect(scene).toHaveAttribute('data-sensors', '0');
  await expect(scene).toHaveAttribute('data-camera', 'idle', SCENE);
  await boilers.getByTestId('sim-item-show').click();
  await expect(scene).toHaveAttribute('data-camera', 'moving');
  await expect(scene).toHaveAttribute('data-camera', 'idle', SCENE);
  await boilers.getByTestId('sim-item-remove').click();
  await expect(page.getByTestId('sim-item')).toHaveCount(0);
  await expect(scene).toHaveAttribute('data-marks', '0');
  await expect(label).toHaveCount(0);
  const box = (await scene.boundingBox())!;
  const offer = page.getByTestId('sim-scene-offer');
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // As a person does it: point at it (the scene names what is under the pointer), then click.
  await page.mouse.move(centre.x - 40, centre.y - 40);
  await page.mouse.move(centre.x, centre.y, { steps: 4 });
  await expect(scene.getByText('Arte Roof Boilers B-3/4', { exact: true })).toBeVisible();
  await page.mouse.click(centre.x, centre.y);
  await expect(offer).toBeVisible();
  await expect(offer).toHaveAttribute('data-id', ARTE_BOILERS);
  await expect(offer).toContainText('Arte Roof Boilers B-3/4');
  await expect(page.locator('[data-testid="sim-scene-label"][data-included="false"]')).toContainText('not in the simulation');
  await page.getByTestId('sim-scene-offer-add').click();
  await expect(offer).toHaveCount(0);
  await expect(boilers).toHaveCount(1);
  await expect(boilers).toHaveAttribute('data-selected', 'true');
  await expect(scene).toHaveAttribute('data-marks', '1');
  // Clicking it again selects its item instead of offering it a second time.
  await page.getByTestId('sim-add-weather').click();
  await expect(boilers).toHaveAttribute('data-selected', 'false');
  await page.mouse.move(centre.x - 40, centre.y - 40);
  await page.mouse.move(centre.x, centre.y, { steps: 4 });
  await page.mouse.click(centre.x, centre.y);
  await expect(boilers).toHaveAttribute('data-selected', 'true');
  await expect(offer).toHaveCount(0);
  await item(page, 'weather').getByTestId('sim-item-remove').click();

  expect(errors, errors.join('\n')).toEqual([]);

  // "Save and run" saves it and goes to the results screen, asking for a new run.
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/simulations');
  await page.getByTestId('sim-save-run').click();
  const body = (await (await saved).json()) as { simulation: { id: string; includes: Array<{ label: string }> } };
  expect(body.simulation.includes.map((c) => c.label)).toEqual(['Out of service: Arte Roof Boilers B-3/4']);
  await expect(page).toHaveURL(new RegExp(`/whatif/${body.simulation.id}\\?run=new$`));
  expect((await page.request.delete(`/api/simulations/${body.simulation.id}`)).status()).toBe(200);
});

test('what the server refuses is shown next to the item and the field it names', async ({ page }) => {
  const { errors } = watch(page);
  await selectBuilding(page, WESTLAKE);
  await page.goto('/whatif/new');
  await editorReady(page);
  await page.getByTestId('sim-name').fill(uniqueText('E2E refused'));
  await page.getByTestId('sim-add-control').click();
  await page.getByTestId('sim-add-weather').click();

  // The page's own checks pass; the server (the building may have changed since the page loaded) says no.
  await page.route('**/api/simulations', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'Refused.',
        issues: [
          { itemId: 'control-1', field: 'value', message: 'The server says: at most 1 boiler can be out.' },
          { itemId: 'weather-1', field: null, message: 'The server says: no weather item here.' },
          { itemId: null, field: 'window', message: 'The server says: this window is too long.' },
          { itemId: null, field: null, message: 'The server says: something about the whole simulation.' },
        ],
      }),
    });
  });
  await page.getByTestId('sim-save').click();
  await expect(item(page, 'control').getByTestId('sim-item-issue')).toHaveText(/at most 1 boiler can be out/);
  await expect(item(page, 'control').getByTestId('sim-field-value')).toHaveAttribute('aria-invalid', 'true');
  await expect(item(page, 'weather').getByTestId('sim-item-issue')).toHaveText(/no weather item here/);
  await expect(page.getByTestId('sim-window').getByTestId('sim-issue')).toHaveText(/this window is too long/);
  await expect(page.getByTestId('sim-issue').filter({ hasText: 'something about the whole simulation' })).toBeVisible();
  await expect(page.getByTestId('sim-save-blocked')).toContainText('4 things need to be put right');
  await expect(page).toHaveURL(/\/whatif\/new$/);
  // Changing the item takes its sentence away; the others stay until they are dealt with.
  await item(page, 'control').getByTestId('sim-field-value').fill('2');
  await expect(item(page, 'control').getByTestId('sim-item-issue')).toHaveCount(0);
  await expect(item(page, 'weather').getByTestId('sim-item-issue')).toHaveCount(1);

  // The 400 answer is logged by the browser as a failed request; nothing else may be.
  expect(errors.filter((e) => !/status of 400/.test(e)), errors.join('\n')).toEqual([]);
});

test('a building without a behaviour model says so, in the list and in the editor', async ({ page }) => {
  await selectBuilding(page, WESTLAKE);
  // Every building in the test database has a model, so the server's answer for one that has none is played back.
  const noModel = { status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'This building has no behaviour model' }) };
  await page.route(/\/api\/simulations(\/catalog)?\?buildingId=/, (route) => route.fulfill(noModel));
  await page.goto('/whatif');
  await expect(page.getByTestId('whatif-unsupported')).toContainText('this building has none');
  await expect(page.getByTestId('sim-new')).toHaveCount(0);
  await expect(page.getByTestId('sim-card')).toHaveCount(0);
  await page.goto('/whatif/new');
  await expect(page.getByTestId('whatif-unsupported')).toContainText('this building has none');
  await expect(page.getByTestId('sim-save')).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the 3D view is folded away under the form and opens on request', async ({ page }) => {
    const { errors } = watch(page);
    await selectBuilding(page, WESTLAKE);
    await page.goto(`/whatif/new?node=${ARTE_BOILERS}`);
    await editorReady(page);
    await expect(page.getByTestId('sim-item')).toHaveCount(1);
    await expect(page.getByTestId('sim-scene')).toHaveCount(0);
    await expect(page.getByTestId('sim-scene-toggle')).toContainText('1 marked');
    await page.getByTestId('sim-item-show').click();
    await expect(page.locator('[data-testid="sim-scene"][data-ready="true"]')).toBeVisible(SCENE);
    await expect(page.locator(`[data-testid="sim-scene-label"][data-item-id="${ARTE_BOILERS}"]`)).toBeVisible(SCENE);
    // Nothing is wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
