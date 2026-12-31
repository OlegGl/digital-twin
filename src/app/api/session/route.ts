import type { NextRequest } from 'next/server';
import { getSession, sessionInfo } from '@/lib/platform/server';

// GET /api/session → { session, permissions } — who is signed in and what they may do.
export async function GET(request: NextRequest) {
  const session = await getSession(request);
  return Response.json(sessionInfo(session), { headers: { 'Cache-Control': 'no-store' } });
}
