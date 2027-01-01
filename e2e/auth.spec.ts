import { expect, test, type Page } from '@playwright/test';

/**
 * Sign-in, the request gate and what each demo persona can see and do.
 * These tests start signed OUT (every other spec starts as the demo Admin,
 * see e2e/global-setup.ts).
 */
test.use({ storageState: { cookies: [], origins: [] } });

const BUILDING = '2200-westlake';

async function demoSignIn(page: Page, persona: 'admin' | 'manager' | 'technician', from = '/login') {
  await page.goto(from);
  await expect(page).toHaveURL(/\/login/);
  await page.getByTestId(`demo-signin-${persona}`).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByTestId('user-menu')).toBeVisible();
}

/** The labels of the desktop navigation links, in order. */
const navLabels = (page: Page) => page.locator('nav').first().locator('div.md\\:flex a').allInnerTexts();

async function openUserMenu(page: Page) {
  await page.getByTestId('user-menu').click();
  await expect(page.getByTestId('sign-out')).toBeVisible();
}

test.describe('signed out', () => {
  test('every page goes to the sign-in page and remembers where you were going', async ({ page }) => {
    for (const [path, next] of [
      ['/', null],
      ['/dashboard', '/dashboard'],
      ['/alerts?alert=some-alert', '/alerts?alert=some-alert'],
      ['/admin/users', '/admin/users'],
      [`/buildings/${BUILDING}/edit`, `/buildings/${BUILDING}/edit`],
    ] as const) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login/);
      expect(new URL(page.url()).searchParams.get('next'), path).toBe(next);
      await expect(page.getByTestId('login-form')).toBeVisible();
    }
  });

  test('every API answers 401 JSON; ingestion keeps its own key check; the session probe says "nobody"', async ({ request }) => {
    for (const path of [
      `/api/alerts?buildingId=${BUILDING}`,
      '/api/buildings',
      `/api/buildings/${BUILDING}`,
      `/api/model?buildingId=${BUILDING}`,
      '/api/users',
      '/api/audit',
      '/api/ingest/status',
    ]) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(401);
      expect(await res.json(), path).toMatchObject({ code: 'not-signed-in' });
    }
    expect((await request.post('/api/alerts/actions', { data: {} })).status()).toBe(401);
    expect((await request.put(`/api/buildings/${BUILDING}`, { data: {} })).status()).toBe(401);
    expect((await request.post('/api/whatif', { data: { buildingId: BUILDING } })).status()).toBe(401);

    // machine-to-machine: not behind the sign-in gate, still refused without the right key
    const ingest = await request.post('/api/ingest', { data: { api_key: 'not-the-key', readings: [] } });
    expect(ingest.status()).toBe(401);
    expect(await ingest.json()).toEqual({ error: 'Unauthorized' });

    const probe = await request.get('/api/session');
    expect(probe.status()).toBe(200);
    expect(await probe.json()).toEqual({ session: null, permissions: [] });
  });

  test('the sign-in page: the form, three labelled demo personas, and a plain error for a wrong password', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto('/login');
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
    const demo = page.getByTestId('demo-signin');
    await expect(demo.getByRole('button')).toHaveCount(3);
    await expect(demo.getByRole('button', { name: /Sign in as demo Admin/ })).toBeVisible();
    await expect(demo.getByRole('button', { name: /Sign in as demo Property manager/ })).toBeVisible();
    await expect(demo.getByRole('button', { name: /Sign in as demo Technician/ })).toBeVisible();
    // each carries the violet test-data mark
    await expect(demo.locator('li [data-testid="data-origin"][data-origin="test"]')).toHaveCount(3);
    // nobody is signed in: no building selector, no alerts link, no account menu
    await expect(page.getByTestId('nav-alerts-link')).toHaveCount(0);
    await expect(page.getByTestId('user-menu')).toHaveCount(0);
    expect(errors).toEqual([]);

    await page.getByLabel('Email').fill('demo-admin@example.invalid');
    await page.getByLabel('Password').fill('definitely not the password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('login-error')).toHaveText('The email or password is not correct');
    await expect(page).toHaveURL(/\/login/);
  });

  test('after signing in you land where you were going', async ({ page }) => {
    await demoSignIn(page, 'manager', '/dashboard');
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});

