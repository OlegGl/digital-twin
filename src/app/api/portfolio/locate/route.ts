import type { NextRequest } from 'next/server';
import { asCaller, fail, ok } from '@/lib/incidents/http';
import { incidents } from '@/lib/incidents/service';
import { getBuildingById, listBuildings } from '@/lib/dbQueries';
import { locate } from '@/lib/portfolio/server';
import type { LocateResponse } from '@/lib/portfolio/types';

export const dynamic = 'force-dynamic';

// GET /api/portfolio/locate?building=|sensor=|node=|alert=|incident= → { buildingId | null }
// Which of the caller's buildings a link is about. A link to a point, an alert, a piece of
// equipment or an incident does not say; without this it opens on whichever building was
// looked at last.
export async function GET(request: NextRequest) {
  try {
    return await asCaller(request, 'view', async (session, ctx) => {
      const p = request.nextUrl.searchParams;
      const clean = (name: string) => p.get(name)?.trim().slice(0, 300) || null;
      const buildingId = await locate(
        {
          listBuildings: () => listBuildings(),
          getBuilding: (id) => getBuildingById(id),
          getAlerts: async () => null,
          incidentBuilding: async (id) => (await incidents.get(session, id, ctx))?.buildingId ?? null,
        },
        { building: clean('building'), sensor: clean('sensor') ?? clean('warning'), node: clean('node'), alert: clean('alert'), incident: clean('incident') },
      );
      const body: LocateResponse = { buildingId };
      return ok(body);
    });
  } catch (err) {
    return fail('GET /api/portfolio/locate', err);
  }
}
