import type { NextRequest } from 'next/server';
import { auth, requestContext } from '@/lib/auth';
import { authErrorResponse, badRequest, readJson, signedInResponse } from '@/lib/auth/http';

// POST /api/auth/login { email, password } → SessionInfo + the `dt_session` cookie.
// 401 for any wrong combination (one message), 429 after too many failures.
export async function POST(request: NextRequest) {
  const body = await readJson(request);
  if (!body) return badRequest('Body must be JSON');
  try {
    return signedInResponse(await auth().signIn(body.email, body.password, requestContext(request)), request);
  } catch (err) {
    return authErrorResponse(err, 'POST /api/auth/login');
  }
}
