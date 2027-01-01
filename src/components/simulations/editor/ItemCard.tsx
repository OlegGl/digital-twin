'use client';

/**
 * One item of the simulation in the list: what it is, its own fields, when it
 * applies, and — next to the field they name — the sentences that say what has
 * to be put right.
 */
import { useState, type ReactNode } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import type { ModelEquipmentKind } from '@/lib/whatif/dependencies';
import type { CatalogControl, SimulationCatalog } from '@/lib/simulations/types';
import { FIELD, ITEM_TYPE_LABEL, ItemTypeIcon } from '../shared';
import { controlStart, draftWhenLabel, trippedLimit, type DraftItem, type DraftWhen, type ItemSlot, type SpanUnit } from './draft';
import { placeLabel, systemLabel } from './search';
import type { CatalogIndex } from './sceneMarks';

// ─── small fields ────────────────────────────────────────────────────────────

/** A number a person can clear and retype: empty (or not a number) is `null`. */
export function NumberField({ value, onChange, min, max, step, invalid, testId, label, className = 'w-24' }: {
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  invalid?: boolean;
  testId?: string;
  label: string;
  className?: string;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const [last, setLast] = useState(value);
  // Follow a value set from outside (a limit clicked, another control chosen), but not the person's own typing.
  if (value !== last) {
    setLast(value);
    if (value === null ? text.trim() !== '' && Number.isFinite(Number(text)) : Number(text) !== value) setText(value === null ? '' : String(value));
  }
  return (
    <input
      type="number" inputMode="decimal" data-testid={testId} aria-label={label} aria-invalid={invalid || undefined}
      min={min} max={max} step={step ?? 'any'} value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = e.target.value.trim() === '' ? null : Number(e.target.value);
        const next = n !== null && Number.isFinite(n) ? n : null;
        setLast(next);
        onChange(next);
      }}
      className={`${FIELD} h-10 tabular-nums ${className}`}
    />
  );
}

/** The sentences under a field or a card. */
export function IssueList({ messages, testId = 'sim-item-issue' }: { messages: string[] | undefined; testId?: string }) {
  if (!messages || messages.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5">
      {messages.map((m) => (
        <li key={m} data-testid={testId} className="flex items-start gap-1.5 text-xs leading-snug text-orange-300">
          <span aria-hidden="true" className="mt-px font-bold">!</span>
          <span><span className="sr-only">To put right: </span>{m}</span>
        </li>
      ))}
    </ul>
  );
}

function Labelled({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs text-gray-400">{label}</div>
      {children}
      {hint && <div className="mt-1 text-[11px] leading-snug text-gray-500">{hint}</div>}
    </div>
  );
}

const MODEL_KIND: Record<ModelEquipmentKind, string> = {
  boilers: 'loop boilers',
  'heat-rejection': 'heat rejection (cooling towers)',
  'ev-chargers': 'EV fast chargers',
};

const COMBINE: Record<CatalogControl['combine'], string> = {
  add: 'Items for this control that overlap in time add up.',
  multiply: 'Items for this control that overlap in time multiply: two at 50 % leave 25 %.',
  last: 'Where two items for this control overlap in time, the later one in the list wins.',
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ─── when ────────────────────────────────────────────────────────────────────

function WhenFields({ when, onChange, invalid }: { when: DraftWhen; onChange: (when: DraftWhen) => void; invalid: boolean }) {
  const unitSelect = (value: SpanUnit, set: (u: SpanUnit) => void, label: string, testId: string) => (
    <select aria-label={label} data-testid={testId} value={value} onChange={(e) => set(e.target.value as SpanUnit)} className={`${FIELD} h-10`}>
      <option value="hours">hours</option>
      <option value="days">days</option>
    </select>
  );
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-400">When</span>
        <select
          data-testid="sim-item-when" aria-label="When this applies" value={when.kind} className={`${FIELD} h-10 min-w-0 flex-1`}
          onChange={(e) => {
            const kind = e.target.value as DraftWhen['kind'];
            onChange(kind === 'range' ? { kind, start: 0, startUnit: 'hours', duration: 12, durationUnit: 'hours' } : { kind });
          }}
        >
          <option value="whole">The whole simulation</option>
          <option value="range">Part of it…</option>
          <option value="tonight">The first night, 8 pm to 8 am</option>
        </select>
      </div>
      {when.kind === 'range' && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-400">
          <span>Starts after</span>
          <NumberField label="Starts after" testId="sim-item-when-start" value={when.start} min={0} invalid={invalid} className="w-20" onChange={(start) => onChange({ ...when, start })} />
          {unitSelect(when.startUnit, (startUnit) => onChange({ ...when, startUnit }), 'Unit of the start', 'sim-item-when-start-unit')}
          <span>and lasts</span>
          <NumberField label="Lasts" testId="sim-item-when-duration" value={when.duration} min={0} invalid={invalid} className="w-20" onChange={(duration) => onChange({ ...when, duration })} />
          {unitSelect(when.durationUnit, (durationUnit) => onChange({ ...when, durationUnit }), 'Unit of the duration', 'sim-item-when-duration-unit')}
        </div>
      )}
    </div>
  );
}

