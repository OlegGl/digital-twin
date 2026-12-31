'use client';

import { useMemo } from 'react';
import { useCostBook } from '@/lib/costing/client';
import { estimateWhatIfCost } from '@/lib/costing/whatif';
import { useBuilding } from '@/lib/monitoring/client';
import type { WhatIfResponse } from '@/lib/whatif/types';
import CostEstimate from './CostEstimate';
import { formatCompactMoney } from './format';

/**
 * The scenario in dollars against its baseline, at the cost book's tariffs.
 * Computed in the browser from the run already on the page: it asks for
 * nothing but the cost book (a GET). Hidden without `financials.view`.
 */
export default function WhatIfCost({ result }: { result: WhatIfResponse }) {
  const { book, allowed, canEdit } = useCostBook(result.buildingId);
  const building = useBuilding(allowed ? result.buildingId : null);
  const estimate = useMemo(() => (book ? estimateWhatIfCost(result, { book, building }) : null), [book, building, result]);
  if (!allowed || !estimate) return null;
  return (
    <section data-testid="whatif-cost" className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-500">What it would cost — estimate</h2>
      <CostEstimate estimate={estimate} canEdit={canEdit} variant="block">
        {estimate.baselineCost && estimate.scenarioCost && (
          <p className="mt-2 text-xs leading-relaxed text-gray-300">
            Energy over {result.hours} h: baseline <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.baselineCost)}</span>
            {result.changeList.length > 0 && (
              <>, scenario <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.scenarioCost)}</span></>
            )}
            . A negative figure means the scenario costs less.
          </p>
        )}
      </CostEstimate>
    </section>
  );
}
