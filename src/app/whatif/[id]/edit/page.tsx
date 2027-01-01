import type { Metadata } from 'next';
import SimulationEditor from '@/components/simulations/editor/SimulationEditor';

export const metadata: Metadata = {
  title: 'Edit simulation — Digital Twin',
  description: 'Change a saved simulation: its window of time and what it includes.',
};

export default async function EditSimulationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SimulationEditor key={id} simulationId={id} startNodeId={null} />;
}