// ─── the card ────────────────────────────────────────────────────────────────

interface Props {
  item: DraftItem;
  catalog: SimulationCatalog;
  index: CatalogIndex;
  selected: boolean;
  /** Sentences to show, by the field they belong under. */
  issues: Partial<Record<ItemSlot, string[]>> | undefined;
  onChange: (item: DraftItem) => void;
  onRemove: () => void;
  /** The card was clicked or a field in it took the focus. */
  onSelect: () => void;
  /** "Show in 3D" was pressed. */
  onShow: () => void;
}

export default function ItemCard({ item, catalog, index, selected, issues, onChange, onRemove, onSelect, onShow }: Props) {
  const has = (slot: ItemSlot) => !!issues?.[slot]?.length;
  const invalid = !!issues && Object.values(issues).some((m) => m && m.length > 0);
  let title = '';
  let place = '';
  let body: ReactNode = null;
  let inScene = false;

  if (item.type === 'weather') {
    const design = catalog.designWeather.find((d) => d.id === item.design) ?? null;
    title = design ? design.label : item.offsetF ? 'Outdoor temperature shifted' : 'Weather';
    body = (
      <>
        <Labelled
          label="Design condition"
          hint={design && (
            <span className="inline-flex items-start gap-1">
              <OriginIcon origin="test" detail="a design condition the model assumes, not a forecast" />
              <span>{design.lowF}–{design.highF} °F: {design.detail}. It replaces the outdoor temperature while it applies.</span>
            </span>
          )}
        >
          <select
            data-testid="sim-field-design" aria-label="Design condition" aria-invalid={has('design') || undefined} className={`${FIELD} h-10 w-full`}
            value={item.design ?? ''} onChange={(e) => onChange({ ...item, design: (e.target.value || null) as typeof item.design })}
          >
            <option value="">None — the weather as it is</option>
            {catalog.designWeather.map((d) => <option key={d.id} value={d.id}>{d.label} ({d.lowF}–{d.highF} °F)</option>)}
          </select>
          <IssueList messages={issues?.design} />
        </Labelled>
        <Labelled label="Shift the outdoor temperature by" hint="From −40 to 40 °F; leave empty for no shift. Where two weather items overlap in time, the later one in the list wins.">
          <span className="flex items-center gap-2">
            <NumberField label="Outdoor temperature shift in °F" testId="sim-field-offsetF" value={item.offsetF} min={-40} max={40} step={1} invalid={has('offsetF')} onChange={(offsetF) => onChange({ ...item, offsetF })} />
            <span className="text-sm text-gray-400">°F</span>
          </span>
          <IssueList messages={issues?.offsetF} />
        </Labelled>
      </>
    );
  } else if (item.type === 'equipment') {
    const node = index.nodes.get(item.nodeId);
    inScene = !!node;
    title = node?.name ?? item.nodeId;
    place = node ? [systemLabel(node.systemType), placeLabel(node.structureName, node.floorName)].filter(Boolean).join(' · ') : 'Not in this building';
    const units = node?.units ?? null;
    body = node && (
      <>
        <p data-testid="sim-equipment-model" data-model={node.modelKind ?? 'drawing-only'} className="text-xs leading-snug text-gray-400">
          {node.modelKind
            ? <>The behaviour model follows it, as {MODEL_KIND[node.modelKind]}: the run works out what taking it out does, and lists what depends on it per the twin’s drawing.</>
            : <>The behaviour model has no counterpart for it. Only the twin’s drawing answers: the run lists what depends on it, and the model’s figures do not change.</>}
        </p>
        {(units || has('units')) && (
          <Labelled label="How many are out" hint={units && units.tags.length > 0 ? `This stands for ${units.tags.join(', ')}.` : undefined}>
            <select
              data-testid="sim-field-units" aria-label="How many are out" aria-invalid={has('units') || undefined} className={`${FIELD} h-10 w-full`}
              value={item.units ?? ''} onChange={(e) => onChange({ ...item, units: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">{units ? `All ${plural(units.count, units.unitName)}` : 'All of it'}</option>
              {units && Array.from({ length: units.count - 1 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} of {plural(units.count, units.unitName)}</option>)}
              {item.units !== null && (!units || item.units >= units.count) && <option value={item.units}>{item.units}</option>}
            </select>
            <IssueList messages={issues?.units} />
          </Labelled>
        )}
      </>
    );
  } else if (item.type === 'utility') {
    const utility = catalog.utilities.find((u) => u.utility === item.utility);
    inScene = (utility?.sources.length ?? 0) > 0;
    title = `${utility?.label ?? item.utility} supply lost`;
    body = (
      <Labelled
        label="Which supply"
        hint={utility && (
          <>
            {utility.modelEffect}
            {utility.sources.length > 0 && <> Per the twin’s drawing it enters the building at: {utility.sources.map((s) => s.name).join('; ')}.</>}
          </>
        )}
      >
        <select data-testid="sim-field-utility" aria-label="Which supply is lost" className={`${FIELD} h-10 w-full`} value={item.utility} onChange={(e) => onChange({ ...item, utility: e.target.value as typeof item.utility })}>
          {catalog.utilities.map((u) => <option key={u.utility} value={u.utility}>{u.label}</option>)}
        </select>
      </Labelled>
    );
  } else if (item.type === 'sensor') {
    const sensor = index.sensors.get(item.sensorId);
    inScene = !!sensor;
    title = sensor?.name ?? item.sensorId;
    place = sensor ? [systemLabel(sensor.type), placeLabel(sensor.structureName, sensor.floorName)].filter(Boolean).join(' · ') : 'Not in this building';
    const tripped = sensor && !item.offline && item.value !== null ? trippedLimit(item.value, sensor.alarmLimits) : null;
    body = sensor && (
      <>
        <fieldset>
          <legend className="mb-1 text-xs text-gray-400">What the sensor is taken to read</legend>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex min-h-[40px] items-center gap-2 text-sm text-gray-200">
              <input type="radio" data-testid="sim-field-reading-value" name={`reading-${item.id}`} checked={!item.offline} onChange={() => onChange({ ...item, offline: false })} className="accent-blue-500" />
              A value
            </label>
            <span className="flex items-center gap-2">
              <NumberField label={`What ${sensor.name} reads`} testId="sim-field-value" value={item.offline ? null : item.value} invalid={has('value')} onChange={(value) => onChange({ ...item, offline: false, value })} />
              <span className="text-sm text-gray-400">{sensor.unit}</span>
            </span>
            <label className="flex min-h-[40px] items-center gap-2 text-sm text-gray-200">
              <input type="radio" data-testid="sim-field-reading-offline" name={`reading-${item.id}`} checked={item.offline} onChange={() => onChange({ ...item, offline: true })} className="accent-blue-500" />
              Not reporting (offline)
            </label>
          </div>
          <IssueList messages={issues?.value} />
        </fieldset>
        <div data-testid="sim-sensor-limits" className="text-[11px] leading-snug text-gray-500">
          <div>It usually reads {sensor.min} to {sensor.max} {sensor.unit}.</div>
          {sensor.alarmLimits.length > 0 ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="text-gray-400">Alarm levels:</span>
              {sensor.alarmLimits.map((limit) => (
                <button
                  key={`${limit.severity}-${limit.direction}-${limit.value}`}
                  type="button" data-testid="sim-sensor-limit" data-severity={limit.severity}
                  title={`Set the reading to ${limit.value} ${sensor.unit}`}
                  onClick={() => onChange({ ...item, offline: false, value: limit.value })}
                  className="rounded border border-gray-700 px-1.5 py-0.5 text-gray-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  {limit.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="mt-1">No alarm is tied to a fixed level of this point; “not reporting” is watched.</div>
          )}
          {sensor.alarmNote && <div className="mt-1">{sensor.alarmNote}</div>}
          <div data-testid="sim-sensor-trip" data-tripped={tripped?.severity ?? (item.offline ? 'offline' : 'none')} className="mt-1 text-gray-300">
            {item.offline
              ? 'A point that stops reporting raises a “not reporting” alarm. The run says when.'
              : tripped
                ? `This is past “${tripped.label}”: expect a ${tripped.severity} alarm in the run.`
                : item.value !== null && sensor.alarmLimits.length > 0
                  ? 'This is inside every alarm level listed.'
                  : ''}
          </div>
          <div className="mt-1">Only this point changes: the plant and the other sensors do not react to it, and no alert is raised.</div>
        </div>
      </>
    );
  } else {
    const control = catalog.controls.find((c) => c.key === item.control);
    title = control?.label ?? item.control;
    const groups = [...new Set(catalog.controls.map((c) => c.group))];
    body = (
      <>
        <Labelled label="Control">
          <select
            data-testid="sim-field-control" aria-label="Which control" className={`${FIELD} h-10 w-full`} value={item.control}
            onChange={(e) => {
              const next = catalog.controls.find((c) => c.key === e.target.value);
              if (next) onChange({ ...item, control: next.key, value: controlStart(next) });
            }}
          >
            {groups.map((group) => (
              <optgroup key={group} label={group}>
                {catalog.controls.filter((c) => c.group === group).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </optgroup>
            ))}
          </select>
        </Labelled>
        {control && (
          <Labelled
            label="Set to"
            hint={
              <>
                {control.help} From {control.min} to {control.max} {control.unit}; the building has {control.default}. {COMBINE[control.combine]}
                {item.value === control.default && <span data-testid="sim-control-unchanged" className="mt-0.5 block text-amber-200/90">That is what the building already has: as it is, this item changes nothing.</span>}
              </>
            }
          >
            <span className="flex items-center gap-2">
              <NumberField label={control.label} testId="sim-field-value" value={item.value} min={control.min} max={control.max} step={control.step} invalid={has('value')} onChange={(value) => onChange({ ...item, value })} />
              <span className="text-sm text-gray-400">{control.unit}</span>
            </span>
            <IssueList messages={issues?.value} />
          </Labelled>
        )}
      </>
    );
  }

  return (
    <li
      data-testid="sim-item"
      data-item-id={item.id}
      data-type={item.type}
      data-selected={selected}
      data-invalid={invalid}
      data-node-id={item.type === 'equipment' ? item.nodeId : undefined}
      data-sensor-id={item.type === 'sensor' ? item.sensorId : undefined}
      onClick={onSelect}
      onFocusCapture={onSelect}
      className={`rounded-lg border bg-[#111118] p-3 ${selected ? 'border-white/70' : invalid ? 'border-orange-500/60' : 'border-gray-800'}`}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
            <ItemTypeIcon type={item.type} />
            {ITEM_TYPE_LABEL[item.type]}
          </div>
          <div data-testid="sim-item-title" className="mt-0.5 text-sm font-medium text-gray-100">{title}</div>
          {place && <div className="text-xs text-gray-500">{place}</div>}
        </div>
        {inScene && (
          <button
            type="button" data-testid="sim-item-show" onClick={(e) => { e.stopPropagation(); onShow(); }}
            className="min-h-[36px] rounded-md border border-gray-700 px-2 text-xs text-gray-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            Show in 3D
          </button>
        )}
        <button
          type="button" data-testid="sim-item-remove" aria-label={`Remove: ${ITEM_TYPE_LABEL[item.type]} — ${title}`} onClick={(e) => { e.stopPropagation(); onRemove(); }}
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md border border-gray-700 text-gray-400 hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          ✕
        </button>
      </div>

      <div className="mt-3 space-y-3">
        {body}
        <div>
          <WhenFields when={item.when} invalid={has('when')} onChange={(when) => onChange({ ...item, when } as DraftItem)} />
          {item.when.kind !== 'whole' && <div data-testid="sim-item-when-words" className="mt-1 text-[11px] text-gray-500">{draftWhenLabel(item.when)}. Counted from the start of the simulation.</div>}
          <IssueList messages={issues?.when} />
        </div>
        <IssueList messages={issues?.item} />
      </div>
    </li>
  );
}
