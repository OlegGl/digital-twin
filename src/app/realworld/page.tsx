'use client';

import { useSelectedBuildingId } from '@/lib/buildingStore';
import { useRealWorld } from '@/lib/realworld/client';
import { RealWorldSections } from '@/components/realworld/RealWorld';

export default function RealWorldPage() {
  const [buildingId] = useSelectedBuildingId();
  const { data, unsupported, error, loading } = useRealWorld(buildingId);

  return (
    <div className="mx-auto h-full max-w-7xl overflow-y-auto p-4 md:p-6" style={{ minHeight: 0 }} data-testid="realworld-page">
      <div className="mb-4">
        <h1 className="text-lg font-bold text-white">Real-world data{data ? ` — ${data.siteName}` : ''}</h1>
        <p className="mt-1 max-w-3xl text-xs leading-relaxed text-gray-400">
          Everything on this page is real and comes from public sources that need no access to the building.
          Sensor readings elsewhere in the twin are simulated: no feed from the building&apos;s own systems is connected.
        </p>
      </div>
      {unsupported ? (
        <p className="text-sm text-gray-400">No public data sources are set up for this building.</p>
      ) : data ? (
        <RealWorldSections data={data} />
      ) : loading ? (
        <p className="animate-pulse text-sm text-gray-500">Reading public sources…</p>
      ) : (
        <p className="text-sm text-gray-400">The real-world data could not be loaded ({error}).</p>
      )}
    </div>
  );
}
