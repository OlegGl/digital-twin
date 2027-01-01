import { NextRequest, NextResponse } from 'next/server';
import { guarded, ownsBundledBuildings } from '@/lib/auth/route';
import { getRealWorldSite } from '@/lib/realworld/site';
import {
  fetchEarthquakes, fetchEnergy, fetchIncidents, fetchOutages, fetchPermits, fetchWeather,
} from '@/lib/realworld/sources';
import type { RealWorldResponse } from '@/lib/realworld/types';

export const dynamic = 'force-dynamic';

// GET /api/realworld?buildingId=… — real public data about the site (never simulated).
export const GET = guarded('view', async (request: NextRequest) => {
  const buildingId = request.nextUrl.searchParams.get('buildingId');
  if (!buildingId) {
    return NextResponse.json({ error: 'Missing required param: buildingId' }, { status: 400 });
  }
  // Sites are configured for bundled buildings, which belong to the demo tenant.
  const site = ownsBundledBuildings() ? getRealWorldSite(buildingId) : null;
  if (!site) {
    return NextResponse.json({ error: 'No real-world data sources are configured for this building' }, { status: 404 });
  }
  const [weather, incidents, outages, earthquakes, energy, permits] = await Promise.all([
    fetchWeather(site), fetchIncidents(site), fetchOutages(site), fetchEarthquakes(site), fetchEnergy(site), fetchPermits(site),
  ]);
  const body: RealWorldResponse = {
    buildingId, siteName: site.name, energyNote: site.energyNote, generatedAt: new Date().toISOString(),
    weather, incidents, outages, earthquakes, energy, permits,
  };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, max-age=60' } });
});
