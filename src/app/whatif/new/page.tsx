import type { Metadata } from 'next';
import SimulationEditor from '@/components/simulations/editor/SimulationEditor';

export const metadata: Metadata = {
  title: 'New simulation — Digital Twin',
  description: 'Set up a simulation: a window of time and what changes in it.',
};

/** `?node=<id>` starts with that piece of equipment already taken out of service. */
export default async function NewSimulationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { node } = await searchParams;
  const nodeId = Array.isArray(node) ? node[0] : node;
  return <SimulationEditor simulationId={null} startNodeId={nodeId || null} />;
}
