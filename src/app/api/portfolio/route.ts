import type { NextRequest } from 'next/server';
import { guarded } from '@/lib/auth/route';
import { requestSimulation } from '@/lib/auth/simulation';
import { getBuildingById, listBuildings } from '@/lib/dbQueries';
import { monitoring } from '@/lib/monitoring/service';
import { portfolioFor } from '@/lib/portfolio/server';

export const dynamic = 'force-dynamic';

// GET /api/portfolio → PortfolioResponse: every building of the caller's organisation with its
// open alerts, so a fault at one location is seen while another is on screen.
export const GET = guarded('view', async (request: NextRequest) => {
  const { simulation, history } = await requestSimulation(request);
  try {
    const body = await portfolioFor(
      {
        listBuildings: () => listBuildings(),
        getBuilding: (id) => getBuildingById(id),
        getAlerts: async (buildingId, sim, now, hist) => (await monitoring.getAlerts(buildingId, sim, now, hist))?.response ?? null,
      },
      simulation,
      history,
    );
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('GET /api/portfolio failed:', err);
    return Response.json({ error: 'The locations could not be listed' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
});
