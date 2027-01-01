import { Suspense } from 'react';
import type { Metadata } from 'next';
import WhatIf from '@/components/whatif/WhatIf';

export const metadata: Metadata = {
  title: 'Simulation — Digital Twin',
  description: 'Test a change or a failure on the model of the building before it happens.',
};

/** The run is read from the query string on the client, so the page itself can be prerendered. */
export default function WhatIfPage() {
  return (
    <Suspense fallback={<div className="flex h-full items-center justify-center text-gray-500">Loading…</div>}>
      <WhatIf />
    </Suspense>
  );
}
