'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { OriginIcon, OriginLegend } from '@/components/DataOrigin';
import { useSelectedBuildingId } from '@/lib/buildingStore';
import { useEquipment, useWhatIf, type EquipmentGroup } from '@/lib/whatif/client';
import {
  DESIGN_WEATHER, DESIGN_WEATHER_INFO, OCCUPANCY_GROUPS, WHATIF_PRESETS, normaliseChanges, queryToRun, removeChange, runToQuery,
  type DesignWeather, type OccupancyGroup, type WhatIfChanges,
} from '@/lib/whatif/changes';
import type { DependencyResult } from '@/lib/whatif/dependencies';
import type { FindingSeverity, WhatIfFinding, WhatIfResponse } from '@/lib/whatif/types';
import { SENSOR_LABELS, type SensorType } from '@/types';
import { WhatIfCharts, WhatIfSummary } from './WhatIfCharts';
import WhatIfCost from '@/components/costing/WhatIfCost';

const HORIZONS = [24, 48, 72, 168];
const OCCUPANCY_NAME: Record<OccupancyGroup, string> = { hotel: 'Hotel', homes: 'Homes', shops: 'Shops and grocery' };
const systemLabel = (type: string) => SENSOR_LABELS[type as SensorType] ?? type;
const shortName = (name: string) => name.split(' — ')[0];
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;

// ─── small controls ──────────────────────────────────────────────────────────

const FIELD = 'rounded-md border border-gray-700 bg-[#0a0a0f] px-2 text-sm text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';

function Row({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between gap-2 text-xs text-gray-400">
        <span>{label}</span>
        {value !== undefined && <span className="tabular-nums font-medium text-gray-100">{value}</span>}
      </span>
      {children}
    </label>
  );
}

function Slider({ label, value, min, max, step, format, onChange, testId }: {
  label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void; testId?: string;
}) {
  return (
    <Row label={label} value={format(value)}>
      <input
        type="range" min={min} max={max} step={step} value={value} data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-6 w-full accent-blue-500"
      />
    </Row>
  );
}

