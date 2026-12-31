/**
 * Early warnings as a service: the predictor run on the series the monitoring
 * service already holds. Advisory — it only ever calls `peek`, which never writes.
 */
import type { MonitoringService } from '@/lib/monitoring/serviceCore';
import type { SimulationState } from '@/lib/monitoring/types';
import { expectedSeries, predictBuilding } from './index';
import type { ExpectedSeriesResponse, PredictionsResponse } from './types';

export function createPredictionService(monitoring: Pick<MonitoringService, 'peek'>) {
  return {
    /** GET /api/predictions */
    async getPredictions(buildingId: string, simulation: SimulationState, now: number): Promise<PredictionsResponse | null> {
      const view = await monitoring.peek(buildingId, simulation, now);
      if (!view) return null;
      const { predictions, evaluated } = predictBuilding(view.building, view.series, { now, exclude: view.alertSensorIds });
      return { buildingId, generatedAt: new Date(now).toISOString(), predictions, evaluated, advisory: true };
    },

    /** GET /api/predictions/expected — `'sensor-not-found'` when the building has no such sensor. */
    async getExpected(
      buildingId: string,
      sensorId: string,
      from: number,
      to: number,
      intervalMs: number,
      simulation: SimulationState,
      now: number,
    ): Promise<ExpectedSeriesResponse | 'sensor-not-found' | null> {
      const view = await monitoring.peek(buildingId, simulation, now);
      if (!view) return null;
      const exclude = view.alertSensorIds;
      const predictions = exclude.has(sensorId) ? [] : predictBuilding(view.building, view.series, { now, exclude }).predictions;
      return expectedSeries(view.building, view.series, sensorId, from, to, intervalMs, predictions, now) ?? 'sensor-not-found';
    },
  };
}

export type PredictionService = ReturnType<typeof createPredictionService>;
