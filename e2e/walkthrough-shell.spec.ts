/**
 * Walk-through fixes in the app shell:
 *  - /login opened while signed in says who you are, and the demo personas switch directly;
 *  - the shell fits the visible viewport on a phone: the document never scrolls, pages scroll inside <main>;
 *  - the Buildings page does not tell a read-only role to "manage" anything.
 */
import { expect, test, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] } });

async function demoSignIn(page: Page, persona: 'admin' | 'manager' | 'technician') {
  await page.goto('/login');
  await page.getByTestId(`demo-signin-${persona}`).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByTestId('user-menu')).toBeAttached(); // hidden behind the menu button on a phone
}

test.describe('switching account', () => {
  test('signed out, /login is the plain sign-in page', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByTestId('login-form')).toBeVisible();
    await expect(page.getByTestId('login-current')).toHaveCount(0);
    await expect(page.getByTestId('demo-signin-admin')).toContainText('Sign in as demo Admin');
  });

  test('signed in, /login shows who you are, Continue goes on, and a demo persona switches directly', async ({ page, request }) => {
    await demoSignIn(page, 'technician');
    const firstToken = (await page.context().cookies()).find((c) => c.name === 'dt_session')!.value;

    // The account menu leads to the switch.
    await page.getByTestId('user-menu').click();
    await page.getByTestId('switch-demo-account').click();
    await expect(page).toHaveURL(/\/login$/);
    const current = page.getByTestId('login-current');
    await expect(current.getByTestId('login-current-name')).toHaveText('Demo technician');
    await expect(current.getByTestId('login-current-role')).toHaveText('Technician');
    await expect(page.getByTestId('login-form')).toHaveCount(0);
    await expect(page.getByTestId('demo-signin-technician')).toBeDisabled();
    await expect(page.getByTestId('demo-signin-admin')).toContainText('Switch to demo Admin');

    // Continue: on to where you were going, still the same person.
    await page.goto('/login?next=%2Fdashboard');
    await page.getByTestId('login-continue').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.getByTestId('user-menu').click();
    await expect(page.getByTestId('user-name').first()).toContainText('Demo technician');

    // Switch directly to another persona: no separate sign-out step.
    await page.goto('/login');
    await page.getByTestId('demo-signin-admin').click();
    await expect(page).toHaveURL(/\/$/);
    await page.getByTestId('user-menu').click();
    await expect(page.getByTestId('user-name').first()).toContainText('Demo admin');

    // The session that was in use is ended on the server, not merely replaced in the browser.
    const probe = await request.get('/api/session', { headers: { cookie: `dt_session=${firstToken}` } });
    expect((await probe.json()).session).toBeNull();
  });

  test('"Sign out / switch account" ends the session and shows the sign-in form', async ({ page }) => {
    await demoSignIn(page, 'manager');
    await page.goto('/login');
    await page.getByTestId('login-sign-out').click();
    await expect(page.getByTestId('login-form')).toBeVisible();
    expect((await page.context().cookies()).find((c) => c.name === 'dt_session')).toBeUndefined();
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);
  });
});

test.describe('phone (390 × 844)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the shell fits the visible viewport; long pages scroll inside their own container', async ({ page }) => {
    await demoSignIn(page, 'technician');
    for (const path of ['/tech', '/tech/demo-maintenance', '/alerts', '/dashboard', '/', '/buildings']) {
      await page.goto(path);
      await expect(page.getByTestId('app-main')).toBeVisible();
      await page.waitForTimeout(1_000);
      const m = await page.evaluate(() => {
        const d = document.documentElement;
        const main = document.querySelector('[data-testid="app-main"]')!.getBoundingClientRect();
        const nav = document.querySelector('nav')!.getBoundingClientRect();
        return { scrollHeight: d.scrollHeight, clientHeight: d.clientHeight, mainBottom: Math.round(main.bottom), navTop: nav.top, navHeight: nav.height, inner: window.innerHeight };
      });
      expect(m.scrollHeight, `${path}: the document does not scroll`).toBe(m.clientHeight);
      expect(m.mainBottom, `${path}: the page reaches the bottom of the screen — no empty band`).toBe(m.inner);
      expect(m.navTop, path).toBe(0);
      expect(m.navHeight, path).toBe(56);
    }

    // A long page scrolls inside the shell; the top bar stays where it is.
    await page.goto('/dashboard');
    await expect(page.getByTestId('trend-card').first()).toBeAttached({ timeout: 30_000 });
    await page.mouse.move(195, 500);
    await page.mouse.wheel(0, 1_500);
    await expect
      .poll(() => page.evaluate(() => [...document.querySelectorAll('main, main *')].some((e) => e.scrollTop > 0)))
      .toBe(true);
    const after = await page.evaluate(() => ({ y: window.scrollY, top: document.documentElement.scrollTop, navTop: document.querySelector('nav')!.getBoundingClientRect().top }));
    expect(after).toEqual({ y: 0, top: 0, navTop: 0 });
  });

  test('the shell is sized with the dynamic viewport unit, so a phone’s address bar cannot push it off screen', async ({ page }) => {
    await page.goto('/login');
    const height = await page.evaluate(() => {
      for (const sheet of [...document.styleSheets]) {
        for (const rule of [...sheet.cssRules]) {
          if (rule instanceof CSSStyleRule && rule.selectorText === '.app-shell') return rule.style.height;
        }
      }
      return null;
    });
    expect(height).toBe('100dvh');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe('hidden');
  });
});

test('Buildings: a role that cannot edit is not told to manage a portfolio', async ({ page }) => {
  await demoSignIn(page, 'technician');
  await page.goto('/buildings');
  await expect(page.getByTestId('buildings-subtitle')).toHaveText('Buildings you can view');
  await page.goto('/login');
  await page.getByTestId('demo-signin-admin').click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/buildings');
  await expect(page.getByTestId('buildings-subtitle')).toHaveText('Manage your building portfolio');
});
