import type { NextRequest } from 'next/server';
import { auth, requestContext } from '@/lib/auth';
import { authErrorResponse, badRequest, json, readJson } from '@/lib/auth/http';
import { requireSession } from '@/lib/platform/server';

// POST /api/auth/password { current, next } → the signed-in user changes their own password.
// Their other sessions are ended; this one stays.
export async function POST(request: NextRequest) {
  const body = await readJson(request);
  if (!body) return badRequest('Body must be JSON');
  try {
    const session = await requireSession(request);
    await auth().changeOwnPassword(session, body.current, body.next, requestContext(request));
    return json({ ok: true });
  } catch (err) {
    return authErrorResponse(err, 'POST /api/auth/password');
  }
}
