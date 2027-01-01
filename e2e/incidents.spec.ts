/**
 * Incidents and the work-order handoff, end to end:
 * a fault → one incident → dispatched to the demo technician → the technician
 * accepts, sets an expected fix time, works, notes and completes → the incident
 * shows all of that, waits for the readings, and ends verified and resolved
 * once the fault is repaired.
 *
 * The technician's steps are done on the technician screens (`/tech`). Until
 * sign-in exists every request is the demo administrator, so the technician's
 * list is opened with `?as=<technician>` — the picker a dispatching role has.
 * The "own work orders only" rule for a real technician session is covered by
 * the unit tests (tests/incidents-service.test.ts, tests/incidents-routes.test.ts).
 */
import { expect, test } from '@playwright/test';
import { LIVE, startSession, uniqueText } from './helpers';

const SCENARIO = 'refrigeration-loss';
const SENSOR = 'w22-wfm-f1-hvac-9';
const TECHNICIAN = 'user-demo-technician';

test('a fault becomes an incident, is dispatched, worked by the technician and verified by readings', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  const s = await startSession(page);
  await expect(page.getByTestId('incidents')).toHaveAttribute('data-count', '0');

  // 1. A fault in the simulator → one alarm → one incident.
  await s.sim.start(SCENARIO);
  await expect(s.alerts.rowBySensor(SENSOR)).toBeVisible(LIVE);
  const card = page.getByTestId('incidents').getByTestId('incident');
  await expect(card).toHaveCount(1, LIVE);
  await expect(card).toHaveAttribute('data-status', 'open');
  await expect(card.getByTestId('data-origin')).toHaveAttribute('data-origin', 'test');
  const incidentId = (await card.getAttribute('data-incident-id'))!;
  expect(incidentId).toMatch(/^inc-/);

  // Incidents never change the alarms: still exactly one open alert.
  await expect(s.alerts.rows).toHaveCount(1);

  // 2. Open it: cause, evidence, the 3D link, the prefilled dispatch form.
  await card.click();
  await expect(page).toHaveURL(new RegExp(`incident=${incidentId}`));
  const detail = page.getByTestId('incident-detail');
  await expect(detail).toHaveAttribute('data-incident-id', incidentId);
  await expect(detail.getByTestId('incident-cause')).toContainText('Refrigeration Racks A/B');
  await expect(detail.getByTestId('incident-alert')).toHaveCount(1);
  await expect(detail.getByTestId('incident-cost')).toContainText('$'); // the dollar estimate, for a role that may see money
  await expect(detail.getByTestId('incident-view-3d')).toHaveAttribute('href', `/?incident=${incidentId}`);
  const form = detail.getByTestId('incident-dispatch');
  await expect(form.getByTestId('dispatch-description')).toHaveValue(/Probable cause:/);
  await expect(form.getByTestId('dispatch-priority')).toHaveValue('high');
  await expect(form).toContainText('stand-in for your real maintenance system');

  // 3. Dispatch to the demo technician.
  const title = uniqueText('Freezer warming');
  await form.getByTestId('dispatch-title').fill(title);
  await form.getByTestId('dispatch-assignee').selectOption(TECHNICIAN);
  await form.getByTestId('dispatch-submit').click();
  await expect(detail).toHaveAttribute('data-status', 'dispatched');
  const order = detail.getByTestId('incident-workorder');
  await expect(order.getByTestId('incident-assignee')).toHaveText('Demo technician');
  await expect(order.getByTestId('workorder-status')).toHaveAttribute('data-status', 'requested');
  await expect(order.getByTestId('data-origin').first()).toHaveAttribute('data-origin', 'test');
  await expect(detail.getByTestId('incident-dispatch')).toHaveCount(0);
  const workOrderId = (await order.getAttribute('data-workorder-id'))!;

  // 4. The technician's phone-first screens.
  await page.goto(`/tech?as=${TECHNICIAN}`);
  const mine = page.getByTestId('tech-workorders').locator(`[data-testid="tech-workorder"][data-workorder-id="${workOrderId}"]`);
  await expect(mine).toContainText(title);
  await expect(mine).toHaveAttribute('data-status', 'requested');
  await mine.click();
  const job = page.locator(`[data-testid="tech-workorder"][data-workorder-id="${workOrderId}"]`);
  await expect(job).toBeVisible();
  await expect(job.getByTestId('tech-test-banner')).toContainText('stand-in for your real maintenance system');
  await expect(job.getByTestId('tech-what')).toContainText('Probable cause:');
  await expect(job.getByTestId('tech-where')).toContainText('Whole Foods Market');
  await expect(job.getByTestId('tech-reading')).toHaveAttribute('data-sensor-id', SENSOR);
  await expect(job.getByTestId('tech-reading')).toHaveAttribute('data-status', 'alert', LIVE);
  await expect(job.getByTestId('tech-steps').locator('li').first()).toBeVisible();

  await job.getByTestId('tech-accept').click();
  await expect(job).toHaveAttribute('data-status', 'assigned');
  await job.getByTestId('tech-eta-open').click();
  await job.getByTestId('tech-eta-60').click();
  await expect(job.getByTestId('tech-eta')).toContainText('Fix expected');
  await job.getByTestId('tech-start').click();
  await expect(job).toHaveAttribute('data-status', 'in_progress');
  const note = uniqueText('Compressor 2 tripped on high head pressure; reset and cleaned the condenser');
  await job.getByTestId('tech-note-input').fill(note);
  await job.getByTestId('tech-note-submit').click();
  await expect(job.getByTestId('tech-note')).toContainText(note);
  await job.getByTestId('tech-complete').click();
  await expect(job).toHaveAttribute('data-status', 'completed');
  await expect(job.getByTestId('tech-finished')).toBeVisible();

  // The mock maintenance system's own screen says what it is.
  await page.goto('/tech/demo-maintenance');
  await expect(page.getByTestId('demo-maintenance-banner')).toContainText('stand-in for your real maintenance system');

  // 5. Back on the incident: the technician's work is there, and the fix is being verified.
  await page.goto(`/alerts?incident=${incidentId}`);
  await expect(detail).toHaveAttribute('data-status', 'in_progress', LIVE);
  await expect(detail.getByTestId('incident-workorder').getByTestId('workorder-status')).toHaveAttribute('data-status', 'completed');
  await expect(detail.getByTestId('incident-workorder-notes')).toContainText(note);
  await expect(detail.getByTestId('incident-workorder').getByTestId('incident-eta')).not.toHaveText('Not set yet');
  await expect(detail.getByTestId('incident-verification')).toHaveAttribute('data-state', 'verifying');
  await expect(detail.getByTestId('incident-verification')).toContainText('Fixed — verifying');
  const timeline = detail.getByTestId('incident-timeline');
  await expect(timeline).toContainText('Work order accepted');
  await expect(timeline).toContainText('Expected fix time set');
  await expect(timeline).toContainText('Work completed');
  await expect(timeline).toContainText(note);

  // 6. The fault is repaired → readings return to normal → verified and resolved.
  await s.sim.stop(SCENARIO);
  await expect(detail).toHaveAttribute('data-status', 'resolved', { timeout: 45_000 });
  await expect(detail.getByTestId('incident-verification')).toHaveAttribute('data-state', 'verified');
  await expect(detail.getByTestId('incident-verification')).toContainText(/verified by readings at \d/);
  await expect(page.getByTestId('incidents')).toHaveAttribute('data-count', '0');

  expect(errors, 'no console errors').toEqual([]);
});

test('two unrelated faults are two incidents; the dashboard shows them', async ({ page }) => {
  const s = await startSession(page);
  await s.sim.start('power-loss');
  await s.sim.start('gas-leak');
  const cards = page.getByTestId('incidents').getByTestId('incident');
  await expect(cards).toHaveCount(2, LIVE);
  await expect(s.alerts.rows).toHaveCount(2);
  await page.goto('/dashboard');
  const block = page.getByTestId('dashboard-incidents');
  await expect(block).toHaveAttribute('data-count', '2', LIVE);
  await expect(block.getByTestId('incident')).toHaveCount(2);
});
