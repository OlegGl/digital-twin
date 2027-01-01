'use client';

/**
 * Turns the subject in the address into the relevant set: finds the alert,
 * early warning or incident behind it, then asks the pure core
 * (src/lib/faultFocus) what is relevant.
 */
import { useMemo } from 'react';
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { UseAlerts } from '@/lib/monitoring/client';
import type { Alert, Severity } from '@/lib/monitoring/types';
import type { PredictionsState } from '@/lib/predict/client';
import type { Prediction } from '@/lib/predict/types';
import { predictionParts } from '@/lib/predict/text';
import {
  computeFaultFocus,
  focusKey,
  incidentFocusInput,
  type FaultFocus,
  type FocusCost,
  type FocusFault,
  type FocusIncident,
  type FocusInput,
  type FocusSubject,
} from '@/lib/faultFocus';
import { useFocusContext } from './data';

export interface ResolvedFocus {
  subject: FocusSubject;
  key: string;
  /** null until the data the subject needs has arrived. */
  focus: FaultFocus | null;
  /** loading: still waiting; missing: the subject is not (or no longer) there; ready: `focus` is set and found. */
  state: 'loading' | 'ready' | 'missing';
  /** Why it is missing, in plain words. */
  message: string | null;
  alert: Alert | null;
  prediction: Prediction | null;
  incident: FocusIncident | null;
  incidentsAvailable: boolean;
  /** A cost estimate for the problem (null when there is none or the reader may not see money). */
  cost: FocusCost | null;
  severity: Severity | null;
}

const worst = (alerts: Alert[]): Alert | null =>
  alerts.find((a) => a.condition === 'active' && a.workflow !== 'resolved') ?? alerts.find((a) => a.workflow !== 'resolved') ?? alerts[0] ?? null;

export function useFaultFocus(
  subject: FocusSubject | null,
  building: BuildingConfig | null,
  alerts: UseAlerts,
  predictions: PredictionsState,
): ResolvedFocus | null {
  const data = alerts.data;
  // The work order moves slowly: look again every half minute, not with every alerts poll.
  const slowKey = data ? String(Math.floor(Date.parse(data.generatedAt) / 30_000)) : '';
  const buildingId = building?.id ?? null;
  const context = useFocusContext(
    {
      buildingId,
      alertId: subject?.kind === 'alert' ? subject.id : null,
      incidentId: subject?.kind === 'incident' ? subject.id : null,
      warningSensorId: subject?.kind === 'warning' ? subject.id : null,
    },
    slowKey,
  );

  // Stable while nothing relevant changes, so the scene is not rebuilt on every poll.
  const statusKey = data ? JSON.stringify(Object.entries(data.sensorStatus).sort()) : '';
  const offExpected = useMemo(() => (predictions.data?.predictions ?? []).map((p) => p.sensorId).sort(), [predictions.data]);
  const offKey = offExpected.join(',');
  const allAlerts = data?.alerts;

  const incident = context.incident;
  const incidentLoading = subject?.kind === 'incident' && context.loading;
  const incidentKey = incident ? `${incident.id}|${incident.sensorIds.join(',')}|${incident.equipmentIds.join(',')}|${incident.alertIds.join(',')}` : '';

  const resolved = useMemo((): Omit<ResolvedFocus, 'incident' | 'incidentsAvailable' | 'cost'> | null => {
    if (!subject) return null;
    const key = focusKey(subject);
    const base = { subject, key, alert: null, prediction: null, severity: null, message: null };
    if (!building) return { ...base, focus: null, state: 'loading' };
    const sensorStatus = statusKey ? (Object.fromEntries(JSON.parse(statusKey) as Array<[string, 'warning' | 'alert']>) as Record<string, 'warning' | 'alert'>) : undefined;
    const live: Pick<FocusInput, 'sensorStatus' | 'offExpectedSensorIds'> = { sensorStatus, offExpectedSensorIds: offKey ? offKey.split(',') : [] };
    const ready = (input: FocusInput, extra: Partial<ResolvedFocus>, missing: string) => {
      const focus = computeFaultFocus(building, input);
      return focus.found
        ? { ...base, ...extra, focus, state: 'ready' as const }
        : { ...base, ...extra, focus, state: 'missing' as const, message: missing };
    };
    const faultOfAlert = (a: Alert): FocusFault => ({ sensorId: a.sensorId, faultType: a.faultType, severity: a.severity, alertId: a.id });

    switch (subject.kind) {
      case 'alert': {
        if (!allAlerts) return { ...base, focus: null, state: 'loading' };
        const alert = allAlerts.find((a) => a.id === subject.id) ?? null;
        if (!alert) return { ...base, focus: null, state: 'missing', message: 'This alert is not in the list any more — it may belong to another building or an earlier simulator run.' };
        return ready({ subject, title: alert.title, faults: [faultOfAlert(alert)], ...live }, { alert, severity: alert.severity }, 'The point of this alert is not in this building.');
      }
      case 'warning': {
        const prediction = predictions.data?.predictions.find((p) => p.sensorId === subject.id) ?? null;
        const alert = worst((allAlerts ?? []).filter((a) => a.sensorId === subject.id && a.workflow !== 'resolved'));
        // The warning may be gone by now. It became an alarm: show the alarm. The point recovered: show the
        // point and what it hangs off — nothing is called a cause, nothing pulses, and the panel says so.
        const gone = !prediction && !!predictions.data;
        return ready(
          {
            subject: !gone ? subject : alert ? { kind: 'alert', id: alert.id } : { kind: 'point', id: subject.id },
            title: prediction ? `${prediction.sensorName} ${predictionParts(prediction).what}` : gone && alert ? alert.title : undefined,
            faults: [gone && alert ? faultOfAlert(alert) : { sensorId: subject.id }],
            ...live,
          },
          { prediction, alert, severity: alert?.severity ?? (gone ? null : 'info') },
          'There is no point with this id in this building.',
        );
      }
      case 'point': {
        const alert = worst((allAlerts ?? []).filter((a) => a.sensorId === subject.id && a.workflow !== 'resolved'));
        return ready(
          { subject, faults: [alert ? faultOfAlert(alert) : { sensorId: subject.id }], ...live },
          { alert, severity: alert?.severity ?? null },
          'There is no point with this id in this building.',
        );
      }
      case 'node':
        return ready({ subject, nodeIds: [subject.id], ...live }, {}, 'There is no equipment with this id in this building.');
      case 'incident': {
        if (incidentLoading) return { ...base, focus: null, state: 'loading' };
        if (!incident) return { ...base, focus: null, state: 'missing', message: 'This incident could not be loaded — it may be closed, or the incidents service is not available.' };
        const members = (allAlerts ?? []).filter((a) => incident.alertIds.includes(a.id));
        const alert = members.find((a) => a.id === incident.primaryAlertId) ?? worst(members);
        return ready({ subject, ...incidentFocusInput(incident, allAlerts ?? []), ...live }, { alert, severity: incident.severity }, 'Nothing this incident names is in this building.');
      }
    }
    // `incidentKey` stands for the incident's content: the object itself is new with every fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, building, allAlerts, predictions.data, statusKey, offKey, incidentLoading, incidentKey]);

  if (!resolved) return null;
  return {
    ...resolved,
    // An early warning has no incident of its own; an alert or incident carries the one the service found.
    incident: subject?.kind === 'warning' ? null : incident,
    incidentsAvailable: context.incidentsAvailable,
    cost: context.cost,
  };
}
