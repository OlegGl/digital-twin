'use client';

import type { ReactNode } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import { exportUrl } from '@/lib/simulations/client';
import type {
  AppliedItem, EquipmentOutcome, SensorAlarm, SensorOutcome, SimulationFinding, SimulationResult, SimulationRun, UtilityOutcome,
} from '@/lib/simulations/types';
import { lengthInWords } from '@/lib/simulations/window';
import type { DependentNode } from '@/lib/whatif/dependencies';
import type { FindingSeverity } from '@/lib/whatif/types';
import { SENSOR_LABELS, type SensorType } from '@/types';
import { RESOLUTION_WORDS, SEVERITY_LABEL, momentWords, worstFirst } from './logic';

const CARD = 'rounded-lg border border-gray-800 bg-[#111118] p-3 sm:p-4';
const H2 = 'mb-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-semibold uppercase tracking-wider text-gray-500';
const systemLabel = (type: string) => SENSOR_LABELS[type as SensorType] ?? type;
const shortName = (name: string) => name.split(' — ')[0];
const int = (v: number) => Math.round(v).toLocaleString('en-US');
const signed = (v: number, digits = 0) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })}`;
const UTILITY_NAME: Record<UtilityOutcome['utility'], string> = { electricity: 'Electricity', gas: 'Gas', water: 'Water' };

/** The id of an item's row in "What each item did", so a finding can link to it. */
export const itemAnchor = (itemId: string) => `simres-item-${itemId}`;

const span = (from: number, to: number) => `${momentWords(from)} to ${momentWords(to)}`;

// ─── findings ────────────────────────────────────────────────────────────────

type Tone = FindingSeverity | 'ok';

const TONE: Record<Tone, { label: string; text: string; border: string }> = {
  problem: { label: SEVERITY_LABEL.problem, text: 'text-red-400', border: 'border-l-red-500' },
  watch: { label: SEVERITY_LABEL.watch, text: 'text-amber-300', border: 'border-l-amber-400' },
  ok: { label: 'OK', text: 'text-green-400', border: 'border-l-green-500' },
  info: { label: SEVERITY_LABEL.info, text: 'text-gray-400', border: 'border-l-gray-600' },
};

/** A different shape for each level, so the level never rests on colour alone. */
function ToneIcon({ tone }: { tone: Tone }) {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'h-4 w-4', 'aria-hidden': true } as const;
  if (tone === 'problem') return <svg {...common}><path d="M5.2 1.5h5.6l3.7 3.7v5.6l-3.7 3.7H5.2l-3.7-3.7V5.2z" /><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" /></svg>;
  if (tone === 'watch') return <svg {...common}><path d="M8 2l6.5 11.5h-13z" /><path d="M8 6.5v3.2M8 11.6v.1" /></svg>;
  if (tone === 'ok') return <svg {...common}><circle cx="8" cy="8" r="6.5" /><path d="M5 8.2l2.1 2.1L11 6" /></svg>;
  return <svg {...common}><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4M8 4.6v.1" /></svg>;
}

function Finding({ finding, items }: { finding: SimulationFinding; items: AppliedItem[] }) {
  const tone: Tone = finding.id === 'rides-through' ? 'ok' : finding.severity;
  const t = TONE[tone];
  const about = (finding.itemIds ?? []).map((id) => items.find((i) => i.itemId === id)).filter((i): i is AppliedItem => !!i);
  return (
    <li
      data-testid="simres-finding" data-severity={finding.severity} data-finding-id={finding.id}
      className={`rounded-md border border-l-4 border-gray-800 bg-[#111118] p-3 ${t.border}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span data-testid="simres-finding-level" className={`inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide ${t.text}`}>
          <ToneIcon tone={tone} />
          {t.label}
        </span>
        <span className="text-sm font-medium text-gray-100">{finding.title}</span>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-gray-400">{finding.detail}</p>
      {about.length > 0 && (
        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-gray-500">
          About:
          {about.map((item) => (
            <a
              key={item.itemId} href={`#${itemAnchor(item.itemId)}`} data-testid="simres-finding-item" data-item-id={item.itemId}
              className="inline-flex min-h-[24px] items-center rounded-full border border-gray-700 px-2 text-gray-200 hover:border-blue-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              {item.label}
            </a>
          ))}
        </p>
      )}
    </li>
  );
}

