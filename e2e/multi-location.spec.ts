/**
 * Two locations under one management (2200 Westlake and Newmark Tower).
 *
 * Every screen shows one building. These tests hold the app to what a manager
 * of several needs: a fault at one location is seen while the other is on
 * screen, each location has its own faults and nothing of the other's, a link
 * opens on the building it is about, and a technician's jobs say where they are.
 */
import { expect, test, type Page } from '@playwright/test';
import { AlertsPage, BUILDING_STORAGE_KEY, LIVE, Simulator, expectNavCount, navCount, uniqueText } from './helpers';

const WESTLAKE = '2200-westlake';
const NEWMARK = 'newmark-tower';
const TECHNICIAN = 'user-demo-technician';

/** Selects a building once (not pinned: the tests switch buildings) and starts from a reset simulation. */
async function start(page: Page, buildingId: string) {
  await page.goto('/alerts');
  await page.evaluate(([key, id]) => window.localStorage.setItem(key, id), [BUILDING_STORAGE_KEY, buildingId] as const);
  await page.reload();
  const alerts = new AlertsPage(page);
  const sim = new Simulator(page);
  await expect(selector(page)).toHaveAttribute('data-building-id', buildingId);
  await sim.reset();
  await expectNavCount(page, 0);
  return { alerts, sim };
}

const selector = (page: Page) => page.getByTestId('building-selector').filter({ visible: true });

async function switchTo(page: Page, buildingId: string) {
  await selector(page).click();
  await page.getByTestId(`building-option-${buildingId}`).filter({ visible: true }).click();
  await expect(selector(page)).toHaveAttribute('data-building-id', buildingId);
}

test('a fault at one location is seen from the other, and each location keeps its own', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  const { alerts, sim } = await start(page, WESTLAKE);
  await sim.start('gas-leak');
  await expect(alerts.rows).toHaveCount(1, LIVE);
  await expectNavCount(page, 1);
  // Nothing to say about the other location while it is normal.
  await expect(page.getByTestId('other-locations')).toHaveCount(0);

  // Look at Newmark Tower: its own list is empty…
  await switchTo(page, NEWMARK);
  await expect(alerts.rows).toHaveCount(0, LIVE);
  await expect(alerts.empty).toBeVisible();
  // …but the fault at 2200 Westlake is not out of sight: the bell still counts it,
  await expect(navCount(page).first()).toHaveText('1', LIVE);
  await expect(navCount(page).first()).toHaveAttribute('data-here', '0');
  await expect(navCount(page).first()).toHaveAttribute('data-elsewhere', '1');
  await expect(navCount(page).first()).toHaveAttribute('data-severity', 'critical');
  // the selector is marked,
  await expect(page.getByTestId('building-selector-others').filter({ visible: true })).toHaveAttribute('data-status', 'critical');
  // and the page says which location, what, and offers the way there.
  const other = page.getByTestId(`other-location-${WESTLAKE}`);
  await expect(other).toHaveAttribute('data-status', 'critical');
  await expect(other).toContainText('2200 Westlake');
  await expect(other).toContainText('1 critical');
  await expect(other).toContainText(/gas leak/i);

  // The simulator offers this building's scenarios, not the other's, and says a fault runs elsewhere.
  await sim.open();
  await expect(sim.scenario('nmk-freezer-warming')).toBeVisible();
  await expect(sim.scenario('nmk-sprinkler-flow')).toBeVisible();
  await expect(sim.scenario('gas-leak')).toHaveCount(0);
  await expect(sim.scenario('chiller-degradation')).toHaveCount(0);
  await expect(page.getByTestId('simulator-elsewhere')).toContainText('2200 Westlake');
  await expect(page.getByTestId('simulator-unsupported')).toHaveCount(0);
  await sim.close();

  // A fault here: one alert in this list, two on the bell.
  await sim.start('nmk-sprinkler-flow');
  await expect(alerts.rows).toHaveCount(1, LIVE);
  await expect(alerts.rows.first()).toContainText('Newmark L9 Sprinkler Flow');
  await expect(navCount(page).first()).toHaveText('2', LIVE);
  await expect(navCount(page).first()).toHaveAttribute('data-here', '1');

  // The dashboard says the same.
  await page.goto('/dashboard');
  await expect(page.getByTestId(`other-location-${WESTLAKE}`)).toContainText(/gas leak/i, LIVE);

  // One click takes the manager to the other location; from there the banner is about this one.
  await page.getByTestId(`other-location-switch-${WESTLAKE}`).click();
  await expect(selector(page)).toHaveAttribute('data-building-id', WESTLAKE);
  await expect(page.getByTestId(`other-location-${NEWMARK}`)).toContainText(/Sprinkler/i, LIVE);
  await expect(page.getByTestId(`other-location-${WESTLAKE}`)).toHaveCount(0);

  // The buildings page shows both at once.
  await page.goto('/buildings');
  await expect(page.getByTestId(`building-card-status-${WESTLAKE}`)).toHaveAttribute('data-status', 'critical', LIVE);
  await expect(page.getByTestId(`building-card-status-${NEWMARK}`)).toHaveAttribute('data-status', 'critical', LIVE);
  await expect(page.getByTestId(`building-card-status-${NEWMARK}`)).toContainText('1 critical');

  // Repairing one location's fault leaves the other's alone.
  await page.goto('/alerts');
  await sim.stop('gas-leak');
  await switchTo(page, NEWMARK);
  await expect(alerts.rows).toHaveCount(1, LIVE);
  await sim.reset();
  await expectNavCount(page, 0);
  await expect(page.getByTestId('other-locations')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a link to a point, an alert or a piece of equipment opens on the building it belongs to', async ({ page }) => {
  const { alerts, sim } = await start(page, NEWMARK);
  await sim.start('nmk-freezer-warming');
  await expect(alerts.rows).toHaveCount(1, LIVE);
  const alertId = (await alerts.rows.first().getAttribute('data-alert-id'))!;

  // Looking at 2200 Westlake, a colleague's link to the Newmark alert arrives.
  await switchTo(page, WESTLAKE);
  await expect(alerts.rows).toHaveCount(0, LIVE);
  await page.goto(`/alerts?alert=${encodeURIComponent(alertId)}`);
  await expect(selector(page)).toHaveAttribute('data-building-id', NEWMARK, LIVE);
  await expect(page.getByTestId('alert-detail')).toContainText('Walk-In Freezer', LIVE);

  // A point of 2200 Westlake in the 3D view, while Newmark Tower is selected.
  await page.goto('/?sensor=w22-htl-f101-gas-1');
  await expect(selector(page)).toHaveAttribute('data-building-id', WESTLAKE, LIVE);
  await expect(page.getByText('La Loba Wood-Fire & Range Line').first()).toBeVisible(LIVE);

  // Equipment of Newmark Tower.
  await page.goto('/?node=nmk-elec-ev&focus=1');
  await expect(selector(page)).toHaveAttribute('data-building-id', NEWMARK, LIVE);

  // A first visit (nothing selected yet, so the app fills in the first building): the link still wins.
  await page.evaluate((key) => window.localStorage.removeItem(key), BUILDING_STORAGE_KEY);
  await page.goto('/?sensor=nmk-res-f109-fire-2');
  await expect(selector(page)).toHaveAttribute('data-building-id', NEWMARK, LIVE);
  await expect(page.getByText('Newmark L9 Sprinkler Flow').first()).toBeVisible(LIVE);

  // A link that names nothing of this organisation leaves the selection alone.
  await page.goto('/?sensor=does-not-exist');
  await page.waitForResponse((r) => r.url().includes('/api/portfolio/locate'));
  await expect(selector(page)).toHaveAttribute('data-building-id', NEWMARK);

  // Switching by hand on an address that names another building is not undone — neither after the
  // address has been answered…
  const answered = page.waitForResponse((r) => r.url().includes('/api/portfolio/locate'));
  await page.goto(`/alerts?alert=${encodeURIComponent(alertId)}`);
  await answered;
  await expect(selector(page)).toHaveAttribute('data-building-id', NEWMARK, LIVE);
  await switchTo(page, WESTLAKE);
  await page.waitForTimeout(1500);
  await expect(selector(page)).toHaveAttribute('data-building-id', WESTLAKE);

  // …nor when the answer arrives after the switch (a slow answer must not override the choice).
  await switchTo(page, NEWMARK);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/portfolio/locate**', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/?sensor=w22-htl-f101-gas-1');
  // The answer (2200 Westlake) is held back while the user picks Westlake and then Newmark Tower again.
  await switchTo(page, WESTLAKE);
  await switchTo(page, NEWMARK);
  const late = page.waitForResponse((r) => r.url().includes('/api/portfolio/locate'));
  release();
  await late;
  await page.waitForTimeout(500);
  await expect(selector(page)).toHaveAttribute('data-building-id', NEWMARK);
  await page.unroute('**/api/portfolio/locate**');

  await page.goto('/alerts');
  await sim.reset();
});

