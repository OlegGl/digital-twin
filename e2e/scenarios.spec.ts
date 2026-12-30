/**
 * docs/MONITORING_SCENARIOS.md §7 — end-to-end acceptance, one test per
 * scenario, walking steps 1–8 in order. Expectations come from the scenario
 * definitions (§4) and the UI contract (§6); nothing is read from the
 * implementation.
 */
import { expect, test } from '@playwright/test';
import { SCENARIOS } from '../src/lib/monitoring/scenarios';
import {
  LIVE,
  WESTLAKE,
  AlertDetail,
  escapeRegExp,
  expectNavCount,
  locateSensor,
  sensorTotal,
  startSession,
  uniqueText,
} from './helpers';

/** §6: `alert-prediction` when the alert has a prediction, `alert-threshold` when it has a threshold. */
const REQUIRES_PREDICTION = new Set(['chiller-degradation']);
/** An offline sensor has no value to hold against a limit — neither element is required. */
const NO_LIMIT_REQUIREMENT = new Set(['sensor-offline']);

test.describe('§7 scenario acceptance', () => {
  for (const scenario of SCENARIOS) {
    test(`${scenario.id} → ${scenario.faultType} (${scenario.expectedSeverity}) on ${scenario.sensorId}`, async ({ page }) => {
      expect(scenario.buildingId).toBe(WESTLAKE);
      const place = locateSensor(WESTLAKE, scenario.sensorId);
      expect(place.structureId, 'scenario sensor must belong to a structure').toBeTruthy();
      const total = sensorTotal(WESTLAKE);

      // Reset simulation, zero open alerts.
      const { alerts, sim, operator } = await startSession(page);
      let alertId = '';

      await test.step('1. start → the one expected alert appears in Open without reload; nav count 1', async () => {
        await sim.start(scenario.id);

        const row = alerts.rowBySensor(scenario.sensorId);
        await expect(row).toBeVisible(LIVE);
        await expect(row).toHaveAttribute('data-fault-type', scenario.faultType);
        await expect(row).toHaveAttribute('data-severity', scenario.expectedSeverity);
        await expect(row).toHaveAttribute('data-sensor-id', scenario.sensorId);
        await expect(row).toHaveAttribute('data-workflow', 'new');
        await expect(row).toHaveAttribute('data-condition', 'active');

        // §2: id = faultType:sensorId:startedAt
        alertId = (await row.getAttribute('data-alert-id')) ?? '';
        expect(alertId).toMatch(new RegExp(`^${escapeRegExp(`${scenario.faultType}:${scenario.sensorId}:`)}.+`));

        // §6: the row shows title, location and how long ago it started.
        await expect(row).toContainText(place.sensorName);

        // It is the only open alert.
        await expect(alerts.rows).toHaveCount(1);
        await expect(alerts.empty).toHaveCount(0);
        await expectNavCount(page, 1);
      });

      await test.step('2. dashboard: active alerts, health counts, affected structure not ok', async () => {
        await page.goto('/dashboard');

        const active = page.getByTestId('dashboard-active-alerts');
        const dashRow = active.locator(`[data-testid="alert-row"][data-alert-id="${alertId}"]`);
        await expect(dashRow).toBeVisible();
        await expect(dashRow).toHaveAttribute('data-fault-type', scenario.faultType);
        await expect(dashRow).toHaveAttribute('data-severity', scenario.expectedSeverity);
        await expect(dashRow).toHaveAttribute('data-sensor-id', scenario.sensorId);
        await expect(dashRow).toHaveAttribute('data-workflow', 'new');
        await expect(dashRow).toHaveAttribute('data-condition', 'active');
        await expect(active.getByTestId('alert-row')).toHaveCount(1);

        const health = page.getByTestId('dashboard-health');
        await expect(health.getByTestId('health-critical-count')).toHaveText(
          scenario.expectedSeverity === 'critical' ? '1' : '0',
        );
        await expect(health.getByTestId('health-warning-count')).toHaveText(
          scenario.expectedSeverity === 'warning' ? '1' : '0',
        );
        // Only the offline scenario takes a sensor off line (§6 e.g. `509 / 510`).
        const online = scenario.faultType === 'sensor-offline' ? total - 1 : total;
        await expect(health.getByTestId('health-sensors-online')).toHaveText(
          new RegExp(`(^|\\D)${online}\\s*/\\s*${total}(\\D|$)`),
        );

        const chip = page.getByTestId(`structure-health-${place.structureId}`);
        await expect(chip).toBeVisible();
        await expect(chip).toHaveAttribute('data-status', /^(warning|critical)$/);
        await expect(chip).not.toHaveAttribute('data-status', 'ok');

        await expectNavCount(page, 1);

        // §6: clicking a dashboard alert goes to its detail.
        await dashRow.click();
        await expect(alerts.detail(alertId)).toBeVisible();
      });

      let detail!: AlertDetail;

      await test.step('3. detail: every element present, threshold / prediction, runbook ≥ 3 tickable steps', async () => {
        await alerts.goto(alertId);
        await alerts.filter('open');
        detail = await alerts.openDetail(alertId);

        await expect(detail.part('alert-severity')).toBeVisible();
        await expect(detail.part('alert-severity')).toContainText(new RegExp(scenario.expectedSeverity, 'i'));
        await expect(detail.part('alert-title')).toBeVisible();
        await expect(detail.part('alert-title')).not.toBeEmpty();
        await expect(detail.part('alert-summary')).toBeVisible();
        await expect(detail.part('alert-summary')).not.toBeEmpty();

        // structure · floor · sensor
        const location = detail.part('alert-location');
        await expect(location).toBeVisible();
        await expect(location).toContainText(place.structureName as string);
        await expect(location).toContainText(place.floorName);
        await expect(location).toContainText(place.sensorName);

        await expect(detail.part('alert-condition')).toBeVisible();
        await expect(detail.part('alert-condition')).toContainText('Active');

        await expect(detail.part('alert-current-value')).toBeVisible();
        if (REQUIRES_PREDICTION.has(scenario.id)) {
          await expect(detail.part('alert-prediction')).toBeVisible();
          await expect(detail.part('alert-prediction')).not.toBeEmpty();
        } else if (!NO_LIMIT_REQUIREMENT.has(scenario.id)) {
          await expect(detail.part('alert-threshold')).toBeVisible();
          await expect(detail.part('alert-threshold')).not.toBeEmpty();
        }

        // Chart of the point's telemetry — it has to actually draw something.
        const chart = detail.part('alert-chart');
        await expect(chart).toBeVisible();
        await expect(chart.locator('svg, canvas').first()).toBeVisible();

        await expect(detail.part('alert-evidence')).toBeVisible();
        await expect(detail.part('alert-evidence')).not.toBeEmpty();
        await expect(detail.part('alert-impact')).toBeVisible();
        await expect(detail.part('alert-impact')).not.toBeEmpty();
        await expect(detail.part('alert-related')).toBeVisible();

        await expect(detail.part('alert-runbook')).toBeVisible();
        await expect.poll(() => detail.runbookSteps.count()).toBeGreaterThanOrEqual(3);
        const stepCount = await detail.runbookSteps.count();
        for (let i = 0; i < stepCount; i++) {
          const step = detail.runbookSteps.nth(i);
          await expect(step).toBeVisible();
          const box = detail.stepCheckbox(step);
          await box.check();
          await expect(box).toBeChecked();
        }

        // Timeline starts with the detection.
        await expect(detail.part('alert-timeline')).toBeVisible();
        await expect.poll(() => detail.timelineEntries.count()).toBeGreaterThanOrEqual(1);

        await expect(detail.part('alert-actor-input')).toBeVisible();
        await expect(detail.part('alert-ack-button')).toBeVisible();
        await expect(detail.part('alert-ack-button')).toBeEnabled();
        await expect(detail.part('alert-note-input')).toBeVisible();
        await expect(detail.part('alert-note-submit')).toBeVisible();
        await expect(detail.part('alert-resolve-note')).toBeVisible();
        await expect(detail.part('alert-resolve-confirm')).toBeVisible();
        // Reopen is for resolved alerts only.
        await expect(detail.part('alert-reopen-button')).toHaveCount(0);

        const view3d = detail.part('alert-view-3d');
        await expect(view3d).toBeVisible();
        const href = (await view3d.getAttribute('href')) ?? '';
        expect(new URL(href, 'http://app.local').pathname).toBe('/');
        expect(new URL(href, 'http://app.local').searchParams.get('sensor')).toBe(scenario.sensorId);
      });

      await test.step('4. acknowledge → workflow, actor in timeline, listed under Acknowledged', async () => {
        const before = await detail.timelineEntries.count();
        await detail.setActor(operator);
        await detail.acknowledge();

        await expect(alerts.rowById(alertId)).toHaveAttribute('data-workflow', 'acknowledged');
        await expect(detail.timelineEntries.filter({ hasText: operator })).toHaveCount(1);
        await expect(detail.timelineEntries).toHaveCount(before + 1);

        await alerts.filter('acknowledged');
        await expect(alerts.rowById(alertId)).toBeVisible();
        await expect(alerts.rowById(alertId)).toHaveAttribute('data-workflow', 'acknowledged');

        // Acknowledged is still open: *Open* lists every alert that is not resolved.
        await alerts.filter('open');
        await expect(alerts.rowById(alertId)).toBeVisible();
        await expect(alerts.rows).toHaveCount(1);
        await expectNavCount(page, 1);
      });

      const noteText = uniqueText(`Dispatched engineering for ${scenario.id}`);

      await test.step('5. note → appears in the timeline', async () => {
        detail = await alerts.openDetail(alertId);
        await detail.addNote(noteText);
        await expect(detail.timelineEntries.filter({ hasText: noteText })).toHaveCount(1);
        await expect(detail.timelineEntries.filter({ hasText: noteText })).toContainText(operator);
      });

      await test.step('6. view in 3D → sensor selected, sensor-panel-alert, one sensor in alarm', async () => {
        await detail.part('alert-view-3d').click();
        await page.waitForURL((url) => url.pathname === '/' && url.searchParams.get('sensor') === scenario.sensorId);

        const scene = page.getByTestId('scene-root');
        await expect(scene).toBeVisible();
        await expect(scene).toHaveAttribute('data-selected-sensor', scenario.sensorId);

        const panel = page.getByTestId('sensor-panel');
        await expect(panel).toBeVisible();
        await expect(panel).toHaveAttribute('data-sensor-id', scenario.sensorId);

        const panelAlert = panel.getByTestId('sensor-panel-alert');
        await expect(panelAlert).toBeVisible();
        await expect(scene).toHaveAttribute('data-alert-sensor-count', '1');
        await expectNavCount(page, 1);

        // …and the panel links back to the alert.
        await panelAlert.click();
        await expect(alerts.detail(alertId)).toBeVisible();
      });

      await test.step('7. stop → condition cleared, detail says "Returned to normal"', async () => {
        await alerts.goto(alertId);
        await alerts.filter('open');
        detail = await alerts.openDetail(alertId);
        await expect(alerts.rowById(alertId)).toHaveAttribute('data-condition', 'active');
        await expect(detail.part('alert-condition')).toContainText('Active');

        await sim.stop(scenario.id);

        await expect(alerts.rowById(alertId)).toHaveAttribute('data-condition', 'cleared', LIVE);
        detail = await alerts.openDetail(alertId);
        await expect(detail.part('alert-condition')).toContainText('Returned to normal', LIVE);

        // ISA-18.2: a returned-to-normal alert stays open until an operator resolves it.
        await expect(alerts.rowById(alertId)).toHaveAttribute('data-workflow', 'acknowledged');
        await expect(alerts.rows).toHaveCount(1);
        await expectNavCount(page, 1);
      });

      const resolution = uniqueText(`Repaired and verified ${scenario.id}`);

      await test.step('8. resolve with a note → leaves Open, listed under Resolved with the resolution, nav count gone', async () => {
        const confirm = detail.part('alert-resolve-confirm');
        await expect(detail.part('alert-resolve-note')).toHaveValue('');
        await expect(confirm).toBeDisabled();
        await detail.part('alert-resolve-note').fill(resolution);
        await expect(confirm).toBeEnabled();
        await confirm.click();

        await alerts.filter('open');
        await expect(alerts.rowById(alertId)).toHaveCount(0);
        await expect(alerts.rows).toHaveCount(0);
        await expect(alerts.empty).toBeVisible();

        await alerts.filter('resolved');
        const resolvedRow = alerts.rowById(alertId);
        await expect(resolvedRow).toBeVisible();
        await expect(resolvedRow).toHaveAttribute('data-workflow', 'resolved');
        await expect(resolvedRow).toHaveAttribute('data-condition', 'cleared');

        detail = await alerts.openDetail(alertId);
        const resolutionEntry = detail.timelineEntries.filter({ hasText: resolution });
        await expect(resolutionEntry).toHaveCount(1);
        await expect(resolutionEntry).toContainText(operator);
        // Full history: detected, acknowledged, note, cleared, resolved.
        await expect(detail.timelineEntries.filter({ hasText: noteText })).toHaveCount(1);
        await expect.poll(() => detail.timelineEntries.count()).toBeGreaterThanOrEqual(5);
        await expect(detail.part('alert-reopen-button')).toBeVisible();

        await expectNavCount(page, 0);
      });
    });
  }
});
