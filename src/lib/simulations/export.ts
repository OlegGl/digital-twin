/**
 * A stored run as a download: CSV (one line per stored row, baseline and
 * scenario side by side, under a comment block that says what it is) or the
 * whole run as JSON. Pure.
 */
import { unpackSeries } from './aggregate';
import type { RunResolution, SeriesSide, SimulationRun } from './types';

const RESOLUTION_WORDS: Record<RunResolution, string> = { '15min': '15 minutes', hour: '1 hour', day: '1 day (Seattle calendar days)' };

/** The columns of one side, in order: name, and how to read it from a row. */
function sideColumns(structureIds: string[]): Array<[name: string, read: (s: SeriesSide) => number]> {
  return [
    ['outdoor_f_mean', (s) => s.outdoorF.mean], ['outdoor_f_min', (s) => s.outdoorF.min], ['outdoor_f_max', (s) => s.outdoorF.max],
    ['loop_supply_f_mean', (s) => s.loopSupplyF.mean], ['loop_supply_f_min', (s) => s.loopSupplyF.min], ['loop_supply_f_max', (s) => s.loopSupplyF.max],
    ['loop_return_f_mean', (s) => s.loopReturnF],
    ['heating_kbtuh_mean', (s) => s.heatingKbtuH.mean], ['heating_kbtuh_peak', (s) => s.heatingKbtuH.peak],
    ['cooling_kbtuh_mean', (s) => s.coolingKbtuH.mean], ['cooling_kbtuh_peak', (s) => s.coolingKbtuH.peak],
    ['unmet_heating_kbtuh_mean', (s) => s.unmetHeatingKbtuH.mean], ['unmet_heating_kbtuh_peak', (s) => s.unmetHeatingKbtuH.peak], ['unmet_heating_kbtu_total', (s) => s.unmetHeatingKbtu],
    ['unmet_cooling_kbtuh_mean', (s) => s.unmetCoolingKbtuH.mean], ['unmet_cooling_kbtuh_peak', (s) => s.unmetCoolingKbtuH.peak], ['unmet_cooling_kbtu_total', (s) => s.unmetCoolingKbtu],
    ['boilers_firing_peak', (s) => s.boilersFiringPeak], ['boilers_available_min', (s) => s.boilersAvailableMin], ['boilers_needed_peak', (s) => s.boilersNeededPeak],
    ['heat_rejected_kbtuh_mean', (s) => s.heatRejectedKbtuH.mean], ['heat_rejected_kbtuh_peak', (s) => s.heatRejectedKbtuH.peak],
    ['heat_rejection_capacity_kbtuh_min', (s) => s.heatRejectionCapacityMinKbtuH], ['heat_rejection_needed_kbtuh_peak', (s) => s.heatRejectionNeededPeakKbtuH],
    ['electric_kw_mean', (s) => s.electricKw.mean], ['electric_kw_peak', (s) => s.electricKw.peak], ['electricity_kwh_total', (s) => s.electricityKwh],
    ['gas_therms_h_mean', (s) => s.gasThermsH.mean], ['gas_therms_h_peak', (s) => s.gasThermsH.peak], ['gas_therms_total', (s) => s.gasTherms],
    ...structureIds.map((id): [string, (s: SeriesSide) => number] => [`kw_${id}_mean`, (s) => s.structureKw[id] ?? 0]),
  ];
}

/** A comment line never breaks the block: line breaks in free text become spaces. */
const comment = (text: string) => `# ${text.replace(/[\r\n]+/g, ' ')}`;

export function runToCsv(run: SimulationRun): string {
  const { result, header } = run;
  const structureIds = result.structures.map((s) => s.id);
  const columns = sideColumns(structureIds);
  const lines: string[] = [
    comment(`Simulation: ${run.simulationName}`),
    comment(`Window: ${result.window.label} — ${header.windowFrom} to ${header.windowTo} (${result.window.hours} hours)`),
    comment(`Includes: ${result.items.length === 0 ? 'nothing' : result.items.map((i) => `${i.label}${i.when ? ` [${i.when}]` : ''}`).join('; ')}`),
    comment(`Resolution: one row per ${RESOLUTION_WORDS[result.resolution]}. ${result.resolutionNote}`),
    comment(`Run: ${header.startedAt} by ${header.ranBy}`),
    comment(`Weather: ${result.weather.detail} ${result.weather.scenarioDetail}`),
    comment('Every figure is modelled — not a measurement. Times are UTC (ISO 8601); a row starts at its time.'),
    comment('Units: °F, kBtu/h, kBtu, kW, kWh, therms/h, therms. "mean", "min", "max", "peak" and "total" are over the 15-minute model steps in the row.'),
    ['time', 'steps', 'weather_origin', ...columns.map(([name]) => `baseline_${name}`), ...columns.map(([name]) => `scenario_${name}`)].join(','),
  ];
  for (const row of unpackSeries(result.series)) {
    lines.push([
      new Date(row.t).toISOString(), row.steps, row.weatherOrigin,
      ...columns.map(([, read]) => read(row.baseline)),
      ...columns.map(([, read]) => read(row.scenario)),
    ].join(','));
  }
  return `${lines.join('\n')}\n`;
}

/** A file name that is safe everywhere: "simulation-cold-snap-2-boilers-out-2026-01-01T0900.csv". */
export function exportFileName(run: SimulationRun, extension: 'csv' | 'json'): string {
  const slug = run.simulationName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'simulation';
  const at = run.header.startedAt.slice(0, 16).replace(':', '');
  return `simulation-${slug}-${at}.${extension}`;
}
