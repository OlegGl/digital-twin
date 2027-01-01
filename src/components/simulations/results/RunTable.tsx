'use client';

import { Fragment, useMemo, useState } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import type { SeriesRow, SimulationResult } from '@/lib/simulations/types';
import { RESOLUTION_WORDS, cellDiffers, figure, initialMeasureIds, measuresFor, pageOf, pageWith, rowTimeWords, tableRows, type Measure } from './logic';

const PAGE_SIZES = [25, 50, 100];
const BUTTON = 'inline-flex min-h-[36px] items-center rounded-md border border-gray-700 px-3 text-xs font-medium text-gray-200 hover:bg-white/5 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';
const ORIGIN_WORD: Record<SeriesRow['weatherOrigin'], string> = { real: 'observed', forecast: 'forecast', generated: 'generated', mixed: 'part generated' };

/**
 * The stored rows of a run as a table: the time, then baseline and scenario
 * side by side for the measures chosen. A page at a time, so a run of 2,200
 * rows stays quick; rows in which the two sides differ are marked and can be
 * shown alone.
 */
export default function RunTable({ result, rows }: { result: SimulationResult; rows: SeriesRow[] }) {
  const measures = useMemo(() => measuresFor(result.resolution, result.structures), [result.resolution, result.structures]);
  const [chosen, setChosen] = useState<string[]>(() => initialMeasureIds(measures));
  const [onlyDiffering, setOnlyDiffering] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);

  const shown = measures.filter((m) => chosen.includes(m.id));
  const table = useMemo(() => tableRows(rows, measures, onlyDiffering), [rows, measures, onlyDiffering]);
  const view = pageOf(table.rows, page, size);
  const words = RESOLUTION_WORDS[result.resolution];
  const groups = [...new Set(measures.map((m) => m.group))];
  // A window's last instant is simulated too, so an hourly or daily run ends in a row of a single step.
  const lastSteps = rows.length > 1 ? rows[rows.length - 1].steps : 0;
  const closing = result.resolution !== '15min' && lastSteps > 0 && lastSteps < rows[0].steps;
  const firstDiffering = table.rows.findIndex((r) => r.differs);
  const toggle = (m: Measure) => setChosen((ids) => (ids.includes(m.id) ? ids.filter((id) => id !== m.id) : [...ids, m.id]));
  const heading = (m: Measure) => `${m.label}${m.unit ? `, ${m.unit}` : ''}`;
  // What a figure is within a row of more than one step, unless its heading already says it.
  const kindNote = (m: Measure) => (result.resolution === '15min' || /lowest|highest|peak|total/.test(m.label) ? '' : m.kind === 'highest' ? words.peak : m.kind);

  return (
    <section data-testid="simres-data" data-rows={rows.length} data-differing={table.differing} className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4">
      <h2 className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-medium text-gray-100">
        <OriginIcon origin="test" detail={result.outputDetail} />
        The data of this run
        <span className="text-xs font-normal text-gray-500">— {rows.length.toLocaleString('en-US')} rows, one per {words.per}</span>
      </h2>
      <p data-testid="simres-resolution" data-resolution={result.resolution} className="mt-1 text-xs leading-relaxed text-gray-400">
        {words.each} {result.resolutionNote}{closing ? ` The last row is the closing moment of the window: ${lastSteps} step${lastSteps === 1 ? '' : 's'} only.` : ''} Times are Seattle time; a row starts at its time. Baseline and scenario are side by side; a figure the scenario changes is brighter.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-300">
        <label className="inline-flex min-h-[36px] items-center gap-2">
          <input
            type="checkbox" data-testid="simres-only-differing" className="h-4 w-4 accent-blue-500" checked={onlyDiffering}
            onChange={(e) => { setOnlyDiffering(e.target.checked); setPage(1); }}
          />
          Only rows that differ
          <span className="text-gray-500">in any measure, shown or not</span>
          <span data-testid="simres-differing-count" className="tabular-nums text-gray-500">({table.differing.toLocaleString('en-US')} of {rows.length.toLocaleString('en-US')})</span>
        </label>
        {!onlyDiffering && firstDiffering >= 0 && (
          <button type="button" data-testid="simres-first-differing" className={BUTTON} onClick={() => setPage(pageWith(firstDiffering, size))}>
            Go to the first row that differs
          </button>
        )}
        <label className="ml-auto inline-flex items-center gap-2 text-gray-400">
          Rows a page
          <select
            data-testid="simres-page-size" value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}
            className="h-9 rounded-md border border-gray-700 bg-[#0a0a0f] px-2 text-sm text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>

      <details data-testid="simres-measures" className="mt-2 rounded-md border border-gray-800 text-xs">
        <summary className="flex min-h-[40px] cursor-pointer items-center px-3 text-gray-300 hover:text-white">
          Choose what is shown ({shown.length} of {measures.length} measures)
        </summary>
        <div className="grid grid-cols-1 gap-x-6 gap-y-3 border-t border-gray-800 p-3 sm:grid-cols-2 lg:grid-cols-3">
          {groups.map((group) => (
            <fieldset key={group}>
              <legend className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">{group}</legend>
              {measures.filter((m) => m.group === group).map((m) => (
                <label key={m.id} className="flex min-h-[28px] items-center gap-2 text-gray-300">
                  <input type="checkbox" data-testid={`simres-measure-${m.id}`} className="h-4 w-4 accent-blue-500" checked={chosen.includes(m.id)} onChange={() => toggle(m)} />
                  {heading(m)}
                </label>
              ))}
            </fieldset>
          ))}
          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-3">
            <button type="button" data-testid="simres-measures-all" className={BUTTON} onClick={() => setChosen(measures.map((m) => m.id))}>Show all</button>
            <button type="button" data-testid="simres-measures-reset" className={BUTTON} onClick={() => setChosen(initialMeasureIds(measures))}>Back to the usual ones</button>
          </div>
        </div>
      </details>

      <div className="mt-3 overflow-x-auto rounded-md border border-gray-800">
        <table data-testid="simres-table" data-page={view.page} data-pages={view.pages} className="w-full border-collapse text-xs tabular-nums">
          <caption className="sr-only">Stored rows of the run: baseline and scenario for each measure, {words.row} a row</caption>
          <thead className="bg-[#0d0d14] text-gray-400">
            <tr>
              <th scope="col" rowSpan={2} className="sticky left-0 z-10 whitespace-nowrap border-b border-gray-800 bg-[#0d0d14] px-3 py-2 text-left font-medium">Time (Seattle)</th>
              <th scope="col" rowSpan={2} className="whitespace-nowrap border-b border-gray-800 px-3 py-2 text-left font-medium">Weather is</th>
              {shown.map((m) => (
                <th key={m.id} scope="colgroup" colSpan={2} data-testid="simres-column" data-measure={m.id} className="whitespace-nowrap border-b border-l border-gray-800 px-3 pt-2 text-center font-medium text-gray-200">
                  {heading(m)}
                  {kindNote(m) && <span className="ml-1 font-normal text-gray-500">({kindNote(m)})</span>}
                </th>
              ))}
            </tr>
            <tr>
              {shown.map((m) => (
                <Fragment key={m.id}>
                  <th scope="col" className="border-b border-l border-gray-800 px-3 pb-2 text-right font-normal">baseline</th>
                  <th scope="col" className="border-b border-gray-800 px-3 pb-2 text-right font-normal">scenario</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.items.map(({ index, row, differs }) => (
              <tr key={row.t} data-testid="simres-row" data-index={index} data-differs={differs} className="border-b border-gray-800/60 last:border-0 hover:bg-white/[0.03]">
                <th scope="row" className="sticky left-0 whitespace-nowrap bg-[#111118] px-3 py-1.5 text-left font-normal text-gray-200">
                  <span aria-hidden="true" className={`mr-2 inline-block h-1.5 w-1.5 rounded-full align-middle ${differs ? 'bg-sky-400' : 'bg-transparent'}`} />
                  {rowTimeWords(row.t, result.resolution)}
                  {differs && <span className="sr-only"> (differs)</span>}
                </th>
                <td className="whitespace-nowrap px-3 py-1.5 text-gray-500">{ORIGIN_WORD[row.weatherOrigin]}</td>
                {shown.map((m) => {
                  const changed = cellDiffers(row, m);
                  return (
                    <Fragment key={m.id}>
                      <td className="border-l border-gray-800/60 px-3 py-1.5 text-right text-gray-400">{figure(m.read(row.baseline), m.digits)}</td>
                      <td data-changed={changed} className={`px-3 py-1.5 text-right ${changed ? 'font-semibold text-white' : 'text-gray-400'}`}>{figure(m.read(row.scenario), m.digits)}</td>
                    </Fragment>
                  );
                })}
              </tr>
            ))}
            {view.items.length === 0 && (
              <tr>
                <td data-testid="simres-table-empty" colSpan={2 + shown.length * 2} className="px-3 py-6 text-center text-gray-500">
                  {onlyDiffering ? 'No row differs: the scenario equals the baseline at every step.' : 'This run stored no rows.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <nav aria-label="Pages of the data table" className="mt-3 flex flex-wrap items-center gap-2 text-xs text-gray-400">
        <button type="button" data-testid="simres-page-first" className={BUTTON} disabled={view.page <= 1} onClick={() => setPage(1)}>First</button>
        <button type="button" data-testid="simres-page-prev" className={BUTTON} disabled={view.page <= 1} onClick={() => setPage(view.page - 1)}>Previous</button>
        <span data-testid="simres-page-info" aria-live="polite" className="px-1 tabular-nums">
          Rows {view.first.toLocaleString('en-US')}–{view.last.toLocaleString('en-US')} of {view.total.toLocaleString('en-US')} · page {view.page} of {view.pages}
        </span>
        <button type="button" data-testid="simres-page-next" className={BUTTON} disabled={view.page >= view.pages} onClick={() => setPage(view.page + 1)}>Next</button>
        <button type="button" data-testid="simres-page-last" className={BUTTON} disabled={view.page >= view.pages} onClick={() => setPage(view.pages)}>Last</button>
      </nav>
    </section>
  );
}
