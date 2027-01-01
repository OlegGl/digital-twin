/**
 * Admin → Integrations, end to end: the six public feeds with their ages, a
 * new LoRaWAN integration, generated device traffic, point mapping, and the
 * mapped sensor's value with a freshness label on the dashboard — labelled as
 * test data. The test removes what it created (a fed sensor that stops
 * reporting would otherwise raise a "sensor offline" alert for later runs).
 */
import { expect, test, type Page } from '@playwright/test';
import { WESTLAKE, selectBuilding } from './helpers';

const SENSOR_ID = 'w22-res-f116-hvac-2'; // Aria L16 Corridor South — not used by any scenario
const POINT = 'A84041FFFF000002:temperature_c';
const FEEDS = ['weather', 'incidents', 'outages', 'earthquakes', 'energy', 'permits'];
const FEED_SITES: Array<[buildingId: string, name: string]> = [[WESTLAKE, '2200 Westlake'], ['newmark-tower', 'Newmark Tower']];
const SLOW = { timeout: 45_000 };

let createdId: string | null = null;

async function alerts(page: Page) {
  const res = await page.request.get(`/api/alerts?buildingId=${WESTLAKE}`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as { realSensorIds?: string[]; testSensorIds?: string[]; sensorFreshness?: Record<string, unknown>; latestValues?: Record<string, number | null> };
}

test.afterEach(async ({ page }) => {
  if (!createdId) return;
  // Deleting the integration removes its generated points and their test readings, and releases the sensor.
  await page.request.delete(`/api/integrations/${createdId}`);
  createdId = null;
  await expect
    .poll(async () => {
      const a = await alerts(page);
      return [...(a.realSensorIds ?? []), ...(a.testSensorIds ?? [])].includes(SENSOR_ID);
    }, SLOW)
    .toBe(false);
});

test('feeds with ages → add LoRaWAN → simulate traffic → map a point → value with freshness on the dashboard', async ({ page }) => {
  test.setTimeout(240_000);
  await selectBuilding(page, WESTLAKE);
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });

  // ── the six public feeds of each site, each with when it was last received ─
  await page.goto('/admin/integrations');
  const admin = page.getByTestId('integrations-admin');
  await expect(admin).toBeVisible();
  const feeds = admin.locator('[data-testid="integration-card"][data-kind="public-feed"]');
  await expect(feeds).toHaveCount(6 * FEED_SITES.length, SLOW);
  // Two sites have the same six feeds: each card says which building it is for.
  for (const [buildingId, name] of FEED_SITES) {
    for (const source of FEEDS) {
      await expect(admin.locator(`[data-testid="integration-card"][data-integration-id="feed-${buildingId}-${source}"]`)).toContainText(name);
    }
  }
  for (const source of FEEDS) {
    const card = admin.locator(`[data-testid="integration-card"][data-integration-id="feed-${WESTLAKE}-${source}"]`);
    await expect(card).toBeVisible();
    await expect(card.getByTestId('integration-status')).toBeVisible();
    await expect(card.getByTestId('integration-cadence')).toHaveText(/^every \d/);
    // An age when the source has answered; "Nothing yet" only when it never has (no network).
    await expect(card.getByTestId('integration-last-received')).toHaveText(/received (just now|\d+ (min|h|days) ago)|Nothing yet/);
    // A built-in feed has no token to rotate and cannot be disabled or deleted.
    await expect(card.getByTestId('integration-rotate')).toHaveCount(0);
    await expect(card.getByTestId('integration-delete')).toHaveCount(0);
  }
  const delivering = admin.locator('[data-testid="integration-card"][data-kind="public-feed"][data-status="ok"]');
  if ((await delivering.count()) > 0) {
    await expect(delivering.first().getByTestId('integration-last-received').getByTestId('freshness')).toHaveAttribute('data-freshness', /fresh|late|stale/);
  }

  // ── add a LoRaWAN integration; its token is shown once ─────────────────────
  const name = `E2E LoRaWAN ${Date.now().toString(36)}`;
  await page.getByTestId('integration-add').click();
  const form = page.getByTestId('integration-form');
  await form.getByTestId('integration-form-kind').selectOption('lorawan-webhook');
  await form.getByTestId('integration-form-name').fill(name);
  await form.getByTestId('integration-form-building').selectOption(WESTLAKE);
  await form.getByTestId('integration-form-cadence').fill('5');
  await form.getByTestId('integration-form-submit').click();

  const tokenPanel = page.getByTestId('integration-token');
  await expect(tokenPanel).toBeVisible();
  const token = (await tokenPanel.getByTestId('integration-token-value').innerText()).trim();
  expect(token).toMatch(/^dti_[A-Za-z0-9_-]{20,}$/);

  const card = admin.locator('[data-testid="integration-card"]').filter({ hasText: name });
  await expect(card).toBeVisible();
  createdId = await card.getAttribute('data-integration-id');
  expect(createdId).toBeTruthy();
  await expect(card).toHaveAttribute('data-kind', 'lorawan-webhook');
  await expect(card).toHaveAttribute('data-status', 'pending');
  await expect(card.getByTestId('integration-cadence')).toHaveText('every 5 min');
  await expect(card.getByTestId('integration-endpoint')).toContainText(`/api/ingest/lorawan/${createdId}`);

  await tokenPanel.getByTestId('integration-token-dismiss').click();
  await expect(tokenPanel).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(token);
  // The API never gives the token (or anything derived from it) back.
  const listed = await (await page.request.get('/api/integrations')).text();
  expect(listed).not.toContain(token);
  expect(listed).not.toContain('secretRef');
  // The real endpoint refuses a wrong token.
  const refused = await page.request.post(`/api/ingest/lorawan/${createdId}`, { headers: { authorization: 'Bearer dti_wrong' }, data: {} });
  expect(refused.status()).toBe(401);

  // ── simulate device traffic: points appear, marked as test traffic, none mapped ──
  await card.getByTestId('integration-simulate').click();
  await expect(page.getByTestId('integration-result')).toHaveAttribute('data-tone', 'test');
  await expect(page.getByTestId('integration-result')).toContainText('test data, not real readings');
  await expect(card.getByTestId('integration-points')).toContainText('6 not mapped');
  await expect(card.getByTestId('integration-test-traffic')).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'ok');
  await expect(card.getByTestId('integration-last-received').getByTestId('freshness')).toHaveAttribute('data-freshness', 'fresh');
  await expect(card.getByTestId('integration-messages')).toContainText(/^(9|12) last hour/);

  // ── map one point to a twin sensor, with a unit conversion ─────────────────
  await card.getByTestId('integration-points-link').click();
  const points = page.getByTestId('integration-points');
  await expect(points).toBeVisible();
  await expect(points.getByTestId('integration-point')).toHaveCount(6);
  await expect(points.getByTestId('points-summary')).toContainText('6 total · 0 mapped · 6 not mapped');
  const row = points.locator(`[data-testid="integration-point"][data-point-key="${POINT}"]`);
  await expect(row).toHaveAttribute('data-mapped', 'false');
  await expect(row).toHaveAttribute('data-generated', 'true');
  await expect(row.getByTestId('point-last-value')).toHaveText(/^2\d(\.\d)?$/); // about 21.5 °C
  await expect(row.getByTestId('freshness')).toHaveAttribute('data-freshness', 'fresh');

  await row.getByTestId('point-map-button').click();
  await row.getByTestId('point-sensor-search').fill('aria l16 corridor south');
  await row.locator(`[data-testid="point-sensor-option"][data-sensor-id="${SENSOR_ID}"]`).click();
  await row.getByTestId('point-conversion').selectOption('c-to-f');
  await expect(row.getByTestId('point-conversion-preview')).toContainText(/→ (6\d|7\d)(\.\d+)? °F/);
  await row.getByTestId('point-map-save').click();
  await expect(row).toHaveAttribute('data-mapped', 'true');
  await expect(row.getByTestId('point-mapping')).toContainText('Aria L16 Corridor South');
  await expect(points.getByTestId('points-summary')).toContainText('6 total · 1 mapped · 5 not mapped');

  // More traffic now lands on the sensor.
  await points.getByTestId('integration-simulate').click();
  await expect(page.getByTestId('integration-result')).toContainText(/[1-9]\d* readings? written/);

  // ── the twin reads the sensor from stored readings, labelled TEST data ─────
  await expect
    .poll(async () => {
      const a = await alerts(page);
      return { test: a.testSensorIds?.includes(SENSOR_ID) ?? false, real: a.realSensorIds?.includes(SENSOR_ID) ?? false, fresh: !!a.sensorFreshness?.[SENSOR_ID] };
    }, SLOW)
    .toEqual({ test: true, real: false, fresh: true });
  const value = (await alerts(page)).latestValues?.[SENSOR_ID];
  expect(value).toBeGreaterThan(68);
  expect(value).toBeLessThan(74);

  // ── dashboard: the value with its freshness label and the test-data mark ───
  await page.goto('/dashboard');
  await page.getByTestId('system-card-HVAC').click();
  const sensorRow = page.locator(`[data-testid="drilldown-sensor"][data-sensor-id="${SENSOR_ID}"]`);
  await expect(sensorRow).toBeVisible();
  await expect(sensorRow).toContainText(/7\d(\.\d)? ?°F|6[89](\.\d)? ?°F/);
  await expect(sensorRow.getByTestId('freshness')).toHaveAttribute('data-freshness', 'fresh');
  await expect(sensorRow.getByTestId('freshness')).toHaveText(/^updated (just now|\d+ min ago)$/);
  // Every other row has one too (generated sensors: age of the 5-minute grid sample).
  await expect(page.getByTestId('sensor-drilldown').getByTestId('freshness').nth(3)).toBeVisible();

  await sensorRow.click();
  const detail = page.getByTestId('sensor-drilldown');
  await expect(detail.getByRole('heading', { name: /Aria L16 Corridor South/ }).getByTestId('data-origin')).toHaveAttribute('data-origin', 'test');
  await expect(detail.getByTestId('freshness').first()).toBeVisible();

  expect(consoleErrors, 'console errors').toEqual([]);
});
