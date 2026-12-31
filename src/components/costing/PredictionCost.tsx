'use client';

import { useMemo } from 'react';
import { useCostBook } from '@/lib/costing/client';
import { estimatePredictionCost } from '@/lib/costing/predictions';
import { useBuilding } from '@/lib/monitoring/client';
import type { Prediction } from '@/lib/predict/types';
import CostEstimate from './CostEstimate';

/**
 * The dollars of an early warning: the expected saving from acting now, with
 * "if ignored" against "act now" in the breakdown. Hidden without `financials.view`.
 */
export default function PredictionCost({ prediction, buildingId, now, className = '' }: {
  prediction: Prediction;
  buildingId: string | null | undefined;
  now: number;
  className?: string;
}) {
  const { book, allowed, canEdit } = useCostBook(buildingId);
  const building = useBuilding(allowed ? buildingId : null);
  const estimate = useMemo(
    () => (book && building ? estimatePredictionCost(prediction, { book, building, now }) : null),
    [book, building, prediction, now],
  );
  if (!allowed || !estimate) return null;
  return (
    <div data-testid="prediction-cost" data-sensor-id={prediction.sensorId} className={`mt-1 rounded-md border border-gray-800 bg-[#111118] px-3 py-1.5 ${className}`}>
      <CostEstimate estimate={estimate} canEdit={canEdit} />
    </div>
  );
}
