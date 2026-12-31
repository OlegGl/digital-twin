import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { bad, contextOf, fail, jsonBody, ok } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';
import { getSession, requirePermission } from '@/lib/platform/server';

// GET /api/incidents?buildingId=ID → IncidentsResponse (src/lib/incidents/types.ts)
export async function GET(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'view');
    const buildingId = request.nextUrl.searchParams.get('buildingId');
    if (!buildingId) return bad('Missing required param: buildingId');
    const body = await incidents.list(session, buildingId, contextOf(request));
    return body ? ok(body) : bad('Building not found', 404);
  } catch (err) {
    return fail('GET /api/incidents', err);
  }
}

const OpenSchema = z.object({ buildingId: z.string().min(1).max(100), fromPrediction: z.object({ sensorId: z.string().min(1).max(200) }) });

// POST /api/incidents { buildingId, fromPrediction: { sensorId } } → { incident } — a proactive incident from an early warning.
export async function POST(request: NextRequest) {
  try {
    const session = requirePermission(await getSession(request), 'incidents.manage');
    const input = OpenSchema.parse(await jsonBody(request));
    const incident = await incidents.openFromPrediction(session, input.buildingId, input.fromPrediction.sensorId, contextOf(request));
    return ok({ incident }, 201);
  } catch (err) {
    return fail('POST /api/incidents', err);
  }
}
