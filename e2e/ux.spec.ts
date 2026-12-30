/**
 * Cross-cutting checks from docs/MONITORING_SCENARIOS.md §6 / §7 that are not
 * tied to a single scenario.
 */
import { expect, test } from '@playwright/test';
import { SCENARIOS, getScenario } from '../src/lib/monitoring/scenarios';
import {
  LIVE,
  WESTLAKE,
  AlertsPage,
  expectNavCount,
  healthySensorId,
  selectBuilding,
  startAndGetAlertId,
  startSession,
  uniqueText,
} from './helpers';

const CRITICAL = getScenario('fire-alarm');
const WARNING = getScenario('water-leak');

test.describe('monitoring UX', () => {
  test('deep link /alerts?alert=<id> opens the detail directly; operator name is remembered', async ({ page }) => {
    const session = await startSession(page);
    const { alerts, operator } = session;
    const alertId = await startAndGetAlertId(session, CRITICAL.id, CRITICAL.sensorId);

    // Fresh load of the deep link — no row is clicked.
    await page.goto(`/alerts?alert=${encodeURIComponent(alertId)}`);
    const detailRoot = alerts.detail(alertId);
    await expect(detailRoot).toBeVisible();
    await expect(page.getByTestId('alert-detail')).toHaveCount(1);
    await expect(detailRoot.getByTestId('alert-title')).not.toBeEmpty();
    await expect(detailRoot.getByTestId('alert-severity')).toContainText(/critical/i);

    // Acknowledge under a name, reload: the name is still there.
    const detail = await alerts.openDetail(alertId);
    await detail.setActor(operator);
    await detail.acknowledge();
    await expect(detail.timelineEntries.filter({ hasText: operator })).toHaveCount(1);

    await page.goto(`/alerts?alert=${encodeURIComponent(alertId)}`);
    await expect(alerts.detail(alertId)).toBeVisible();
    await expect(alerts.detail(alertId).getByTestId('alert-actor-input')).toHaveValue(operator);
    // Operator actions are persisted: the acknowledgement survives the reload.
    await expect(alerts.detail(alertId).getByTestId('timeline-entry').filter({ hasText: operator })).toHaveCount(1);
    await expect(alerts.rowById(alertId)).toHaveAttribute('data-workflow', 'acknowledged');
  });

  test('/?sensor=<id> for a healthy sensor shows sensor-panel without sensor-panel-alert', async ({ page }) => {
    const sensorId = healthySensorId(WESTLAKE, SCENARIOS.map((s) => s.sensorId));
    await selectBuilding(page, WESTLAKE);
    await page.goto(`/?sensor=${encodeURIComponent(sensorId)}`);

    const scene = page.getByTestId('scene-root');
    await expect(scene).toBeVisible();
    await expect(scene).toHaveAttribute('data-selected-sensor', sensorId);
    await expect(scene).toHaveAttribute('data-alert-sensor-count', '0');

    const panel = page.getByTestId('sensor-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-sensor-id', sensorId);
    await expect(page.getByTestId('sensor-panel-alert')).toHaveCount(0);
  });

  test('two scenarios → two open alerts, critical before warning, nav count 2; reset clears them', async ({ page }) => {
    const { alerts, sim } = await startSession(page);

    // Warning first, so severity (not start order) has to drive the ordering.
    await sim.start(WARNING.id);
    await expect(alerts.rowBySensor(WARNING.sensorId)).toBeVisible(LIVE);
    await sim.start(CRITICAL.id);
    await expect(alerts.rowBySensor(CRITICAL.sensorId)).toBeVisible(LIVE);

    await alerts.filter('open');
    await expect(alerts.rows).toHaveCount(2);
    await expect(alerts.rows.nth(0)).toHaveAttribute('data-severity', 'critical');
    await expect(alerts.rows.nth(0)).toHaveAttribute('data-sensor-id', CRITICAL.sensorId);
    await expect(alerts.rows.nth(0)).toHaveAttribute('data-fault-type', CRITICAL.faultType);
    await expect(alerts.rows.nth(1)).toHaveAttribute('data-severity', 'warning');
    await expect(alerts.rows.nth(1)).toHaveAttribute('data-sensor-id', WARNING.sensorId);
    await expect(alerts.rows.nth(1)).toHaveAttribute('data-fault-type', WARNING.faultType);
    await expectNavCount(page, 2);

    // Same picture on the dashboard and in the 3D view.
    await page.goto('/dashboard');
    const dashRows = page.getByTestId('dashboard-active-alerts').getByTestId('alert-row');
    await expect(dashRows).toHaveCount(2);
    await expect(dashRows.nth(0)).toHaveAttribute('data-severity', 'critical');
    await expect(dashRows.nth(1)).toHaveAttribute('data-severity', 'warning');
    await expect(page.getByTestId('health-critical-count')).toHaveText('1');
    await expect(page.getByTestId('health-warning-count')).toHaveText('1');
    await expectNavCount(page, 2);

    await page.goto('/');
    await expect(page.getByTestId('scene-root')).toHaveAttribute('data-alert-sensor-count', '2');

    // Reset removes every run.
    await alerts.goto();
    await alerts.filter('open');
    await expect(alerts.rows).toHaveCount(2);
    await sim.reset();
    await expect(alerts.rows).toHaveCount(0, LIVE);
    await expect(alerts.empty).toBeVisible();
    await expectNavCount(page, 0);
    await sim.open();
    await expect(sim.scenario(WARNING.id)).toHaveAttribute('data-running', 'false');
    await expect(sim.scenario(CRITICAL.id)).toHaveAttribute('data-running', 'false');
  });

  test('a resolved alert can be reopened and returns to Open as new', async ({ page }) => {
    const session = await startSession(page);
    const { alerts, operator } = session;
    const alertId = await startAndGetAlertId(session, WARNING.id, WARNING.sensorId);

    let detail = await alerts.openDetail(alertId);
    await expect(detail.part('alert-reopen-button')).toHaveCount(0);
    await detail.setActor(operator);
    await detail.acknowledge();
    await expect(alerts.rowById(alertId)).toHaveAttribute('data-workflow', 'acknowledged');
    const resolution = uniqueText('Closed by mistake');
    await expect(detail.part('alert-resolve-confirm')).toBeDisabled();
    await detail.resolve(resolution);

    await alerts.filter('open');
    await expect(alerts.rowById(alertId)).toHaveCount(0);
    await expectNavCount(page, 0);

    await alerts.filter('resolved');
    await expect(alerts.rowById(alertId)).toHaveAttribute('data-workflow', 'resolved');
    detail = await alerts.openDetail(alertId);
    await detail.part('alert-reopen-button').click();

    await alerts.filter('open');
    await expect(alerts.rowById(alertId)).toBeVisible();
    await expect(alerts.rowById(alertId)).toHaveAttribute('data-workflow', 'new');
    await expectNavCount(page, 1);
    await alerts.filter('all');
    await expect(alerts.rowById(alertId)).toBeVisible();
  });
});

test.describe('monitoring UX on a phone (390 × 844)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('an alert detail can be opened and acknowledged', async ({ page }) => {
    const session = await startSession(page);
    const { alerts, operator } = session;
    const alertId = await startAndGetAlertId(session, CRITICAL.id, CRITICAL.sensorId);

    const detail = await alerts.openDetail(alertId);
    await expect(detail.part('alert-title')).toBeVisible();
    await expect(detail.part('alert-severity')).toBeVisible();
    await expect(detail.part('alert-summary')).toBeVisible();

    await detail.setActor(operator);
    await expect(detail.part('alert-ack-button')).toBeVisible();
    await detail.acknowledge();
    await expect(detail.timelineEntries.filter({ hasText: operator })).toHaveCount(1);

    // The list reflects the acknowledgement (fresh load: list and detail may be separate views on a phone).
    const fresh = new AlertsPage(page);
    await fresh.goto();
    await fresh.filter('open');
    await expect(fresh.rowById(alertId)).toHaveAttribute('data-workflow', 'acknowledged');
  });
});