test('the technician\'s jobs say which location each is at', async ({ page }) => {
  const { sim } = await start(page, WESTLAKE);

  async function dispatch(scenario: string, title: string) {
    await sim.start(scenario);
    const card = page.getByTestId('incidents').getByTestId('incident');
    await expect(card).toHaveCount(1, LIVE);
    await card.click();
    const form = page.getByTestId('incident-detail').getByTestId('incident-dispatch');
    await form.getByTestId('dispatch-title').fill(title);
    await form.getByTestId('dispatch-assignee').selectOption(TECHNICIAN);
    await form.getByTestId('dispatch-submit').click();
    const order = page.getByTestId('incident-detail').getByTestId('incident-workorder');
    await expect(order.getByTestId('workorder-status')).toHaveAttribute('data-status', 'requested');
    return (await order.getAttribute('data-workorder-id'))!;
  }

  // The same kind of fault at both locations: the titles alone would not tell them apart.
  const westlakeJob = await dispatch('refrigeration-loss', uniqueText('Freezer warming'));
  await page.goto('/alerts');
  await switchTo(page, NEWMARK);
  const newmarkJob = await dispatch('nmk-freezer-warming', uniqueText('Freezer warming'));

  await page.goto(`/tech?as=${TECHNICIAN}`);
  const job = (id: string) => page.locator(`a[href*="/tech/${id}"]`);
  await expect(job(westlakeJob).getByTestId('tech-job-location')).toContainText('2200 Westlake', LIVE);
  await expect(job(westlakeJob).getByTestId('tech-job-location')).toContainText('900 Lenora St');
  await expect(job(newmarkJob).getByTestId('tech-job-location')).toContainText('Newmark Tower');
  await expect(job(newmarkJob).getByTestId('tech-job-location')).toContainText('1415 2nd Ave');

  // The job itself says where, whichever building happens to be selected, and its 3D link goes there.
  await page.goto(`/tech/${westlakeJob}?as=${TECHNICIAN}`);
  await expect(page.getByTestId('tech-location')).toContainText('2200 Westlake', LIVE);
  await expect(selector(page)).toHaveAttribute('data-building-id', NEWMARK);
  await page.getByTestId('tech-view-3d').click();
  await expect(selector(page)).toHaveAttribute('data-building-id', WESTLAKE, LIVE);

  await page.goto('/alerts');
  await sim.reset();
});