test.describe('demo Technician', () => {
  test('sees the building and its alerts — no Admin, no What if, no simulator, no building editor', async ({ page }) => {
    await demoSignIn(page, 'technician');
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => navLabels(page)).toEqual(['3D View', 'Dashboard', 'Buildings', 'My work']);

    await openUserMenu(page);
    await expect(page.getByTestId('user-name').first()).toContainText('Demo technician');
    await expect(page.getByTestId('user-role').first()).toContainText('Technician');
    await page.keyboard.press('Escape');

    // alerts: usable, but without the fault simulator
    await page.goto('/alerts');
    await expect(page.getByTestId('alerts-page')).toBeVisible();
    await expect(page.getByTestId('simulator-toggle')).toHaveCount(0);
    await expect(page.getByTestId('simulator-panel')).toHaveCount(0);

    // buildings: listed, without edit / delete / new / import
    await page.goto('/buildings');
    await expect(page.getByRole('heading', { name: 'Buildings' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /New Building/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Import/ })).toHaveCount(0);
  });

  test('opening Admin, the building editor or What if directly gives a clear "no access" page', async ({ page }) => {
    await demoSignIn(page, 'technician');
    for (const path of ['/admin', '/admin/users', '/admin/audit']) {
      await page.goto(path);
      await expect(page.getByTestId('admin-denied'), path).toContainText('does not have access');
      await expect(page.getByTestId('admin-shell')).toHaveCount(0);
      await expect(page.getByTestId('users-admin')).toHaveCount(0);
    }
    await page.goto(`/buildings/${BUILDING}/edit`);
    await expect(page.getByTestId('no-access')).toContainText('Your role (Technician) does not include the building editor');
    await page.goto('/whatif');
    await expect(page.getByTestId('no-access')).toContainText('No access');
  });

  test('the server refuses what the screens hide', async ({ page }) => {
    await demoSignIn(page, 'technician');
    const api = page.request;
    const forbidden = { error: 'You do not have permission to do this', code: 'permission-denied' };
    const building = await (await api.get(`/api/buildings/${BUILDING}`)).json();

    const put = await api.put(`/api/buildings/${BUILDING}`, { data: building });
    expect(put.status()).toBe(403);
    expect(await put.json()).toEqual(forbidden);
    expect((await api.post('/api/buildings', { data: building })).status()).toBe(403);
    expect((await api.delete(`/api/buildings/${BUILDING}`)).status()).toBe(403);
    expect((await api.post('/api/whatif', { data: { buildingId: BUILDING } })).status()).toBe(403);
    expect((await api.post('/api/simulator', { data: { simulation: {} } })).status()).toBe(403);
    expect((await api.get('/api/users')).status()).toBe(403);
    expect((await api.get('/api/audit')).status()).toBe(403);

    // a simulator cookie made by hand is ignored: the building stays healthy for this user
    const now = Date.now();
    await page.context().addCookies([{
      name: 'dt_sim',
      value: encodeURIComponent(JSON.stringify({ 'water-leak': { startedAt: now - 3_600_000, runId: `forged-${now.toString(36)}` } })),
      url: new URL(page.url()).origin,
    }]);
    const alerts = await (await api.get(`/api/alerts?buildingId=${BUILDING}`)).json();
    expect(alerts.alerts.filter((a: { simulated?: boolean }) => a.simulated)).toEqual([]);
    expect(alerts.simulationActive ?? false).toBe(false);

    // what the technician MAY do still works
    expect((await api.get(`/api/alerts?buildingId=${BUILDING}`)).status()).toBe(200);
    expect((await api.get('/api/buildings')).status()).toBe(200);
  });

  test('sign out ends the session: the cookie is gone and the old one no longer works', async ({ page, playwright, baseURL }) => {
    await demoSignIn(page, 'technician');
    const cookie = (await page.context().cookies()).find((c) => c.name === 'dt_session');
    expect(cookie).toBeTruthy();
    expect(cookie!.httpOnly).toBe(true);
    expect(cookie!.sameSite).toBe('Lax');
    // not readable from the page
    expect(await page.evaluate(() => document.cookie)).not.toContain('dt_session');

    await openUserMenu(page);
    await page.getByTestId('sign-out').click();
    await expect(page).toHaveURL(/\/login$/);
    expect((await page.context().cookies()).find((c) => c.name === 'dt_session')).toBeUndefined();
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);

    // the token that was in the cookie is revoked on the server, not merely forgotten by the browser
    const replay = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { cookie: `dt_session=${cookie!.value}` } });
    expect((await (await replay.get('/api/session')).json()).session).toBeNull();
    expect((await replay.get('/api/buildings')).status()).toBe(401);
    await replay.dispose();
  });
});

