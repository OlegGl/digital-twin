import type { NextRequest } from 'next/server';
import { auth, requestContext } from '@/lib/auth';
import { authErrorResponse, badRequest, readJson, signedInResponse } from '@/lib/auth/http';

// POST /api/auth/demo { persona: 'admin' | 'manager' | 'technician' } → SessionInfo + the session cookie.
// One-click sign-in for the public demo. It can only ever produce a session for
// the three seeded, password-less personas of the demo tenant (see src/lib/auth/personas.ts);
// AUTH_DEMO_SIGNIN=off switches it off (404).
export async function POST(request: NextRequest) {
  const body = await readJson(request);
  if (!body) return badRequest('Body must be JSON');
  try {
    return signedInResponse(await auth().demoSignIn(body.persona, requestContext(request)), request);
  } catch (err) {
    return authErrorResponse(err, 'POST /api/auth/demo');
  }
}
