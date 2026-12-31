/**
 * 3D fault view: a fault → one click → the 3D view focused on it, showing
 * only what is relevant, with its panel, its context actions and a way back.
 *
 * Driven through `data-testid`s only. The canvas itself is not clicked:
 * every item of the scene is also a row in the panel's list, with the same
 * context menu.
 */
import { expect, test, type Page } from '@playwright/test';
import { LIVE, WESTLAKE, selectBuilding, startAndGetAlertId, startSession } from './helpers';

const POWER = { id: 'power-loss', sensorId: 'w22-rtl-f301-elec-2' };
const FEEDER = 'w22-elec-azur-r1'; // Azur Main Distribution: the nearest drawn feed of the house panel
const SCENE = { timeout: 60_000 };

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

test('alert → "View fault in 3D" → fault focus: relevant set, panel, show everything, context action, Esc', async ({ page }) => {
  const errors = collectErrors(page);
  const s = await startSession(page);
  const alertId = await startAndGetAlertId(s, POWER.id, POWER.sensorId);
  const detail = await s.alerts.openDetail(alertId);

  await test.step('one click from the alert into the 3D view, focused on the fault', async () => {
    await detail.part('alert-fault-focus').click();
    await page.waitForURL((url) => url.pathname === '/' && url.searchParams.get('alert') === alertId);

    const focus = page.getByTestId('fault-focus');
    await expect(focus).toHaveAttribute('data-state', 'ready', SCENE);
    await expect(focus).toHaveAttribute('data-subject', 'alert');
    await expect(focus).toHaveAttribute('data-subject-id', alertId);
    await expect(page.getByTestId('focus-chip-title')).toContainText('Azur House Panel');

    // The relevant set: the panel in alarm, its feed back to the service, and the points beside it.
    const count = Number(await focus.getAttribute('data-relevant-count'));
    expect(count).toBeGreaterThanOrEqual(4);
    await expect(page.getByTestId('focus-item')).toHaveCount(count);

    // It takes the place of the structure window and of the point's own panel.
    await expect(page.getByTestId('scene-window')).toHaveCount(0);
    await expect(page.getByTestId('sensor-panel')).toHaveCount(0);
    await expect(page.locator('canvas')).toBeVisible();
  });

  await test.step('the panel says what is affected, by role, with live values and their age', async () => {
    const panel = page.getByTestId('fault-focus-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('focus-title')).toContainText('Azur House Panel');
    await expect(panel.getByTestId('focus-status')).toContainText('Critical');
    await expect(panel.locator('[data-testid="focus-summary-line"][data-role="cause"]')).toContainText('Azur House Panel');
    await expect(panel.locator('[data-testid="focus-summary-line"][data-role="upstream"]')).toContainText('Azur Main Distribution');

    const cause = panel.locator(`[data-testid="focus-item"][data-item-id="${POWER.sensorId}"]`);
    await expect(cause).toHaveAttribute('data-role', 'cause');
    await expect(cause).toHaveAttribute('data-basis', 'measured');
    await expect(cause.getByTestId('focus-live-value')).toContainText('0 kW', LIVE);
    await expect(cause.getByTestId('focus-freshness')).toContainText(/updated|just now/);
    // Generated readings carry the test-data mark.
    await expect(cause.getByTestId('data-origin')).toHaveAttribute('data-origin', 'test');

    const feeder = panel.locator(`[data-testid="focus-item"][data-item-id="${FEEDER}"]`);
    await expect(feeder).toHaveAttribute('data-role', 'upstream');
    // The point ↔ equipment tie is not in the drawing, and is not presented as if it were.
    await expect(feeder).toHaveAttribute('data-basis', 'inferred');
    await expect(panel.locator('[data-testid="focus-item"][data-item-id="w22-elec-swgr"]')).toHaveAttribute('data-basis', 'drawing');

    await expect(panel.getByTestId('focus-trend')).toHaveAttribute('data-sensor-id', POWER.sensorId);
    await panel.getByTestId('focus-limits-toggle').click();
    await expect(panel.getByTestId('focus-limits')).toContainText('not drawn');

    // The demo administrator may act on it.
    await expect(panel.getByTestId('focus-action-acknowledge')).toBeVisible();
    await expect(panel.getByTestId('focus-action-open-alert')).toHaveAttribute('href', /\/alerts\?alert=/);
    await expect(panel.getByTestId('focus-action-what-if')).toHaveAttribute('href', `/whatif?node=${FEEDER}`);
  });

  await test.step('"show everything" toggles the rest of the building back in, and out again', async () => {
    const toggle = page.getByTestId('focus-show-all');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle).toHaveText('Only relevant');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  await test.step('stepping along the chain: cause first', async () => {
    await page.getByTestId('focus-next').click();
    await expect(page.getByTestId('focus-step')).toHaveText(/^1 of \d+$/);
    await expect(page.locator('[data-testid="focus-item"][data-current="true"]')).toHaveAttribute('data-item-id', POWER.sensorId);
    await page.keyboard.press('.');
    await expect(page.getByTestId('focus-step')).toHaveText(/^2 of \d+$/);
    await expect(page.locator('[data-testid="focus-item"][data-current="true"]')).toHaveAttribute('data-item-id', FEEDER);
    await page.keyboard.press(',');
    await expect(page.getByTestId('focus-step')).toHaveText(/^1 of \d+$/);
  });

  await test.step('context action "Show what it feeds" re-runs the focus on that equipment', async () => {
    await page.locator(`[data-testid="focus-item"][data-item-id="${FEEDER}"]`).getByTestId('focus-item-menu').click();
    const menu = page.getByTestId('focus-menu');
    await expect(menu).toBeVisible();
    await expect(menu).toContainText('Azur Main Distribution');
    await expect(menu.getByTestId('focus-menu-fed-by')).toBeVisible();
    await expect(menu.getByTestId('focus-menu-what-if')).toHaveAttribute('href', `/whatif?node=${FEEDER}`);
    await menu.getByTestId('focus-menu-feeds').click();
    await expect(menu).toHaveCount(0);

    const focus = page.getByTestId('fault-focus');
    await expect(focus).toHaveAttribute('data-subject', 'node');
    await expect(focus).toHaveAttribute('data-subject-id', FEEDER);
    await expect(focus).toHaveAttribute('data-trace', 'feeds');
    await expect(focus).toHaveAttribute('data-depth', '2');
    await expect(page).toHaveURL(new RegExp(`[?&]node=${FEEDER}(&|$)`));
    await expect(page).toHaveURL(/[?&]focus=1/);
    await expect(page).toHaveURL(/[?&]trace=feeds/);
    await expect(page.getByTestId('focus-chip-title')).toHaveText('What Azur Main Distribution feeds');

    const panel = page.getByTestId('fault-focus-panel');
    await expect(panel.locator(`[data-testid="focus-item"][data-item-id="${FEEDER}"]`)).toHaveAttribute('data-role', 'subject');
    await expect(panel.locator('[data-testid="focus-item"][data-item-id="w22-elec-azur-r2"]')).toHaveAttribute('data-role', 'downstream');
    await expect(panel.locator('[data-testid="focus-item"][data-item-id="w22-elec-azur-r3"]')).toHaveAttribute('data-role', 'downstream');
    await expect(panel.locator('[data-testid="focus-item"][data-role="upstream"]')).toHaveCount(0);
    // A trace is not a fault: nothing to acknowledge.
    await expect(panel.getByTestId('focus-action-acknowledge')).toHaveCount(0);
  });

  await test.step('Esc: back to the fault, then out to where the operator was', async () => {
    await page.keyboard.press('Escape');
    const focus = page.getByTestId('fault-focus');
    await expect(focus).toHaveAttribute('data-subject', 'alert');
    await expect(focus).toHaveAttribute('data-depth', '1');
    await expect(page).toHaveURL(/[?&]alert=/);

    await page.keyboard.press('Escape');
    await expect(focus).toHaveCount(0);
    await expect(page.getByTestId('fault-focus-panel')).toHaveCount(0);
    await expect(page.getByTestId('scene-breadcrumb')).toBeVisible();
    await expect(page).not.toHaveURL(/[?&](alert|node|focus|trace)=/);
    // The fault itself is of course still there.
    await expect(page.getByTestId('scene-root')).toHaveAttribute('data-alert-sensor-count', '1');
  });

  await test.step('from the scene: the alerts list over the 3D view enters fault focus too', async () => {
    await page.locator(`[data-testid="scene-alert-item"][data-sensor-id="${POWER.sensorId}"]`).click();
    await expect(page.getByTestId('fault-focus')).toHaveAttribute('data-subject-id', alertId);
    await page.getByTestId('focus-exit').click();
    await expect(page.getByTestId('fault-focus')).toHaveCount(0);
  });

  expect(errors, 'console errors').toEqual([]);
});

test('deep links: equipment without a fault, an id that does not exist, and ?sensor= as before', async ({ page }) => {
  const errors = collectErrors(page);
  await selectBuilding(page, WESTLAKE);

  await page.goto('/?node=w22-hvac-ch&focus=1');
  const focus = page.getByTestId('fault-focus');
  await expect(focus).toHaveAttribute('data-state', 'ready', SCENE);
  await expect(focus).toHaveAttribute('data-subject', 'node');
  await expect(focus).toHaveAttribute('data-trace', 'both');
  const panel = page.getByTestId('fault-focus-panel');
  await expect(panel.getByTestId('focus-status')).toContainText('no fault');
  await expect(panel.locator('[data-testid="focus-item"][data-item-id="w22-hvac-ct"]')).toHaveAttribute('data-role', 'upstream');
  await expect(panel.locator('[data-testid="focus-item"][data-item-id="w22-hvac-r-res"]')).toHaveAttribute('data-role', 'downstream');

  // An alert that is not there: said plainly, with a way out — never an empty scene.
  await page.goto('/?alert=power-loss%3Ano-such-sensor%3A2020-01-01T00%3A00%3A00.000Z');
  await expect(page.getByTestId('fault-focus')).toHaveAttribute('data-state', 'missing', SCENE);
  await expect(page.getByTestId('fault-focus-missing')).toContainText('not in the list');
  await expect(page.getByTestId('fault-focus-panel')).toHaveCount(0);
  await page.getByTestId('focus-exit').click();
  await expect(page.getByTestId('fault-focus')).toHaveCount(0);
  await expect(page.getByTestId('scene-breadcrumb')).toBeVisible();

  // The existing address of a point is untouched by all this.
  await page.goto(`/?sensor=${POWER.sensorId}`);
  await expect(page.getByTestId('sensor-panel')).toHaveAttribute('data-sensor-id', POWER.sensorId, SCENE);
  await expect(page.getByTestId('fault-focus')).toHaveCount(0);

  expect(errors, 'console errors').toEqual([]);
});