test.describe('demo Property manager', () => {
  test('sees the dashboards and What if — no Admin, no simulator, no building editor', async ({ page }) => {
    await demoSignIn(page, 'manager');
    await expect.poll(() => navLabels(page)).toEqual(['3D View', 'Dashboard', 'Simulation', 'Buildings']);

    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId('no-access')).toHaveCount(0);
    await expect(page.getByTestId('nav-alerts-link')).toBeVisible();

    await page.goto('/whatif');
    await expect(page.getByTestId('no-access')).toHaveCount(0);
    await expect(page).toHaveURL(/\/whatif/);

    await page.goto('/alerts');
    await expect(page.getByTestId('alerts-page')).toBeVisible();
    await expect(page.getByTestId('simulator-toggle')).toHaveCount(0);

    await page.goto('/buildings');
    await expect(page.getByRole('button', { name: 'Export' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);
  });

  test('cannot open Admin → Users, on screen or through the API', async ({ page }) => {
    await demoSignIn(page, 'manager');
    await page.goto('/admin/users');
    await expect(page.getByTestId('admin-denied')).toBeVisible();
    await expect(page.getByTestId('users-admin')).toHaveCount(0);
    const api = page.request;
    expect((await api.get('/api/users')).status()).toBe(403);
    expect((await api.post('/api/users', { data: { email: 'x@example.com', name: 'X', role: 'admin' } })).status()).toBe(403);
    expect((await api.put(`/api/buildings/${BUILDING}`, { data: {} })).status()).toBe(403);
    expect((await api.post('/api/simulator', { data: { simulation: {} } })).status()).toBe(403);
    // what the manager may do
    expect((await api.post('/api/whatif', { data: { buildingId: BUILDING } })).status()).toBe(200);
    expect((await api.get('/api/audit?limit=1')).status()).toBe(200);
  });
});

test.describe('demo Admin', () => {
  test('sees everything: Admin, What if, the simulator, the building editor', async ({ page }) => {
    await demoSignIn(page, 'admin');
    await expect.poll(() => navLabels(page)).toEqual(['3D View', 'Dashboard', 'Simulation', 'Buildings', 'Admin']);
    await page.goto('/alerts');
    await expect(page.getByTestId('simulator-toggle')).toBeVisible();
    await page.goto('/buildings');
    await expect(page.getByRole('link', { name: 'Edit' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /New Building/ })).toBeVisible();
    await page.goto(`/buildings/${BUILDING}/edit`);
    await expect(page.getByTestId('no-access')).toHaveCount(0);
    await page.goto('/admin');
    await expect(page.getByTestId('admin-shell')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link')).toHaveText(['Overview', 'Users', 'Audit log', 'Integrations', 'Costs & tariffs']);
  });

  test('Admin → Users: the built-in personas are locked; a user can be created, signs in, changes role, is disabled', async ({ page, browser }) => {
    test.setTimeout(180_000);
    const email = 'e2e-operator@example.invalid';
    await demoSignIn(page, 'admin', '/admin/users');
    await expect(page).toHaveURL(/\/admin\/users$/);
    const list = page.getByTestId('users-list');
    await expect(list).toBeVisible();

    // the three demo personas: listed, marked, not editable
    for (const persona of ['demo-admin', 'demo-manager', 'demo-technician']) {
      const row = list.locator(`[data-user-email="${persona}@example.invalid"]`);
      await expect(row).toContainText('Built-in demo account');
      await expect(row.getByTestId('user-role-select')).toBeDisabled();
      await expect(row.getByRole('button', { name: 'Disable' })).toBeDisabled();
      await expect(row.getByRole('button', { name: 'Reset password' })).toBeDisabled();
    }

    // create the user — or, when an earlier run left it, enable it and reset its password
    const row = list.locator(`[data-user-email="${email}"]`);
    page.on('dialog', (d) => void d.accept());
    if ((await row.count()) === 0) {
      await page.getByTestId('add-user').click();
      const form = page.getByTestId('add-user-form');
      await form.getByLabel('Name').fill('E2E Operator');
      await form.getByLabel('Email').fill(email);
      await form.getByLabel('Role').selectOption('operator');
      await form.getByRole('button', { name: 'Create' }).click();
    } else {
      if (await row.getByRole('button', { name: 'Enable' }).count()) await row.getByRole('button', { name: 'Enable' }).click();
      await expect(row.getByRole('button', { name: 'Disable' })).toBeEnabled();
      await row.getByRole('button', { name: 'Reset password' }).click();
    }
    const password = (await page.getByTestId('temporary-password-value').textContent())!.trim();
    expect(password).toMatch(/^[A-Za-z2-9-]{19}$/);
    await page.getByTestId('temporary-password').getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('temporary-password')).toHaveCount(0);
    await expect(row).toBeVisible();
    await row.getByTestId('user-role-select').selectOption('operator');

    // the new user signs in with email + password, in a separate browser
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const theirs = await context.newPage();
    await theirs.goto('/login');
    await theirs.getByLabel('Email').fill(email);
    await theirs.getByLabel('Password').fill(password);
    await theirs.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(theirs.getByTestId('user-menu')).toBeVisible();
    // operator: the simulator and What if, but no Admin
    await expect.poll(() => navLabels(theirs)).toEqual(['3D View', 'Dashboard', 'Simulation', 'Buildings']);
    expect((await theirs.request.get('/api/users')).status()).toBe(403);
    expect((await theirs.request.post('/api/simulator', { data: { simulation: {} } })).status()).toBe(200);

    // the administrator changes the role: it applies to the session that is already open
    await page.reload();
    await expect(row.getByTestId('user-status')).toHaveText('Active');
    await row.getByTestId('user-role-select').selectOption('viewer');
    await expect(page.getByTestId('users-notice')).toContainText('is now Viewer');
    await expect.poll(async () => (await theirs.request.post('/api/simulator', { data: { simulation: {} } })).status(), { timeout: 15_000 }).toBe(403);

    // disabled: signed out everywhere, and cannot sign in again
    await row.getByRole('button', { name: 'Disable' }).click();
    await expect(row.getByTestId('user-status')).toHaveText('Disabled');
    await expect.poll(async () => (await theirs.request.get('/api/buildings')).status(), { timeout: 15_000 }).toBe(401);
    await theirs.goto('/dashboard');
    await expect(theirs).toHaveURL(/\/login/);
    await theirs.getByLabel('Email').fill(email);
    await theirs.getByLabel('Password').fill(password);
    await theirs.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(theirs.getByTestId('login-error')).toHaveText('The email or password is not correct');
    await context.close();

    // all of it is in the audit log
    await page.goto('/admin/audit');
    await page.getByTestId('audit-search').fill(email);
    const events = page.getByTestId('audit-event');
    await expect(events.first()).toBeVisible();
    const actions = await events.evaluateAll((els) => els.map((e) => e.getAttribute('data-action')));
    for (const action of ['user.disable', 'user.role_change', 'session.login', 'session.login_failed']) expect(actions, action).toContain(action);
    await page.getByTestId('audit-search').fill('');
    await page.getByTestId('audit-area').selectOption('session.');
    await expect(events.first()).toHaveAttribute('data-action', /^session\./);
  });

  test('the top bar fits at every width, with the account control reachable', async ({ page }) => {
    await demoSignIn(page, 'admin');
    for (const width of [1440, 1024, 860, 820, 768, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/dashboard');
      await expect(page.getByTestId('nav-alerts-link')).toBeVisible();
      const fit = await page.evaluate(() => {
        const nav = document.querySelector('nav')!;
        const edge = nav.getBoundingClientRect().right;
        const visible = [...nav.querySelectorAll<HTMLElement>('a, button')].filter((el) => el.offsetParent !== null);
        return {
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          navOverflow: nav.scrollWidth - nav.clientWidth,
          outside: visible.filter((el) => el.getBoundingClientRect().right > edge + 0.5 || el.getBoundingClientRect().left < -0.5).map((el) => el.textContent?.trim()),
          wrapped: visible.filter((el) => el.getBoundingClientRect().height > 56).map((el) => el.textContent?.trim()),
        };
      });
      expect(fit, `at ${width}px`).toEqual({ pageOverflow: 0, navOverflow: 0, outside: [], wrapped: [] });
      if (width >= 768) {
        await openUserMenu(page);
        await expect(page.getByTestId('user-name').first()).toContainText('Demo admin');
        await expect(page.getByTestId('user-role').first()).toContainText('Administrator');
        await page.keyboard.press('Escape');
        if (width >= 1280) await expect(page.getByTestId('nav-user-role')).toHaveText('Administrator');
      } else {
        await page.getByRole('button', { name: 'Menu' }).click();
        await expect(page.getByTestId('user-panel')).toContainText('Demo admin');
        await expect(page.getByTestId('user-panel')).toContainText('Administrator');
        await expect(page.getByTestId('user-panel').getByTestId('sign-out')).toBeVisible();
      }
    }
  });
});
