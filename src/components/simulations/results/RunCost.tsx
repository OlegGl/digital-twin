'use client';

import { useMemo } from 'react';
import CostEstimate from '@/components/costing/CostEstimate';
import { formatCompactMoney } from '@/components/costing/format';
import { useCostBook } from '@/lib/costing/client';
import { estimateWhatIfCost } from '@/lib/costing/whatif';
import { useBuilding } from '@/lib/monitoring/client';
import type { SimulationResult } from '@/lib/simulations/types';
import { lengthInWords } from '@/lib/simulations/window';

/**
 * The scenario in dollars against its baseline, at the cost book's tariffs —
 * the same estimate the what-if page shows, over the run's own window.
 * Worked out in the browser from the run on the page: it asks for nothing but
 * the cost book (a GET). Hidden without `financials.view`.
 */
export default function RunCost({ result }: { result: SimulationResult }) {
  const { book, allowed, canEdit } = useCostBook(result.buildingId);
  const building = useBuilding(allowed ? result.buildingId : null);
  const estimate = useMemo(
    () => (book ? estimateWhatIfCost({ comparison: result.comparison, hours: result.window.hours, structures: result.structures }, { book, building }) : null),
    [book, building, result],
  );
  if (!allowed || !estimate) return null;
  const length = lengthInWords(result.window.hours);
  return (
    <section data-testid="simres-cost" className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-500">What it would cost — estimate</h2>
      <CostEstimate estimate={estimate} label={`Cost of the scenario against the baseline, over ${length}`} canEdit={canEdit} variant="block">
        {estimate.baselineCost && estimate.scenarioCost && (
          <p className="mt-2 text-xs leading-relaxed text-gray-300">
            Energy over {length}: baseline <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.baselineCost)}</span>
            {!result.comparison.identical && (
              <>, scenario <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.scenarioCost)}</span></>
            )}
            . A negative figure means the scenario costs less.
          </p>
        )}
      </CostEstimate>
    </section>
  );
}
