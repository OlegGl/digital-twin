import type { NextRequest } from 'next/server';
import { auth, requestContext } from '@/lib/auth';
import { authErrorResponse, badRequest, json, readJson } from '@/lib/auth/http';
import { currentSession, guarded } from '@/lib/auth/route';

// GET /api/users → { users } — the users of the caller's organisation (never a password hash).
export const GET = guarded('users.manage', async () => {
  try {
    return json({ users: await auth().listUsers(currentSession()) });
  } catch (err) {
    return authErrorResponse(err, 'GET /api/users');
  }
});

// POST /api/users { email, name, role } → { user, temporaryPassword } (201).
// The temporary password is in this one response and nowhere else.
export const POST = guarded('users.manage', async (request: NextRequest) => {
  const body = await readJson(request);
  if (!body) return badRequest('Body must be JSON');
  try {
    return json(await auth().createUser(currentSession(), body, requestContext(request)), 201);
  } catch (err) {
    return authErrorResponse(err, 'POST /api/users');
  }
});
