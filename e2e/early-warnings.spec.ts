/**
 * Early warnings (README "Early warnings"): a slow fault is announced before
 * its alert fires, on every view, without ever counting as an alert.
 *
 * Driven only through `data-testid`s: `early-warnings` (container, `data-count`),
 * `early-warning` (item, `data-sensor-id`, `data-kind`), and the simulator's
 * `sim-early-<scenarioId>` control, which starts a fixed scenario with a recent
 * onset (the chiller fault 2 h in: drifting, 1–2 h before its alert).
 */
import { expect, test } from '@playwright/test';
import { LIVE, expectNavCount, startSession } from './helpers';

const CHILLER = 'w22-htl-f119-hvac-1';

test('a drifting point is announced as an early warning before any alert exists', async ({ page }) => {
  const s = await startSession(page);

  // Healthy building: the section is there and says there is nothing.
  const section = page.getByTestId('alerts-page').getByTestId('early-warnings');
  await expect(section).toHaveAttribute('data-count', '0', LIVE);
  await expect(section).toContainText('No early warnings');
  await expect(section.getByTestId('early-warning')).toHaveCount(0);

  // Start the slow chiller fault with a recent onset.
  await s.sim.open();
  await page.getByTestId('sim-early-chiller-degradation').click();
  await expect(s.sim.scenario('chiller-degradation')).toHaveAttribute('data-running', 'true');
  await s.sim.close();

  // Alerts page: the warning appears without a reload, in words, marked as test data …
  const warning = section.locator(`[data-testid="early-warning"][data-sensor-id="${CHILLER}"]`);
  await expect(warning).toBeVisible(LIVE);
  await expect(warning).toHaveAttribute('data-kind', 'drifting-up');
  await expect(warning).toContainText(/Chilled Water Supply is drifting up 0\.3\d °F\/h/);
  await expect(warning).toContainText(/reaches its 48 °F limit in about \d/);
  await expect(warning.locator('[data-testid="data-origin"][data-origin="test"]')).toBeVisible();
  // … and it is not an alert: no row, no count.
  await expect(s.alerts.rows).toHaveCount(0);
  await expect(s.alerts.empty).toBeVisible();
  await expect(page.getByTestId('alerts-filter-open')).toContainText('0');
  await expectNavCount(page, 0);

  // Dashboard: the same warning under the health overview; health still shows nothing open.
  await page.goto('/dashboard');
  const onDashboard = page.locator(`[data-testid="early-warning"][data-sensor-id="${CHILLER}"]`);
  await expect(onDashboard).toBeVisible(LIVE);
  await expect(page.getByTestId('early-warnings')).toHaveAttribute('data-count', '1');
  await expect(page.getByTestId('health-critical-count')).toHaveText('0');
  await expect(page.getByTestId('health-warning-count')).toHaveText('0');
  await expect(page.getByTestId('dashboard-active-alerts').getByTestId('alert-row')).toHaveCount(0);

  // The warning links to the point: 3D view, point selected, warning and projection shown — still no alarm.
  await onDashboard.click();
  const panel = page.getByTestId('sensor-panel');
  await expect(panel).toHaveAttribute('data-sensor-id', CHILLER, { timeout: 60_000 });
  await expect(page.getByTestId('scene-root')).toHaveAttribute('data-alert-sensor-count', '0');
  await expect(panel.getByTestId('sensor-panel-early-warning')).toContainText('drifting up', LIVE);
  await expect(panel.getByTestId('sensor-panel-alert')).toHaveCount(0);
  await expect(panel.getByTestId('trend-legend')).toHaveAttribute('data-projection', 'true', LIVE);
  await expect(panel.getByTestId('trend-legend')).toContainText('Expected');

  // Repairing / resetting the simulation takes the warning away again.
  await s.alerts.goto();
  await s.sim.reset();
  await expect(section).toHaveAttribute('data-count', '0', LIVE);
  await expect(s.alerts.rows).toHaveCount(0);
});
