import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import SimulationList from '@/components/simulations/manage/SimulationList';

export const metadata: Metadata = {
  title: 'Simulation — Digital Twin',
  description: 'Saved simulations of the building: set one up, run it as often as needed, read what would happen.',
};

type Query = Record<string, string | string[] | undefined>;

/** The query string as it came in, repeated keys and all. */
function queryString(query: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, v);
  }
  return params.toString();
}

/**
 * Saved simulations. A link of the old form `/whatif?node=<id>` ("What if this
 * fails?" on a piece of equipment) opens a new simulation with that equipment
 * already taken out — the rest of its query goes along untouched.
 */
export default async function SimulationsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  if (query.node !== undefined) redirect(`/whatif/new?${queryString(query)}`);
  return <SimulationList />;
}
