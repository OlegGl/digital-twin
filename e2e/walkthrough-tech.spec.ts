/**
 * Walk-through fixes on the technician's screens (phone size, 390 × 844):
 *
 *  - Accept → fix time → start → hold → note → RESUME must leave the job In
 *    progress. "Complete" used to take the place of "Resume" the instant the
 *    answer arrived, so a second tap at the same spot completed the job; now
 *    Complete has a place of its own and the buttons pause briefly after every
 *    change. The test taps the same spot again, as a hurried thumb would.
 *  - "Hours worked": the label on one line, a usable number field, a button as
 *    wide as its word.
 *  - The page fits the visible viewport and scrolls inside itself.
 *  - The simulator's "Reset all" removes the simulated incident and the test
 *    work order raised for it; "Clear completed test jobs" is offered to
 *    administrators only.
 */
import { expect, test } from '@playwright/test';
import { LIVE, startSession, uniqueText } from './helpers';

const TECHNICIAN = 'user-demo-technician';
const PHONE = { width: 390, height: 844 };

test('resume leaves the job in progress even when the same spot is tapped again; the phone layout holds', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  // The office (desktop): a fault → an incident → a work order for the demo technician.
  const s = await startSession(page);
  await s.sim.start('power-loss');
  const card = page.getByTestId('incidents').getByTestId('incident');
  await expect(card).toHaveCount(1, LIVE);
  await card.click();
  const detail = page.getByTestId('incident-detail');
  const form = detail.getByTestId('incident-dispatch');
  await expect(form.getByRole('heading', { name: 'Send work order' })).toBeVisible();
  const title = uniqueText('Restore power');
  await form.getByTestId('dispatch-title').fill(title);
  await form.getByTestId('dispatch-assignee').selectOption(TECHNICIAN);
  await form.getByTestId('dispatch-submit').click();
  const order = detail.getByTestId('incident-workorder');
  await expect(order.getByTestId('workorder-status')).toHaveAttribute('data-status', 'requested');
  const workOrderId = (await order.getAttribute('data-workorder-id'))!;

  // The technician's phone.
  await page.setViewportSize(PHONE);
  await page.goto(`/tech/${workOrderId}?as=${TECHNICIAN}`);
  const job = page.locator(`[data-testid="tech-workorder"][data-workorder-id="${workOrderId}"]`);
  await expect(job).toBeVisible();

  await job.getByTestId('tech-accept').click();
  await expect(job).toHaveAttribute('data-status', 'assigned');
  await job.getByTestId('tech-eta-open').click();
  await job.getByTestId('tech-eta-60').click();
  await expect(job.getByTestId('tech-eta')).toContainText('Fix expected');
  await job.getByTestId('tech-start').click();
  await expect(job).toHaveAttribute('data-status', 'in_progress');
  await job.getByTestId('tech-hold').click();
  await expect(job).toHaveAttribute('data-status', 'on_hold');
  await job.getByTestId('tech-note-input').fill(uniqueText('Waiting for the utility'));
  await job.getByTestId('tech-note-submit').click();
  await expect(job.getByTestId('tech-note')).toHaveCount(1);

  // Resume — and tap the very same spot again the moment the job is in progress.
  const resume = job.getByTestId('tech-start');
  await expect(resume).toHaveText('Resume work');
  await expect(resume).toBeEnabled(); // the buttons pause briefly after every change
  await resume.scrollIntoViewIfNeeded();
  const spot = (await resume.boundingBox())!;
  const x = spot.x + spot.width / 2;
  const y = spot.y + spot.height / 2;
  await page.mouse.click(x, y);
  await expect(job).toHaveAttribute('data-status', 'in_progress');
  await page.mouse.click(x, y);
  await page.mouse.click(x, y);
  await page.waitForTimeout(2_500);
  await expect(job).toHaveAttribute('data-status', 'in_progress');
  await expect(job.getByTestId('tech-finished')).toHaveCount(0);
  // Whatever is under that spot now, it is not Complete: Complete has a row of its own, further down.
  const complete = job.getByTestId('tech-complete');
  await expect(complete).toBeEnabled();
  const completeBox = (await complete.boundingBox())!;
  expect(y < completeBox.y || y > completeBox.y + completeBox.height, 'Complete is not where Resume was').toBe(true);
  // The server agrees, and so does the mock maintenance system.
  const stored = await (await page.request.get(`/api/workorders/${workOrderId}`)).json();
  expect(stored.job.workOrder).toMatchObject({ status: 'in_progress', completedAt: null });

  // "Hours worked": label on one line, a usable field, a normal-width button.
  const hoursForm = job.getByTestId('tech-hours-form');
  await hoursForm.scrollIntoViewIfNeeded();
  const label = (await hoursForm.locator('label').boundingBox())!;
  const input = (await job.getByTestId('tech-hours-input').boundingBox())!;
  const log = (await job.getByTestId('tech-hours-submit').boundingBox())!;
  expect(label.height, 'the label does not wrap').toBeLessThan(32);
  expect(input.width, 'a usable number field').toBeGreaterThan(160);
  expect(log.width, 'a button as wide as its word').toBeLessThan(140);
  expect(input.y, 'the field is under the label').toBeGreaterThanOrEqual(label.y + label.height - 1);
  expect(Math.abs(input.y - log.y), 'field and button share a row').toBeLessThan(4);
  await job.getByTestId('tech-hours-input').fill('1.5');
  await job.getByTestId('tech-hours-submit').click();
  await expect(job).toContainText('Logged so far: 1.5 h');

  // The page fits the visible viewport: the document does not scroll, the job scrolls inside itself.
  const fit = await page.evaluate(() => ({
    doc: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    body: document.body.scrollHeight - document.body.clientHeight,
    inner: window.innerHeight,
    mainBottom: Math.round(document.querySelector('[data-testid="app-main"]')!.getBoundingClientRect().bottom),
  }));
  expect(fit.doc).toBe(0);
  expect(fit.body).toBe(0);
  expect(fit.mainBottom).toBe(fit.inner);
  expect(await job.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  // Completing still works — when it is pressed.
  await complete.scrollIntoViewIfNeeded();
  await complete.click();
  await expect(job).toHaveAttribute('data-status', 'completed');
  await expect(job.getByTestId('tech-finished')).toBeVisible();

  // The incident timeline names who did what.
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/alerts?incident=${(await detailId(page, workOrderId))}`);
  const timeline = page.getByTestId('incident-detail').getByTestId('incident-timeline');
  await expect(timeline).toContainText('Work completed', LIVE);
  const completedEntry = timeline.getByTestId('incident-timeline-entry').filter({ hasText: 'Work completed' });
  await expect(completedEntry).toHaveCount(1);
  await expect(completedEntry).toContainText('Demo admin'); // the signed-in person who pressed it, not "Demo Maintenance"

  // "Clear completed test jobs" is there for an administrator (not pressed here: other specs' jobs are in the same database).
  await page.goto('/tech/demo-maintenance');
  await expect(page.getByTestId('demo-maintenance-clear')).toBeVisible();

  // "Reset all" removes this visitor's simulated incident and the test work order raised for it.
  await page.goto('/alerts');
  const incidentId = await detailId(page, workOrderId);
  await s.sim.reset();
  await expect.poll(async () => (await page.request.get(`/api/workorders/${workOrderId}`)).status(), LIVE).toBe(404);
  expect((await page.request.get(`/api/incidents/${incidentId}`)).status()).toBe(404);
  const mine = await (await page.request.get('/api/workorders')).json();
  expect(mine.workOrders.map((o: { id: string }) => o.id)).not.toContain(workOrderId);

  expect(errors, 'no console errors').toEqual([]);
});

/** The incident a work order belongs to, from the technician's job. */
async function detailId(page: import('@playwright/test').Page, workOrderId: string): Promise<string> {
  const body = await (await page.request.get(`/api/workorders/${workOrderId}`)).json();
  return body.job.incident.id as string;
}

test.describe('as the demo technician', () => {
  test.use({ storageState: { cookies: [], origins: [] }, viewport: PHONE });

  test('no "Clear completed test jobs", and the API refuses it', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('demo-signin-technician').click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto('/tech/demo-maintenance');
    await expect(page.getByTestId('demo-maintenance-banner')).toBeVisible();
    await expect(page.getByTestId('demo-maintenance-clear')).toHaveCount(0);
    expect((await page.request.delete('/api/maintenance/mock/workorders?finished=1')).status()).toBe(403);
    expect((await page.request.delete('/api/simulator')).status()).toBe(403);
  });
});
