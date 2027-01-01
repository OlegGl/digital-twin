import fs from 'node:fs';
import path from 'node:path';
import { request, type FullConfig } from '@playwright/test';

/** Where the signed-in browser state of the demo Admin is kept for the run (git-ignored). */
export const ADMIN_STATE = path.join(__dirname, '.auth', 'admin.json');

/**
 * Signs in once as the demo Admin (one-click demo sign-in, no password) and
 * saves the session cookie, so every spec starts signed in. Specs that test
 * sign-in itself start from an empty state instead:
 *
 *   test.use({ storageState: { cookies: [], origins: [] } });
 */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('global-setup: no baseURL configured');
  fs.mkdirSync(path.dirname(ADMIN_STATE), { recursive: true });
  const api = await request.newContext({ baseURL });
  try {
    const res = await api.post('/api/auth/demo', { data: { persona: 'admin' } });
    if (!res.ok()) {
      throw new Error(`global-setup: demo sign-in failed (${res.status()} ${await res.text()}). Is the database up and seeded (npm run db:seed)?`);
    }
    await api.storageState({ path: ADMIN_STATE });
  } finally {
    await api.dispose();
  }
}
