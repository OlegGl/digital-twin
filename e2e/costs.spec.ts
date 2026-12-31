/**
 * Dollars: Admin → Costs & tariffs lists the rates behind every estimate; an
 * alert shows what the fault costs as a range with its breakdown; changing a
 * rate changes the estimate.
 *
 * Driven through `data-testid`s: `admin-costs`, `rate-row` (`data-key`,
 * `data-origin`), `rate-edit` / `rate-low` / `rate-value` / `rate-high` /
 * `rate-save` / `rate-reset`, and on an alert `alert-cost`, `cost-range`,
 * `cost-breakdown-toggle`, `cost-breakdown`, `cost-line` (`data-line-id`).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { LIVE, startAndGetAlertId, startSession } from './helpers';

const LABOUR = 'labour.technician.hourly';
const POWER_PANEL = 'w22-rtl-f301-elec-2';
const RANGE = /\$[\d.,]+[kM]? – \$[\d.,]+[kM]?/;

const row = (page: Page, key: string): Locator => page.locator(`[data-testid="rate-row"][data-key="${key}"]`);

async function resetLabour(page: Page): Promise<void> {
  const res = await page.request.post('/api/costs/assumptions', { data: { action: 'reset', key: LABOUR } });
  expect(res.ok(), 'reset the labour rate to its demo default').toBe(true);
}

async function openCosts(page: Page): Promise<void> {
  await page.goto('/admin/costs');
  await expect(page.getByTestId('admin-costs')).toBeVisible();
}

test('admin edits a rate and the cost of a fault follows', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto('/admin');
  await resetLabour(page);
  try {
    // ── Admin → Costs & tariffs: tariffs and assumptions, each with range, unit and origin ──
    await openCosts(page);
    const energy = row(page, 'tariff.electricity.energy');
    await expect(energy).toBeVisible();
    await expect(energy).toHaveAttribute('data-origin', 'generated'); // a demo estimate, and marked as one
    await expect(energy.locator('[data-testid="data-origin"][data-origin="test"]')).toBeVisible();
    await expect(energy.getByTestId('rate-value-text')).toContainText('/kWh');
    await expect(energy).toContainText('Demo estimate');
    await expect(energy).toContainText('Feeds:');
    for (const key of ['tariff.electricity.demand', 'tariff.gas', 'tariff.water', 'tariff.sewer', 'labour.callout.hours', 'equipment.boiler', 'downtime.hotel', 'prob.gas-leak']) {
      await expect(row(page, key)).toBeVisible();
    }
    const labour = row(page, LABOUR);
    await expect(labour.getByTestId('rate-value-text')).toHaveText('$135/h ($95–$185)');

    // ── A fault: the alert shows a cost range with its breakdown ──
    const s = await startSession(page);
    const alertId = await startAndGetAlertId(s, 'power-loss', POWER_PANEL);
    const detail = await s.alerts.openDetail(alertId);
    const cost = detail.part('alert-cost');
    await expect(cost).toBeVisible(LIVE);
    const figure = cost.getByTestId('cost-range');
    await expect(figure).toHaveText(RANGE); // a range, never a bare number
    await expect(figure).toContainText('expected $');
    await expect(cost.getByTestId('alert-cost-rate')).toContainText('more in the next hour');
    await expect(cost.locator('[data-testid="cost-marks"][data-includes-demo="true"]').first()).toBeVisible();

    await cost.getByTestId('cost-breakdown-toggle').click();
    const breakdown = cost.getByTestId('cost-breakdown');
    await expect(breakdown).toBeVisible();
    await expect(breakdown.getByTestId('cost-mark-label')).toHaveText('Includes demo estimates.');
    const labourLine = breakdown.locator('[data-testid="cost-line"][data-line-id="labour"]');
    await expect(labourLine).toContainText('$135/h ($95–$185)');
    await expect(labourLine.getByTestId('cost-line-amount')).toHaveText(RANGE);
    await expect(breakdown.locator('[data-testid="cost-line"][data-line-id="downtime"]')).toContainText('1,000 sq ft·h');
    await expect(breakdown.getByTestId('cost-assumptions')).toContainText('Technician labour');
    await expect(breakdown.getByTestId('cost-assumptions-link')).toHaveAttribute('href', '/admin/costs');
    const before = Number(await cost.getByTestId('cost-estimate').getAttribute('data-expected'));
    expect(before).toBeGreaterThan(0);

    // ── Change the labour rate ──
    await openCosts(page);
    await labour.getByTestId('rate-edit').click();
    await labour.getByTestId('rate-low').fill('300');
    await labour.getByTestId('rate-value').fill('400');
    await labour.getByTestId('rate-high').fill('500');
    await labour.getByTestId('rate-save').click();
    await expect(labour.getByTestId('rate-value-text')).toHaveText('$400/h ($300–$500)');
    await expect(labour).toHaveAttribute('data-origin', 'configured');
    await expect(labour.getByTestId('rate-origin')).toContainText('Configured');

    // An impossible range is refused in place.
    await labour.getByTestId('rate-edit').click();
    await labour.getByTestId('rate-low').fill('900');
    await labour.getByTestId('rate-save').click();
    await expect(labour.getByTestId('rate-error')).toContainText('low ≤ expected ≤ high');
    await labour.getByTestId('rate-cancel').click();

    // ── The estimate changes ──
    await s.alerts.goto(alertId);
    const again = (await s.alerts.openDetail(alertId)).part('alert-cost');
    await expect(again).toBeVisible(LIVE);
    await again.getByTestId('cost-breakdown-toggle').click();
    await expect(again.locator('[data-testid="cost-line"][data-line-id="labour"]')).toContainText('$400/h ($300–$500)');
    await expect.poll(async () => Number(await again.getByTestId('cost-estimate').getAttribute('data-expected'))).toBeGreaterThan(before + 500);

    // ── Reset to the demo default from the page ──
    await openCosts(page);
    await labour.getByTestId('rate-edit').click();
    await labour.getByTestId('rate-reset').click();
    await expect(labour.getByTestId('rate-value-text')).toHaveText('$135/h ($95–$185)');
    await expect(labour).toHaveAttribute('data-origin', 'generated');

    await s.alerts.goto();
    await s.sim.reset();
  } finally {
    await resetLabour(page);
  }
  expect(errors, 'no console errors').toEqual([]);
});
