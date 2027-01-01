import type { NextRequest } from 'next/server';
import { auth, authEnforced, requestContext } from '@/lib/auth';
import { signedOutResponse } from '@/lib/auth/http';
import { SESSION_COOKIE } from '@/lib/platform';

// POST /api/auth/logout → revokes the session in the database and clears the cookie.
// Always answers 200: signing out twice, or with an expired session, is not an error.
export async function POST(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (token && authEnforced()) {
    try {
      await auth().signOut(token, requestContext(request));
    } catch (err) {
      // The cookie is cleared either way; the session then ends by expiry.
      console.error('POST /api/auth/logout: could not revoke the session:', err);
    }
  }
  return signedOutResponse(request);
}
