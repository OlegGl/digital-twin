import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { bad, asCaller, fail, jsonBody, ok } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';

// GET /api/incidents?buildingId=ID → IncidentsResponse (src/lib/incidents/types.ts)
export async function GET(request: NextRequest) {
  try {
    return await asCaller(request, 'view', async (session, ctx) => {
      const buildingId = request.nextUrl.searchParams.get('buildingId');
      if (!buildingId) return bad('Missing required param: buildingId');
      const body = await incidents.list(session, buildingId, ctx);
      return body ? ok(body) : bad('Building not found', 404);
    });
  } catch (err) {
    return fail('GET /api/incidents', err);
  }
}

const OpenSchema = z.object({ buildingId: z.string().min(1).max(100), fromPrediction: z.object({ sensorId: z.string().min(1).max(200) }) });

// POST /api/incidents { buildingId, fromPrediction: { sensorId } } → { incident } — a proactive incident from an early warning.
export async function POST(request: NextRequest) {
  try {
    return await asCaller(request, 'incidents.manage', async (session, ctx) => {
      const input = OpenSchema.parse(await jsonBody(request));
      const incident = await incidents.openFromPrediction(session, input.buildingId, input.fromPrediction.sensorId, ctx);
      return ok({ incident }, 201);
    });
  } catch (err) {
    return fail('POST /api/incidents', err);
  }
}
