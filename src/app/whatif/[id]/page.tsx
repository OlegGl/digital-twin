import { Suspense } from 'react';
import type { Metadata } from 'next';
import SimulationResults from '@/components/simulations/results/SimulationResults';

export const metadata: Metadata = {
  title: 'Simulation results — Digital Twin',
  description: 'Run a saved simulation of the building and review, look through and export what it would do.',
};

/**
 * Run a saved simulation and review its results. The run to show is read from
 * the query string on the client (`?run=<id>`, `?run=new`), so the page waits
 * only for the route's own parameter. `whatif/layout.tsx` guards the permission.
 */
export default async function SimulationResultsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={<div className="flex h-full items-center justify-center text-gray-500">Loading…</div>}>
      <SimulationResults id={id} />
    </Suspense>
  );
}
