/**
 * "What if" (README "What if"): an operator picks a case, the model runs
 * against its baseline and the consequences are listed in plain words — as a
 * simulation that touches neither the building nor the alerts.
 *
 * Driven only through `data-testid`s: `whatif-page` (`data-loading`),
 * `whatif-preset-<id>`, `whatif-run`, `whatif-findings`, `whatif-finding`
 * (`data-severity`), `whatif-dependents`, `whatif-chip`.
 */
import { expect, test, type Page } from '@playwright/test';
import { WESTLAKE, selectBuilding } from './helpers';

const RUN = { timeout: 30_000 };

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="whatif-page"][data-loading="false"]')).toBeVisible(RUN);
  await expect(page.getByTestId('whatif-findings')).toBeVisible(RUN);
}

test('a preset runs against the baseline, findings appear, and nothing but the calculation is requested', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET') writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });

  await selectBuilding(page, WESTLAKE);
  await page.goto('/whatif');
  await settled(page);

  // No changes: the baseline alone, said in so many words, and marked as a simulation.
  const findings = page.getByTestId('whatif-findings');
  await expect(findings.getByTestId('whatif-finding')).toHaveCount(1);
  await expect(findings.getByTestId('whatif-finding').first()).toContainText('No difference');
  await expect(page.getByTestId('whatif-banner')).toContainText('simulation of a hypothetical');
  await expect(page.getByTestId('whatif-chip')).toHaveCount(0);
  await expect(page.getByTestId('origin-legend')).toBeVisible();
  await expect(page.getByTestId('whatif-summary').locator('[data-testid="data-origin"][data-origin="test"]').first()).toBeVisible();

  // A hard case: a cold snap with half the boilers.
  await page.getByTestId('whatif-preset-cold-snap-4-boilers').click();
  await expect(page).toHaveURL(/wx=cold-snap/);
  await expect(page).toHaveURL(/[?&]b=4/);
  await settled(page);
  const problem = findings.locator('[data-testid="whatif-finding"][data-severity="problem"]').first();
  await expect(problem).toBeVisible(RUN);
  await expect(problem).toContainText('Problem'); // the level in words, not colour alone
  await expect(problem).toContainText(/Heating falls short by up to [\d,]+ kBtu\/h/);
  await expect(problem).toContainText('Aria Tower');
  // Worst first.
  await expect(findings.getByTestId('whatif-finding').first()).toHaveAttribute('data-severity', 'problem');
  await expect(page.getByTestId('whatif-chip')).toHaveCount(2);
  await expect(page.getByTestId('whatif-chart-unmet')).toBeVisible();
  await expect(page.getByTestId('whatif-chart-loop')).toBeVisible();

  // Removing a change re-runs with what is left.
  await page.locator('[data-testid="whatif-chip"][data-change="weather"]').getByRole('button').click();
  await expect(page).not.toHaveURL(/wx=/);
  await expect(page).toHaveURL(/[?&]b=4/);
  await settled(page);
  await expect(page.getByTestId('whatif-chip')).toHaveCount(1);
  await expect(page.getByTestId('whatif-chip')).toContainText('4 boilers out');

  // The Run button applies the single controls (here: unchanged, so it simply runs again).
  await page.getByTestId('whatif-run').click();
  await settled(page);
  await expect(findings.getByTestId('whatif-finding').first()).toBeVisible();

  // The only thing the page ever sends is the calculation itself.
  expect(writes.length).toBeGreaterThan(0);
  expect(new Set(writes)).toEqual(new Set(['POST /api/whatif']));
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a linked run opens as it was shared, and equipment mode lists what depends on the equipment', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  await selectBuilding(page, WESTLAKE);
  // The link the 3D view's equipment panel gives for the Arte roof boilers.
  await page.goto('/whatif?node=w22-hvac-arte-blr');
  await settled(page);

  const dependents = page.getByTestId('whatif-dependents');
  await expect(dependents).toBeVisible(RUN);
  await expect(dependents).toHaveAttribute('data-node-id', 'w22-hvac-arte-blr');
  await expect(dependents).toHaveAttribute('data-redundancy', 'shared');
  await expect(dependents).toContainText('Arte Roof Boilers B-3/4');
  await expect(dependents).toContainText('per the twin’s drawing');
  await expect(dependents).toContainText('Arte Corridor Riser');
  await expect(page.getByTestId('whatif-redundancy')).toContainText('the other 6 carry the load');
  await expect(page.getByTestId('whatif-chip')).toContainText('Out of service: Arte Roof Boilers B-3/4');
  await expect(page.getByTestId('whatif-equipment')).toHaveValue('w22-hvac-arte-blr');

  // The nav has the page between Dashboard and Buildings.
  const nav = page.getByRole('navigation').getByRole('link').filter({ visible: true });
  const labels = (await nav.allTextContents()).map((t) => t.trim());
  expect(labels.indexOf('Simulation')).toBe(labels.indexOf('Dashboard') + 1);
  expect(labels.indexOf('Buildings')).toBe(labels.indexOf('Simulation') + 1);

  expect(errors, errors.join('\n')).toEqual([]);
});
