import type { NextRequest } from 'next/server';
import { auth, requestContext } from '@/lib/auth';
import { authErrorResponse, badRequest, json, readJson } from '@/lib/auth/http';
import { currentSession, guarded } from '@/lib/auth/route';

type Ctx = { params: Promise<{ id: string }> };

// PATCH /api/users/[id] { name?, role?, status?: 'active' | 'disabled' } → { user }
export const PATCH = guarded('users.manage', async (request: NextRequest, { params }: Ctx) => {
  const { id } = await params;
  const body = await readJson(request);
  if (!body) return badRequest('Body must be JSON');
  try {
    return json({ user: await auth().updateUser(currentSession(), id, body, requestContext(request)) });
  } catch (err) {
    return authErrorResponse(err, 'PATCH /api/users/[id]');
  }
});

// POST /api/users/[id] { action: 'reset-password' } → { user, temporaryPassword } (shown once)
// POST /api/users/[id] { action: 'revoke-sessions' } → { revoked }
export const POST = guarded('users.manage', async (request: NextRequest, { params }: Ctx) => {
  const { id } = await params;
  const body = await readJson(request);
  if (!body) return badRequest('Body must be JSON');
  try {
    if (body.action === 'reset-password') return json(await auth().resetPassword(currentSession(), id, requestContext(request)));
    if (body.action === 'revoke-sessions') return json({ revoked: await auth().revokeSessions(currentSession(), id, requestContext(request)) });
    return badRequest('action must be "reset-password" or "revoke-sessions"');
  } catch (err) {
    return authErrorResponse(err, 'POST /api/users/[id]');
  }
});