export function Findings({ result }: { result: SimulationResult }) {
  const findings = worstFirst(result.findings);
  return (
    <section>
      <h2 className={H2}>
        What would happen <OriginIcon origin="test" detail={result.outputDetail} />
        <span className="font-normal normal-case tracking-normal">· worst first · Seattle time</span>
      </h2>
      <ul data-testid="simres-findings" data-count={findings.length} className="space-y-2">
        {findings.map((f) => <Finding key={f.id} finding={f} items={result.items} />)}
      </ul>
    </section>
  );
}

// ─── summary tiles ───────────────────────────────────────────────────────────

function Tile({ label, value, sub, mark, testId }: { label: string; value: string; sub: string; mark: ReactNode; testId: string }) {
  return (
    <div data-testid={testId} className="min-w-0 rounded-lg border border-gray-800 bg-[#111118] p-3">
      <div className="mb-1 flex items-center gap-1.5">
        {mark}
        <span className="truncate text-xs font-medium text-gray-200" title={label}>{label}</span>
      </div>
      <div className="truncate text-sm font-semibold tabular-nums text-gray-100">{value}</div>
      <div className="truncate text-[11px] tabular-nums text-gray-500" title={sub}>{sub}</div>
    </div>
  );
}

/** The scenario's headline figures over the whole window, each with its difference from the baseline. */
export function Summary({ result }: { result: SimulationResult }) {
  const { baseline: b, scenario: s, delta, identical } = result.comparison;
  const flask = <OriginIcon origin="test" detail={result.outputDetail} />;
  const band = `${result.plant.loopLowF}–${result.plant.loopHighF} °F`;
  const length = lengthInWords(result.window.hours);
  const versus = (text: string) => (identical ? 'same as the baseline' : text);
  const hours = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return (
    <div data-testid="simres-summary" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Tile
        testId="simres-tile-peak" label="Peak electric demand" mark={flask} value={`${int(s.peakKw)} kW`}
        sub={versus(`${signed(delta.peakKw)} kW (${signed(delta.peakKwPct, 1)} %) vs ${int(b.peakKw)}`)}
      />
      <Tile
        testId="simres-tile-electricity" label={`Electricity over ${length}`} mark={flask} value={`${int(s.electricityKwh)} kWh`}
        sub={versus(`${signed(delta.electricityKwh)} (${signed(delta.electricityPct, 1)} %) vs ${int(b.electricityKwh)}`)}
      />
      <Tile
        testId="simres-tile-gas" label={`Gas over ${length}`} mark={flask} value={`${int(s.gasTherms)} therms`}
        sub={versus(`${signed(delta.gasTherms)} (${signed(delta.gasPct, 0)} %) vs ${int(b.gasTherms)}`)}
      />
      <Tile
        testId="simres-tile-loop-min" label="Loop, lowest" mark={flask} value={`${s.loopMinF.toFixed(1)} °F`}
        sub={versus(`${signed(delta.loopMinF, 1)} °F vs ${b.loopMinF.toFixed(1)}`)}
      />
      <Tile
        testId="simres-tile-loop-max" label="Loop, highest" mark={flask} value={`${s.loopMaxF.toFixed(1)} °F`}
        sub={versus(`${signed(delta.loopMaxF, 1)} °F vs ${b.loopMaxF.toFixed(1)}`)}
      />
      <Tile
        testId="simres-tile-band" label="Hours out of band" mark={flask} value={`${hours(s.hoursOutsideBand)} h`}
        sub={identical ? `same as the baseline · band ${band}` : `${signed(delta.hoursOutsideBand, 1)} h vs ${hours(b.hoursOutsideBand)} · band ${band}`}
      />
    </div>
  );
}

// ─── what each item did ──────────────────────────────────────────────────────