function Stepper({ label, value, min, max, format, onChange, testId }: {
  label: string; value: number; min: number; max: number; format: (v: number) => string; onChange: (v: number) => void; testId?: string;
}) {
  const button = 'flex h-9 w-9 items-center justify-center rounded-md border border-gray-700 text-base text-gray-200 hover:bg-white/5 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';
  return (
    <div className="flex items-center justify-between gap-2" data-testid={testId}>
      <span className="text-xs text-gray-400">{label}</span>
      <span className="flex items-center gap-2">
        <button type="button" className={button} aria-label={`${label}: one fewer`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>−</button>
        <span className="min-w-[4.5rem] text-center text-sm tabular-nums font-medium text-gray-100" aria-live="polite">{format(value)}</span>
        <button type="button" className={button} aria-label={`${label}: one more`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>+</button>
      </span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-gray-500">{title}</h3>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

// ─── controls ────────────────────────────────────────────────────────────────

interface ControlsProps {
  applied: WhatIfChanges;
  hours: number;
  nowMs: number | null;
  boilerCount: number;
  equipment: EquipmentGroup[];
  running: boolean;
  /** Below the desktop width the single controls fold away; the page remembers whether they are open. */
  showCustom: boolean;
  onShowCustom: (open: boolean) => void;
  onApply: (changes: WhatIfChanges, hours: number) => void;
}

/** Presets, the equipment picker and the single controls. Holds the draft; "Run" applies it. */
function Controls({ applied, hours, nowMs, boilerCount, equipment, running, showCustom, onShowCustom, onApply }: ControlsProps) {
  const [draft, setDraft] = useState<WhatIfChanges>(applied);
  const [draftHours, setDraftHours] = useState(hours);
  const set = (patch: Partial<WhatIfChanges>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = runToQuery({ changes: draft, hours: draftHours }) !== runToQuery({ changes: applied, hours });
  const appliedQuery = runToQuery({ changes: applied, hours });
  const node = equipment.flatMap((g) => g.nodes).find((n) => n.id === draft.equipmentOut?.nodeId) ?? null;
  const outageSet = !!(draft.boilersOut || (draft.heatRejectionPct ?? 100) < 100 || draft.equipmentOut);
  const occupancy = (g: OccupancyGroup) => draft.occupancyPct?.[g] ?? 100;

  return (
    <aside data-testid="whatif-controls" className="space-y-4 rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4 lg:max-h-[calc(100vh-56px-3rem)] lg:overflow-y-auto">
      <Section title="Try a case">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
          {WHATIF_PRESETS.map((preset) => {
            const active = nowMs !== null && runToQuery({ changes: preset.changes(nowMs), hours }) === appliedQuery;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`whatif-preset-${preset.id}`}
                aria-pressed={active}
                onClick={() => onApply(preset.changes(Date.now()), draftHours)}
                className={`min-h-[44px] rounded-md border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                  active ? 'border-blue-500/70 bg-blue-600/15' : 'border-gray-700 hover:bg-white/5'
                }`}
              >
                <span className="block text-sm font-medium text-gray-100">{preset.label}</span>
                <span className="block text-[11px] leading-snug text-gray-500">{preset.hint}</span>
              </button>
            );
          })}
        </div>
      </Section>

      <Section title="Take equipment out of service">
        <Row label="Equipment">
          <select
            data-testid="whatif-equipment"
            className={`${FIELD} h-10 w-full`}
            value={draft.equipmentOut?.nodeId ?? ''}
            onChange={(e) => {
              const next = normaliseChanges({ ...draft, equipmentOut: e.target.value ? { nodeId: e.target.value } : undefined });
              setDraft(next);
              onApply(next, draftHours);
            }}
          >
            <option value="">None</option>
            {equipment.map((group) => (
              <optgroup key={group.systemType} label={systemLabel(group.systemType)}>
                {group.nodes.map((n) => (
                  <option key={n.id} value={n.id}>{n.name}{n.modelKind ? ' · modelled' : ''}</option>
                ))}
              </optgroup>
            ))}
            {/* A linked node shows even before the list has loaded. */}
            {draft.equipmentOut && !node && <option value={draft.equipmentOut.nodeId}>{draft.equipmentOut.nodeId}</option>}
          </select>
        </Row>
        {node?.units && node.units.count > 1 && (
          <Row label="How much of it">
            <select
              data-testid="whatif-equipment-units"
              className={`${FIELD} h-10 w-full`}
              value={draft.equipmentOut?.units ?? node.units.count}
              onChange={(e) => {
                const units = Number(e.target.value);
                const next = normaliseChanges({ ...draft, equipmentOut: { nodeId: node.id, ...(units < node.units!.count ? { units } : {}) } });
                setDraft(next);
                onApply(next, draftHours);
              }}
            >
              {Array.from({ length: node.units.count }, (_, i) => i + 1).map((k) => (
                <option key={k} value={k}>
                  {k === node.units!.count ? `All ${k} ${node.units!.unitName}s` : `${k} of ${node.units!.count} ${node.units!.unitName}s`}
                  {k === 1 && node.units!.tags[0] ? ` (${node.units!.tags[0]})` : ''}
                </option>
              ))}
            </select>
          </Row>
        )}
      </Section>

      <button
        type="button"
        className="flex min-h-[44px] w-full items-center justify-between rounded-md border border-gray-700 px-3 text-sm text-gray-200 hover:bg-white/5 lg:hidden"
        aria-expanded={showCustom}
        onClick={() => onShowCustom(!showCustom)}
      >
        Change one thing at a time
        <span aria-hidden="true">{showCustom ? '−' : '+'}</span>
      </button>

      <div className={`space-y-4 ${showCustom ? '' : 'hidden lg:block'}`}>
        <Section title="Weather">
          <Row label="Outdoor temperature">
            <select
              data-testid="whatif-weather"
              className={`${FIELD} h-10 w-full`}
              value={draft.weather ?? ''}
              onChange={(e) => set({ weather: (e.target.value || undefined) as DesignWeather | undefined })}
            >
              <option value="">As observed and forecast</option>
              {DESIGN_WEATHER.map((w) => (
                <option key={w} value={w}>{DESIGN_WEATHER_INFO[w].label} — {DESIGN_WEATHER_INFO[w].lowF} to {DESIGN_WEATHER_INFO[w].highF} °F</option>
              ))}
            </select>
          </Row>
          <Slider
            testId="whatif-offset" label="Warmer or colder than that" min={-30} max={30} step={1}
            value={draft.outdoorOffsetF ?? 0} format={(v) => `${signed(v)} °F`} onChange={(v) => set({ outdoorOffsetF: v })}
          />
        </Section>

        <Section title="Plant">
          <Stepper
            testId="whatif-boilers" label="Boilers out of service" min={0} max={boilerCount}
            value={draft.boilersOut ?? 0} format={(v) => `${v} of ${boilerCount}`} onChange={(v) => set({ boilersOut: v })}
          />
          <Slider
            testId="whatif-rejection" label="Heat rejection in service" min={0} max={100} step={5}
            value={draft.heatRejectionPct ?? 100} format={(v) => `${v} %`} onChange={(v) => set({ heatRejectionPct: v })}
          />
          <label className={`flex items-center gap-2 text-xs ${outageSet ? 'text-gray-300' : 'text-gray-600'}`}>
            <input
              type="checkbox" data-testid="whatif-window" className="h-4 w-4 accent-blue-500" disabled={!outageSet}
              checked={!!draft.window && outageSet}
              onChange={(e) => set({ window: e.target.checked ? { startHours: 0, durationHours: Math.min(12, draftHours) } : undefined })}
            />
            Out of service only for a while
          </label>
          {draft.window && outageSet && (
            <>
              <Stepper
                label="Starts in" min={0} max={draftHours - 1} value={draft.window.startHours}
                format={(v) => (v === 0 ? 'now' : `${v} h`)} onChange={(v) => set({ window: { ...draft.window!, startHours: v } })}
              />
              <Stepper
                label="Lasts" min={1} max={draftHours} value={draft.window.durationHours}
                format={(v) => `${v} h`} onChange={(v) => set({ window: { ...draft.window!, durationHours: v } })}
              />
            </>
          )}
        </Section>

        <Section title="Garage">
          <Stepper
            testId="whatif-chargers" label="More DC fast chargers" min={0} max={30}
            value={draft.extraEvChargers ?? 0} format={(v) => `+${v}`} onChange={(v) => set({ extraEvChargers: v })}
          />
        </Section>

        <Section title="Use of the space (100 % = a typical day)">
          {OCCUPANCY_GROUPS.map((g) => (
            <Slider
              key={g} testId={`whatif-occupancy-${g}`} label={OCCUPANCY_NAME[g]} min={50} max={150} step={5}
              value={occupancy(g)} format={(v) => `${v} %`} onChange={(v) => set({ occupancyPct: { ...draft.occupancyPct, [g]: v } })}
            />
          ))}
        </Section>

        <Section title="Period">
          <Row label="Look ahead">
            <select data-testid="whatif-hours" className={`${FIELD} h-10 w-full`} value={draftHours} onChange={(e) => setDraftHours(Number(e.target.value))}>
              {[...new Set([...HORIZONS, draftHours])].sort((x, y) => x - y).map((h) => (
                <option key={h} value={h}>{h === 168 ? '7 days' : `${h} hours`}</option>
              ))}
            </select>
          </Row>
        </Section>
      </div>

      <div className="flex gap-2 bg-[#111118] lg:sticky lg:-bottom-4 lg:-mx-4 lg:-mb-4 lg:border-t lg:border-gray-800 lg:p-3">
        <button
          type="button"
          data-testid="whatif-run"
          data-dirty={dirty}
          disabled={running}
          onClick={() => onApply(draft, draftHours)}
          className={`min-h-[44px] flex-1 rounded-md px-4 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:opacity-60 ${
            dirty ? 'bg-blue-600 text-white hover:bg-blue-500' : 'border border-gray-700 text-gray-200 hover:bg-white/5'
          }`}
        >
          {running ? 'Running…' : dirty ? 'Run with these changes' : 'Run again'}
        </button>
        <button
          type="button"
          data-testid="whatif-reset"
          onClick={() => onApply({}, draftHours)}
          className="min-h-[44px] rounded-md border border-gray-700 px-3 text-sm text-gray-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          Reset
        </button>
      </div>
    </aside>
  );
}

// ─── findings ────────────────────────────────────────────────────────────────

type Tone = FindingSeverity | 'ok';

const TONE: Record<Tone, { label: string; text: string; border: string }> = {
  problem: { label: 'Problem', text: 'text-red-400', border: 'border-l-red-500' },
  watch: { label: 'Watch', text: 'text-amber-300', border: 'border-l-amber-400' },
  ok: { label: 'OK', text: 'text-green-400', border: 'border-l-green-500' },
  info: { label: 'Info', text: 'text-gray-400', border: 'border-l-gray-600' },
};

/** A different shape for each level, so the level never rests on colour alone. */
function ToneIcon({ tone }: { tone: Tone }) {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'h-4 w-4', 'aria-hidden': true } as const;
  if (tone === 'problem') return <svg {...common}><path d="M5.2 1.5h5.6l3.7 3.7v5.6l-3.7 3.7H5.2l-3.7-3.7V5.2z" /><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" /></svg>;
  if (tone === 'watch') return <svg {...common}><path d="M8 2l6.5 11.5h-13z" /><path d="M8 6.5v3.2M8 11.6v.1" /></svg>;
  if (tone === 'ok') return <svg {...common}><circle cx="8" cy="8" r="6.5" /><path d="M5 8.2l2.1 2.1L11 6" /></svg>;
  return <svg {...common}><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4M8 4.6v.1" /></svg>;
}

function Finding({ finding }: { finding: WhatIfFinding }) {
  const tone: Tone = finding.id === 'rides-through' ? 'ok' : finding.severity;
  const t = TONE[tone];
  return (
    <li
      data-testid="whatif-finding"
      data-severity={finding.severity}
      data-finding-id={finding.id}
      className={`rounded-md border border-l-4 border-gray-800 bg-[#111118] p-3 ${t.border}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className={`inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide ${t.text}`}>
          <ToneIcon tone={tone} />
          {t.label}
        </span>
        <span className="text-sm font-medium text-gray-100">{finding.title}</span>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-gray-400">{finding.detail}</p>
    </li>
  );
}

// ─── equipment: what depends on it ───────────────────────────────────────────

function Dependents({ dep }: { dep: DependencyResult }) {
  const hard = dep.dependents.filter((d) => d.dependency === 'hard');
  return (
    <section data-testid="whatif-dependents" data-node-id={dep.node.id} data-redundancy={dep.redundancy.kind} className="rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4">
      <h3 className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-medium text-gray-100">
        <OriginIcon origin="test" detail="the twin’s drawing of the systems: a demo-level sketch, not the building’s diagrams" />
        What depends on {dep.node.name}
        <span className="text-xs font-normal text-gray-500">— {dep.basis}</span>
      </h3>
      <p className="mt-0.5 text-[11px] text-gray-500">
        {systemLabel(dep.node.systemType)} · {dep.node.floorName ?? 'floor not drawn'}
        {dep.fedBy.length > 0 && <> · fed by {dep.fedBy.map((f) => f.name).join(', ')}</>}
      </p>

      <p data-testid="whatif-redundancy" className="mt-2 text-xs leading-relaxed text-gray-300">{dep.redundancy.note}</p>
      <p className="mt-1 text-xs leading-relaxed text-gray-400">{dep.modelNote}</p>

      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        {[
          ['Downstream', String(dep.dependents.length)],
          ['With no other feed', String(hard.length)],
          ['Floors touched', String(dep.floors.length)],
          [`${systemLabel(dep.node.systemType)} points there`, String(dep.sensors.length)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-md border border-gray-800 bg-[#0d0d14] p-2">
            <dt className="truncate text-[11px] text-gray-500" title={label}>{label}</dt>
            <dd className="text-sm font-semibold tabular-nums text-gray-100">{value}</dd>
          </div>
        ))}
      </dl>

      {dep.structures.length > 0 && (
        <p className="mt-2 text-xs text-gray-400">
          <span className="text-gray-500">Structures: </span>
          {dep.structures.map((s) => shortName(s.name)).join(', ')}
        </p>
      )}

      {dep.dependents.length > 0 && (
        <ul className="mt-2 divide-y divide-gray-800/70 border-t border-gray-800/70">
          {dep.dependents.map((d) => (
            <li key={d.id} data-testid="whatif-dependent" data-dependency={d.dependency} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1.5 text-xs">
              <span className="font-medium text-gray-200">{d.name}</span>
              <span className="text-gray-500">{d.floorName ?? ''}</span>
              <span className={`ml-auto text-right ${d.dependency === 'hard' ? 'font-medium text-gray-100' : 'text-gray-500'}`}>
                {d.dependency === 'hard' ? 'no other feed drawn' : `other feed: ${d.otherFeeds.join('; ')}`}
              </span>
            </li>
          ))}
        </ul>
      )}

      <details className="mt-2 text-xs">
        <summary className="flex min-h-[36px] cursor-pointer items-center text-gray-400 hover:text-gray-200">
          Points on those floors ({dep.sensors.length}) and what the drawing cannot tell
        </summary>
        {dep.sensors.length > 0 && (
          <ul className="mb-2 grid grid-cols-1 gap-x-4 gap-y-0.5 text-gray-400 sm:grid-cols-2">
            {dep.sensors.map((s) => <li key={s.id} className="truncate" title={`${s.name} — ${s.floorName}`}>{s.name} <span className="text-gray-600">· {s.floorName}</span></li>)}
          </ul>
        )}
        <ul className="list-disc space-y-0.5 pl-4 text-gray-500">
          {dep.limits.map((l) => <li key={l}>{l}</li>)}
        </ul>
      </details>
    </section>
  );
}

// ─── results ─────────────────────────────────────────────────────────────────

function Results({ result, stale, onRemove }: { result: WhatIfResponse; stale: boolean; onRemove: (key: WhatIfResponse['changeList'][number]['key']) => void }) {
  const flask = <OriginIcon origin="test" detail={result.outputDetail} />;
  const groups = [...new Set(result.assumptionsUsed.map((a) => a.group))];
  const weatherReal = result.weather.status !== 'generated';
  return (
    <div className={`min-w-0 space-y-4 transition-opacity ${stale ? 'opacity-60' : ''}`} aria-busy={stale}>
      <p data-testid="whatif-banner" className="flex items-start gap-2 rounded-lg border border-gray-800 bg-[#111118] px-3 py-2 text-xs leading-relaxed text-gray-300">
        <span className="mt-0.5">{flask}</span>
        <span>
          <strong className="font-semibold text-gray-100">A simulation of a hypothetical.</strong> Nothing here is measured, and running it changes neither the building nor its alerts.
        </span>
      </p>

      <div data-testid="whatif-changes" className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-gray-500">{result.changeList.length > 0 ? 'Against the baseline:' : `Baseline only — no changes. Next ${result.hours} h.`}</span>
        {result.changeList.map((chip) => (
          <span key={chip.key} data-testid="whatif-chip" data-change={chip.key} className="inline-flex items-center rounded-full border border-blue-500/40 bg-blue-600/10 pl-3 text-gray-100">
            {chip.label}
            <button
              type="button"
              aria-label={`Remove: ${chip.label}`}
              onClick={() => onRemove(chip.key)}
              className="ml-1 flex h-8 w-8 items-center justify-center rounded-full text-gray-400 hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              ✕
            </button>
          </span>
        ))}
        {result.changeList.length > 0 && <span className="text-gray-500">· next {result.hours} h</span>}
      </div>

      <section>
        <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">
          What would happen {flask}
          <span className="font-normal normal-case tracking-normal">· worst first · Seattle time</span>
        </h2>
        <ul data-testid="whatif-findings" data-count={result.findings.length} className="space-y-2">
          {result.findings.map((f) => <Finding key={f.id} finding={f} />)}
        </ul>
      </section>

      {result.dependencies && <Dependents dep={result.dependencies} />}

      <WhatIfSummary result={result} />
      <WhatIfCost result={result} />
      <WhatIfCharts result={result} />

      <p data-testid="whatif-inputs" className="flex items-start gap-1.5 text-[11px] leading-snug text-gray-500">
        <OriginIcon origin={weatherReal ? 'real' : 'test'} detail={weatherReal ? result.weather.source?.name ?? 'National Weather Service' : 'generated Seattle climate profile'} />
        <span>
          {result.weather.detail} {result.inputs.scenarioDetail} Sun and schedules of use are generated; every other figure on this page is {result.outputDetail}. Times are Seattle time.
        </span>
      </p>

      <details data-testid="whatif-assumptions" className="rounded-lg border border-gray-800 bg-[#111118] text-xs">
        <summary className="flex min-h-[44px] cursor-pointer items-center gap-1.5 px-3 text-gray-300 hover:text-white">
          <OriginIcon origin="test" detail="assumptions of the model and of this what-if, not measurements" />
          Assumptions behind these figures ({result.assumptionsUsed.length})
        </summary>
        <div className="max-h-96 overflow-y-auto border-t border-gray-800 px-3 pb-3">
          {groups.map((group) => (
            <div key={group}>
              <h4 className="mb-1 mt-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">{group}</h4>
              <ul>
                {result.assumptionsUsed.filter((a) => a.group === group).map((a) => (
                  <li key={a.key} className="flex flex-wrap items-baseline gap-x-2 border-b border-gray-800/70 py-1 last:border-0">
                    <span className="min-w-0 flex-1 basis-40 text-gray-300">{a.label}</span>
                    <span className="whitespace-nowrap tabular-nums font-medium text-gray-100">{a.value.toLocaleString()} <span className="font-normal text-gray-400">{a.unit}</span></span>
                    <span className="w-full text-[11px] text-gray-500 sm:w-72 sm:text-right">{a.basisLabel}{a.note ? ` · ${a.note}` : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

// ─── page ────────────────────────────────────────────────────────────────────

/** "What if" on the building: change something, run the model against its baseline, read the consequences. */
export default function WhatIf() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [buildingId] = useSelectedBuildingId();
  const [runId, setRunId] = useState(0);
  const [showCustom, setShowCustom] = useState(false);
  const query = searchParams.toString();
  const { changes, hours } = useMemo(() => queryToRun(new URLSearchParams(query)), [query]);
  const state = useWhatIf(buildingId, changes, hours, runId);
  const equipment = useEquipment(buildingId);
  const result = state.data;

  /** A run lives in the URL, so it can be linked and the browser's back button undoes it. */
  const apply = (next: WhatIfChanges, nextHours: number) => {
    const q = runToQuery({ changes: next, hours: nextHours });
    if (q === runToQuery({ changes, hours })) setRunId((n) => n + 1);
    else router.push(q ? `/whatif?${q}` : '/whatif', { scroll: false });
  };

  return (
    <div data-testid="whatif-page" data-loading={state.loading} className="mx-auto h-full max-w-7xl overflow-y-auto p-4 md:p-6" style={{ minHeight: 0 }}>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h1 className="text-lg font-semibold text-white">Simulation</h1>
        <p className="text-xs text-gray-500">Test a change or a failure on the model before it happens, and read what it would do.</p>
        <OriginLegend className="ml-auto" />
      </div>

      {!buildingId ? (
        <p className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-400">Select a building to run a simulation.</p>
      ) : state.unsupported ? (
        <p data-testid="whatif-unsupported" className="rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-400">
          Simulations need a behaviour model of the plant, and this building has none. Select 2200 Westlake to try one.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <div className="lg:sticky lg:top-0 lg:self-start">
            <Controls
              key={`${buildingId}|${query}`}
              applied={changes}
              hours={hours}
              nowMs={result?.nowMs ?? null}
              boilerCount={result?.plant.boilerCount ?? 8}
              equipment={equipment}
              running={state.loading}
              showCustom={showCustom}
              onShowCustom={setShowCustom}
              onApply={apply}
            />
          </div>
          <div className="min-w-0">
            {state.error && (
              <p data-testid="whatif-error" role="alert" className="mb-3 rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-xs text-orange-200">
                This run could not be worked out: {state.error}
              </p>
            )}
            {result ? (
              <Results result={result} stale={state.loading} onRemove={(key) => apply(removeChange(changes, key), hours)} />
            ) : !state.error ? (
              <p className="animate-pulse rounded-lg border border-gray-800 bg-[#111118] p-4 text-sm text-gray-500">Running the model…</p>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
