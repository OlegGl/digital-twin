import type { NextRequest } from 'next/server';
import { guarded } from '@/lib/auth/route';
import { exportFileName, runToCsv } from '@/lib/simulations/export';
import { answer, bad, caller, notFound } from '@/lib/simulations/http';
import { simulations } from '@/lib/simulations/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/simulations/[id]/runs/[runId]/export?format=csv|json — a stored run as a download.
 *
 * csv (default): one line per stored row, baseline and scenario columns side by
 * side, under a comment block (lines starting with "#") with the simulation's
 * name, window, what it includes, the resolution, when it ran and that every
 * figure is modelled. json: the whole stored run (`SimulationRun`).
 *
 * → the file (`Content-Disposition: attachment`) · 400 for another format · 404.
 */
export const GET = guarded('whatif.run', async (request: NextRequest, { params }: { params: Promise<{ id: string; runId: string }> }) => {
  const { id, runId } = await params;
  const format = request.nextUrl.searchParams.get('format') ?? 'csv';
  if (format !== 'csv' && format !== 'json') return bad('format must be csv or json');
  return answer(async () => {
    const run = await simulations().getRun(caller(), id, runId);
    if (!run) return notFound('No such run');
    const headers = {
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${exportFileName(run, format)}"`,
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
    };
    return new Response(format === 'csv' ? runToCsv(run) : JSON.stringify(run, null, 2), { headers });
  });
});