const MODEL_WORDS: Record<AppliedItem['model'], { label: string; hint: string; tone: string }> = {
  modelled: { label: 'The model followed it', hint: 'It changes the model run.', tone: 'border-sky-500/50 text-sky-200' },
  partly: { label: 'The model followed part of it', hint: 'Part of it changes the model run; the rest is stated as a limit.', tone: 'border-amber-400/50 text-amber-200' },
  'not-modelled': { label: 'Not in the model', hint: 'The behaviour model has no counterpart: only the drawing or the alarm rules answer.', tone: 'border-gray-600 text-gray-300' },
  'no-effect': { label: 'No effect', hint: 'It is set to what the baseline already has.', tone: 'border-gray-600 text-gray-400' },
};
const TYPE_WORD: Record<AppliedItem['type'], string> = { weather: 'Weather', equipment: 'Equipment', utility: 'Utility', sensor: 'Sensor', control: 'Control' };

export function Items({ result }: { result: SimulationResult }) {
  if (result.items.length === 0) {
    return (
      <section data-testid="simres-items" data-count={0} className={CARD}>
        <h2 className="text-sm font-medium text-gray-100">What each item did in this run</h2>
        <p className="mt-1 text-xs text-gray-400">This run included nothing: it is the baseline alone.</p>
      </section>
    );
  }
  return (
    <section data-testid="simres-items" data-count={result.items.length} className={CARD}>
      <h2 className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium text-gray-100">
        <OriginIcon origin="test" detail={result.outputDetail} />
        What each item did in this run
      </h2>
      <ul className="mt-2 divide-y divide-gray-800/70 border-t border-gray-800/70">
        {result.items.map((item) => {
          const m = MODEL_WORDS[item.model];
          const whole = item.from <= result.window.from && item.to >= result.window.to;
          return (
            <li key={item.itemId} id={itemAnchor(item.itemId)} data-testid="simres-item" data-item-id={item.itemId} data-type={item.type} data-model={item.model} className="scroll-mt-4 py-2 target:bg-white/[0.04]">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">{TYPE_WORD[item.type]}</span>
                <span className="text-sm font-medium text-gray-100">{item.label}</span>
                <span data-testid="simres-item-model" title={m.hint} className={`ml-auto rounded-full border px-2 py-0.5 text-[11px] ${m.tone}`}>{m.label}</span>
              </div>
              <p className="mt-0.5 text-[11px] text-gray-500">
                {whole ? 'The whole window' : `${item.when ? `${item.when} — ` : ''}${span(item.from, item.to)}`}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-gray-300">{item.effect}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ─── sensor alarms that would be raised ──────────────────────────────────────

const ALARM_LEVEL: Record<SensorAlarm['severity'], string> = { critical: 'Critical', warning: 'Warning', info: 'Info' };

export function Sensors({ result }: { result: SimulationResult }) {
  if (result.sensors.length === 0) return null;
  const total = result.sensors.reduce((n, s) => n + s.alarms.length, 0);
  return (
    <section data-testid="simres-sensors" data-alarms={total} className={CARD}>
      <h2 className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium text-gray-100">
        <OriginIcon origin="test" detail="what the monitoring rules would make of a reading this simulation assumes — not a reading of the building" />
        Alarms the monitoring rules would raise
      </h2>
      <p data-testid="simres-none-raised" className="mt-1 text-xs leading-relaxed text-gray-300">
        <strong className="font-semibold text-gray-100">None of these was actually raised.</strong>{' '}
        {total === 0 ? 'The rules would raise no alarm for the readings below, and' : `The rules would raise ${total} alarm${total === 1 ? '' : 's'} for the readings below, but`} a simulation creates no alert, no incident and no work order: the Alerts page is unchanged.
      </p>
      <ul className="mt-2 space-y-3">
        {result.sensors.map((s) => <SensorCard key={s.itemId} sensor={s} />)}
      </ul>
    </section>
  );
}

function SensorCard({ sensor: s }: { sensor: SensorOutcome }) {
  const reading = s.reading.kind === 'offline' ? 'not reporting' : `reading ${s.reading.value}${s.unit ? ` ${s.unit}` : ''}`;
  return (
    <li data-testid="simres-sensor" data-item-id={s.itemId} data-sensor-id={s.sensorId} data-alarms={s.alarms.length} className="rounded-md border border-gray-800 bg-[#0d0d14] p-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-sm font-medium text-gray-100">{s.sensorName}</span>
        <span className="text-xs text-gray-300">taken as {reading}</span>
        <span className="text-[11px] text-gray-500">· {systemLabel(s.sensorType)} · {s.floorName}{s.structureName && shortName(s.structureName) !== s.floorName ? `, ${shortName(s.structureName)}` : ''}</span>
      </div>
      <p className="mt-0.5 text-[11px] text-gray-500">
        {span(s.from, s.to)}{s.checkedTo < s.to ? ` — checked against the rules up to ${momentWords(s.checkedTo)}` : ''}
      </p>
      {s.alarms.length === 0 ? (
        <p data-testid="simres-sensor-quiet" className="mt-2 text-xs text-gray-300">No alarm would be raised.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {s.alarms.map((a) => (
            <li key={`${a.faultType}-${a.startedAt}`} data-testid="simres-alarm" data-severity={a.severity} data-fault-type={a.faultType} className="border-l-2 border-gray-600 pl-3">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="rounded border border-gray-600 px-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-200">Would be {ALARM_LEVEL[a.severity].toLowerCase()}</span>
                <span className="text-sm text-gray-100">{a.title}</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-gray-400">{a.summary}</p>
              <p className="mt-1 text-[11px] text-gray-500">
                Would be raised at {momentWords(Date.parse(a.detectedAt))}
                {a.clearedAt ? ` and cleared at ${momentWords(Date.parse(a.clearedAt))}` : ', and would still be present when the check ended'}
                {a.threshold ? ` · ${a.threshold.label}` : ''}
              </p>
              {a.evidence.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-gray-500">
                  {a.evidence.map((e) => <li key={e}>{e}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs leading-relaxed text-gray-400">{s.note}</p>
    </li>
  );
}

// ─── equipment and utilities: what depends on them ───────────────────────────

function DependentList({ dependents }: { dependents: DependentNode[] }) {
  if (dependents.length === 0) return null;
  return (
    <ul className="mt-2 divide-y divide-gray-800/70 border-t border-gray-800/70">
      {dependents.map((d) => (
        <li key={d.id} data-testid="simres-dependent" data-dependency={d.dependency} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1.5 text-xs">
          <span className="font-medium text-gray-200">{d.name}</span>
          <span className="text-gray-500">{d.floorName ?? ''}</span>
          <span className={`ml-auto text-right ${d.dependency === 'hard' ? 'font-medium text-gray-100' : 'text-gray-500'}`}>
            {d.dependency === 'hard' ? 'no other feed drawn' : `other feed: ${d.otherFeeds.join('; ')}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Counts({ cells }: { cells: Array<[label: string, value: string]> }) {
  return (
    <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
      {cells.map(([label, value]) => (
        <div key={label} className="rounded-md border border-gray-800 bg-[#0d0d14] p-2">
          <dt className="truncate text-[11px] text-gray-500" title={label}>{label}</dt>
          <dd className="text-sm font-semibold tabular-nums text-gray-100">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const DRAWING_MARK = <OriginIcon origin="test" detail="the twin’s drawing of the systems: a demo-level sketch, not the building’s diagrams" />;

function Equipment({ outcome, whole }: { outcome: EquipmentOutcome; whole: boolean }) {
  const dep = outcome.dependencies;
  const hard = dep.dependents.filter((d) => d.dependency === 'hard');
  return (
    <section data-testid="simres-equipment" data-item-id={outcome.itemId} data-node-id={dep.node.id} data-redundancy={dep.redundancy.kind} className={CARD}>
      <h3 className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-medium text-gray-100">
        {DRAWING_MARK}
        What depends on {dep.node.name}
        <span className="text-xs font-normal text-gray-500">— {dep.basis}</span>
      </h3>
      <p className="mt-0.5 text-[11px] text-gray-500">
        {systemLabel(dep.node.systemType)} · {dep.node.floorName ?? 'floor not drawn'}
        {dep.fedBy.length > 0 && <> · fed by {dep.fedBy.map((f) => f.name).join(', ')}</>}
        {' · out of service '}{whole ? 'for the whole window' : span(outcome.from, outcome.to)}
      </p>
      <p data-testid="simres-redundancy" className="mt-2 text-xs leading-relaxed text-gray-300">{dep.redundancy.note}</p>
      <p className="mt-1 text-xs leading-relaxed text-gray-400">{dep.modelNote}</p>
      <Counts cells={[
        ['Downstream', String(dep.dependents.length)],
        ['With no other feed', String(hard.length)],
        ['Floors touched', String(dep.floors.length)],
        [`${systemLabel(dep.node.systemType)} points there`, String(dep.sensors.length)],
      ]} />
      {dep.structures.length > 0 && (
        <p className="mt-2 text-xs text-gray-400"><span className="text-gray-500">Structures: </span>{dep.structures.map((s) => shortName(s.name)).join(', ')}</p>
      )}
      <DependentList dependents={dep.dependents} />
      <details className="mt-2 text-xs">
        <summary className="flex min-h-[36px] cursor-pointer items-center text-gray-400 hover:text-gray-200">
          Points on those floors ({dep.sensors.length}) and what the drawing cannot tell
        </summary>
        {dep.sensors.length > 0 && (
          <ul className="mb-2 grid grid-cols-1 gap-x-4 gap-y-0.5 text-gray-400 sm:grid-cols-2">
            {dep.sensors.map((s) => <li key={s.id} className="truncate" title={`${s.name} — ${s.floorName}`}>{s.name} <span className="text-gray-600">· {s.floorName}</span></li>)}
          </ul>
        )}
        <ul data-testid="simres-equipment-limits" className="list-disc space-y-0.5 pl-4 text-gray-500">
          {dep.limits.map((l) => <li key={l}>{l}</li>)}
        </ul>
      </details>
    </section>
  );
}

function UtilityCard({ outcome: u, whole }: { outcome: UtilityOutcome; whole: boolean }) {
  return (
    <section data-testid="simres-utility" data-item-id={u.itemId} data-utility={u.utility} className={CARD}>
      <h3 className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-medium text-gray-100">
        {DRAWING_MARK}
        What depends on the {UTILITY_NAME[u.utility].toLowerCase()} supply
        <span className="text-xs font-normal text-gray-500">— {u.basis}</span>
      </h3>
      <p className="mt-0.5 text-[11px] text-gray-500">
        {u.sources.length > 0 ? `Enters at ${u.sources.map((s) => s.name).join(', ')}` : 'The drawing does not show where it enters'}
        {' · lost '}{whole ? 'for the whole window' : span(u.from, u.to)}
      </p>
      <p className="mt-2 text-xs leading-relaxed text-gray-300">{u.modelEffect}</p>
      <Counts cells={[
        ['Downstream', String(u.dependents.length)],
        ['With no other feed', String(u.hardCount)],
        ['Floors touched', String(u.floors.length)],
        ['Structures touched', String(u.structures.length)],
      ]} />
      {u.structures.length > 0 && (
        <p className="mt-2 text-xs text-gray-400"><span className="text-gray-500">Structures: </span>{u.structures.map((s) => shortName(s.name)).join(', ')}</p>
      )}
      <DependentList dependents={u.dependents} />
      {u.limits.length > 0 && (
        <>
          <p className="mt-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">What this cannot tell</p>
          <ul data-testid="simres-utility-limits" className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-gray-400">
            {u.limits.map((l) => <li key={l}>{l}</li>)}
          </ul>
        </>
      )}
    </section>
  );
}

export function Dependents({ result }: { result: SimulationResult }) {
  if (result.equipment.length === 0 && result.utilities.length === 0) return null;
  const whole = (o: { from: number; to: number }) => o.from <= result.window.from && o.to >= result.window.to;
  return (
    <div data-testid="simres-dependents" className="space-y-3">
      {result.equipment.map((e) => <Equipment key={e.itemId} outcome={e} whole={whole(e)} />)}
      {result.utilities.map((u) => <UtilityCard key={u.itemId} outcome={u} whole={whole(u)} />)}
    </div>
  );
}

// ─── limits, weather, assumptions ────────────────────────────────────────────

export function Limits({ result }: { result: SimulationResult }) {
  if (result.limits.length === 0) return null;
  return (
    <section data-testid="simres-limits" data-count={result.limits.length} className={CARD}>
      <h2 className="text-sm font-medium text-gray-100">What this run could not follow</h2>
      <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-gray-300">
        {result.limits.map((l) => <li key={l}>{l}</li>)}
      </ul>
    </section>
  );
}

/** Which the baseline's outdoor temperature is — real, part real or generated — and what the scenario's weather is. */
export function WeatherLine({ result }: { result: SimulationResult }) {
  const w = result.weather;
  const real = w.status !== 'generated';
  return (
    <p data-testid="simres-weather" data-status={w.status} className="flex items-start gap-1.5 text-[11px] leading-snug text-gray-500">
      <span className="mt-px inline-flex gap-1">
        {real && <OriginIcon origin="real" detail={w.source?.name ?? 'National Weather Service'} />}
        {(w.status !== 'real' || w.scenarioChanged) && <OriginIcon origin="test" detail={w.scenarioChanged ? 'generated: a Seattle climate profile, and the scenario’s own weather' : 'generated Seattle climate profile where no real value exists'} />}
      </span>
      <span>
        {w.detail} {w.scenarioDetail}
        {w.error ? ` The weather source could not be read (${w.error}).` : ''} Sun and schedules of use are generated; every other figure on this page is {result.outputDetail}. Times are Seattle time.
      </span>
    </p>
  );
}

export function Assumptions({ result }: { result: SimulationResult }) {
  const groups = [...new Set(result.assumptionsUsed.map((a) => a.group))];
  return (
    <details data-testid="simres-assumptions" className="rounded-lg border border-gray-800 bg-[#111118] text-xs">
      <summary className="flex min-h-[44px] cursor-pointer items-center gap-1.5 px-3 text-gray-300 hover:text-white">
        <OriginIcon origin="test" detail="assumptions of the model and of this simulation, not measurements" />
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
  );
}

// ─── export ──────────────────────────────────────────────────────────────────

const DOWNLOAD = 'inline-flex min-h-[44px] items-center gap-2 rounded-md border border-gray-700 px-4 text-sm font-medium text-gray-100 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';

function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2v8M4.8 7.2L8 10.4l3.2-3.2M2.5 13.5h11" />
    </svg>
  );
}

export function Export({ run }: { run: SimulationRun }) {
  const rows = run.result.series.rows.toLocaleString('en-US');
  const each = RESOLUTION_WORDS[run.result.resolution].per;
  return (
    <section data-testid="simres-export" className={CARD}>
      <h2 className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium text-gray-100">
        <OriginIcon origin="test" detail={run.result.outputDetail} />
        Export this run
      </h2>
      <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2">
        <div>
          <a data-testid="simres-export-csv" href={exportUrl(run.simulationId, run.header.id, 'csv')} download className={DOWNLOAD}><DownloadIcon /> Download CSV</a>
          <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
            For a spreadsheet: the {rows} rows of the table above (one per {each}) with every measure, baseline and scenario side by side, under a few lines that say what the run was and that it is modelled.
          </p>
        </div>
        <div>
          <a data-testid="simres-export-json" href={exportUrl(run.simulationId, run.header.id, 'json')} download className={DOWNLOAD}><DownloadIcon /> Download JSON</a>
          <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
            For another program: the whole stored run — what it included, the findings, the comparison, the alarms and dependents, the assumptions and the rows.
          </p>
        </div>
      </div>
    </section>
  );
}
