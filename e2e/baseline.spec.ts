/**
 * docs/MONITORING_SCENARIOS.md §3 "Healthy baseline" and §7 last sentence:
 * with no scenario running there are no open alerts on any bundled building.
 */
import { expect, test } from '@playwright/test';
import { SCENARIOS } from '../src/lib/monitoring/scenarios';
import {
  CASCADE,
  WESTLAKE,
  AlertsPage,
  Simulator,
  expectNavCount,
  selectBuilding,
  sensorTotal,
  startSession,
  structureIds,
} from './helpers';

test.describe('healthy baseline — no scenario running', () => {
  for (const buildingId of [WESTLAKE, CASCADE]) {
    test(`${buildingId}: no open alerts, dashboard counts 0, all sensors online, every structure ok`, async ({ page }) => {
      await selectBuilding(page, buildingId);
      const alerts = new AlertsPage(page);

      await alerts.goto();
      await alerts.filter('open');
      await expect(alerts.empty).toBeVisible();
      await expect(alerts.rows).toHaveCount(0);
      await expectNavCount(page, 0);

      await page.goto('/dashboard');
      const health = page.getByTestId('dashboard-health');
      await expect(health).toBeVisible();
      await expect(health.getByTestId('health-critical-count')).toHaveText('0');
      await expect(health.getByTestId('health-warning-count')).toHaveText('0');

      const total = sensorTotal(buildingId);
      await expect(health.getByTestId('health-sensors-online')).toHaveText(
        new RegExp(`(^|\\D)${total}\\s*/\\s*${total}(\\D|$)`),
      );

      await expect(page.getByTestId('dashboard-active-alerts')).toBeVisible();
      await expect(page.getByTestId('dashboard-active-alerts').getByTestId('alert-row')).toHaveCount(0);

      // Buildings that have structures show one chip per structure, all ok.
      for (const id of structureIds(buildingId)) {
        const chip = page.getByTestId(`structure-health-${id}`);
        await expect(chip).toBeVisible();
        await expect(chip).toHaveAttribute('data-status', 'ok');
      }
      const chips = page.locator('[data-testid^="structure-health-"]');
      const statuses = await chips.evaluateAll((els) => els.map((el) => el.getAttribute('data-status')));
      expect(statuses.length).toBe(structureIds(buildingId).length);
      expect(statuses.every((s) => s === 'ok'), `structure statuses: ${statuses.join(', ')}`).toBe(true);

      await expectNavCount(page, 0);
    });
  }

  test('the 3D view has no sensor in alarm', async ({ page }) => {
    await selectBuilding(page, WESTLAKE);
    await page.goto('/');
    const scene = page.getByTestId('scene-root');
    await expect(scene).toBeVisible();
    await expect(scene).toHaveAttribute('data-alert-sensor-count', '0');
    await expect(scene).toHaveAttribute('data-selected-sensor', '');
  });

  test('the simulator lists all ten scenarios, none running', async ({ page }) => {
    expect(SCENARIOS).toHaveLength(10);
    await startSession(page);
    const sim = new Simulator(page);
    await sim.open();
    for (const scenario of SCENARIOS) {
      const item = sim.scenario(scenario.id);
      await expect(item).toBeVisible();
      await expect(item).toHaveAttribute('data-running', 'false');
      await expect(page.getByTestId(`sim-start-${scenario.id}`)).toBeAttached();
      await expect(page.getByTestId(`sim-stop-${scenario.id}`)).toBeAttached();
    }
    await expect(page.locator('[data-testid^="sim-scenario-"]')).toHaveCount(10);
    await expect(page.getByTestId('sim-reset')).toBeVisible();
  });
});
