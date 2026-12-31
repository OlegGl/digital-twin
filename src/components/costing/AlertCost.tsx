'use client';

import { useMemo } from 'react';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { useCostBook } from '@/lib/costing/client';
import { estimateFaultCost } from '@/lib/costing/faults';
import type { Alert } from '@/lib/monitoring/types';
import CostEstimate from './CostEstimate';
import { formatCompactMoney } from './format';

/**
 * What a fault has cost so far and what every further hour and day adds.
 * Renders nothing for a user who may not see financial figures (the cost book
 * is not even requested), and nothing until the book has loaded.
 */
export default function AlertCost({ alert, building, now, readings = 'test' }: {
  alert: Alert;
  building: BuildingConfig | null;
  /** Evaluation time of the alerts shown (epoch ms). */
  now: number;
  /** Whether the alert's readings are real or generated test data. */
  readings?: 'real' | 'test';
}) {
  const { book, allowed, canEdit } = useCostBook(alert.buildingId);
  const estimate = useMemo(
    () => (book ? estimateFaultCost(alert, { book, building, now, readings }) : null),
    [book, alert, building, now, readings],
  );
  if (!allowed || !estimate) return null;
  return (
    <section data-testid="alert-cost" className="rounded-lg border border-gray-800 bg-[#111118] p-4">
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-gray-400">Cost — estimate</h3>
      <CostEstimate estimate={estimate} canEdit={canEdit} variant="block">
        {estimate.accruing && estimate.perHour && estimate.perDay ? (
          <p data-testid="alert-cost-rate" className="mt-2 text-xs leading-relaxed text-gray-300">
            While it continues: <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.perHour)}</span> more in the next hour,{' '}
            <span className="tabular-nums text-gray-100">{formatCompactMoney(estimate.perDay)}</span> more in the next day.
          </p>
        ) : (
          <p data-testid="alert-cost-rate" className="mt-2 text-xs text-gray-400">The fault has cleared: nothing more is accruing.</p>
        )}
      </CostEstimate>
      {book?.degraded && <p className="mt-2 text-[11px] text-gray-500">{book.degraded}</p>}
    </section>
  );
}
