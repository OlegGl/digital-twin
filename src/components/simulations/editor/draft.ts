/**
 * The simulation as it is being edited. A field a person is still typing in
 * can be empty, so the draft keeps numbers as `number | null` and spans in the
 * unit they were typed in; `draftPayload` turns it into what the API takes,
 * and `draftIssues` says — in the same sentences the server uses — what has to
 * be put right, next to which item and field. Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import type { DesignWeather } from '@/lib/whatif/changes';
import {
  SimulationUpdateSchema,
  type CatalogControl, type CatalogSensor, type ControlKey, type ItemType, type ItemWindow, type RunResolution, type Simulation,
  type SimulationCatalog, type SimulationIssue, type SimulationItem, type SimulationUpdate, type Utility, type WindowUnit,
} from '@/lib/simulations/types';
import { WHOLE_NUMBER_CONTROLS, controlLabel } from '@/lib/simulations/controls';
import { UTILITY_LABEL } from '@/lib/simulations/describe';
import { simulationIssues } from '@/lib/simulations/validate';
import { WindowError, dateInWords, lengthInWords, resolutionFor, resolveWindow, seattleDateClock, whenLabel } from '@/lib/simulations/window';

export type SpanUnit = 'hours' | 'days';

/** When an item applies: the whole window, the first night, or a part typed as "starts after … lasts …". */
export type DraftWhen =
  | { kind: 'whole' }
  | { kind: 'tonight' }
  | { kind: 'range'; start: number | null; startUnit: SpanUnit; duration: number | null; durationUnit: SpanUnit };

interface Base {
  id: string;
  when: DraftWhen;
}
export type DraftWeather = Base & { type: 'weather'; design: DesignWeather | null; offsetF: number | null };
/** `units: null` — all the units the node stands for. */
export type DraftEquipment = Base & { type: 'equipment'; nodeId: string; units: number | null };
export type DraftUtility = Base & { type: 'utility'; utility: Utility };
export type DraftSensor = Base & { type: 'sensor'; sensorId: string; offline: boolean; value: number | null };
export type DraftControl = Base & { type: 'control'; control: ControlKey; value: number | null };
export type DraftItem = DraftWeather | DraftEquipment | DraftUtility | DraftSensor | DraftControl;

export interface Draft {
  name: string;
  description: string;
  start: 'now' | 'date';
  /** 'YYYY-MM-DD'; kept while the start is "now" so switching back does not lose it. */
  date: string;
  lengthValue: number | null;
  lengthUnit: WindowUnit;
  items: DraftItem[];
}

export const DEFAULT_LENGTH = { value: 48, unit: 'hours' as WindowUnit };

/** Today's date on Seattle's calendar, as the date field wants it. */
export function seattleToday(nowMs: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
}

export function emptyDraft(nowMs: number): Draft {
  return { name: '', description: '', start: 'now', date: seattleToday(nowMs), lengthValue: DEFAULT_LENGTH.value, lengthUnit: DEFAULT_LENGTH.unit, items: [] };
}

/** Hours as a person would type them: whole days from two days on, hours otherwise. */
function spanOf(hours: number): { value: number; unit: SpanUnit } {
  return hours >= 48 && hours % 24 === 0 ? { value: hours / 24, unit: 'days' } : { value: hours, unit: 'hours' };
}
const hoursOf = (value: number, unit: SpanUnit) => (unit === 'days' ? value * 24 : value);

function draftWhen(when: ItemWindow | undefined): DraftWhen {
  if (!when) return { kind: 'whole' };
  if (when.kind === 'tonight') return { kind: 'tonight' };
  const start = spanOf(when.startHours);
  const duration = spanOf(when.durationHours);
  return { kind: 'range', start: start.value, startUnit: start.unit, duration: duration.value, durationUnit: duration.unit };
}

function draftItem(item: SimulationItem): DraftItem {
  const base = { id: item.id, when: draftWhen(item.when) };
  switch (item.type) {
    case 'weather': return { ...base, type: 'weather', design: item.design ?? null, offsetF: item.offsetF ?? null };
    case 'equipment': return { ...base, type: 'equipment', nodeId: item.nodeId, units: item.units ?? null };
    case 'utility': return { ...base, type: 'utility', utility: item.utility };
    case 'sensor': return { ...base, type: 'sensor', sensorId: item.sensorId, offline: item.reading.kind === 'offline', value: item.reading.kind === 'value' ? item.reading.value : null };
    case 'control': return { ...base, type: 'control', control: item.control, value: item.value };
  }
}

/** A saved simulation as a draft. */
export function draftOf(simulation: Pick<Simulation, 'name' | 'description' | 'window' | 'items'>, nowMs: number): Draft {
  const { start, length } = simulation.window;
  return {
    name: simulation.name,
    description: simulation.description,
    start: start.kind,
    date: start.kind === 'date' ? start.date : seattleToday(nowMs),
    lengthValue: length.value,
    lengthUnit: length.unit,
    items: simulation.items.map(draftItem),
  };
}

// ─── adding items ────────────────────────────────────────────────────────────

/** An id no other item has: "equipment-1", "equipment-2", … */
export function newItemId(type: ItemType, items: Array<{ id: string }>): string {
  const taken = new Set(items.map((i) => i.id));
  for (let n = 1; ; n++) {
    const id = `${type}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** Where a new control item starts: one step in for the counters (0 would change nothing), else what the building has. */
export function controlStart(control: CatalogControl): number {
  return control.combine === 'add' ? Math.min(control.max, control.default + control.step) : control.default;
}

/** Where a new sensor item starts: the middle of the range the point usually reads in. */
export function sensorStart(sensor: Pick<CatalogSensor, 'min' | 'max'>): number {
  const mid = (sensor.min + sensor.max) / 2;
  return Math.abs(sensor.max - sensor.min) >= 10 ? Math.round(mid) : Math.round(mid * 10) / 10;
}

export type NewItem =
  | { type: 'weather' }
  | { type: 'utility' }
  | { type: 'control' }
  | { type: 'equipment'; nodeId: string }
  | { type: 'sensor'; sensorId: string };

/** A new item with sensible first values; for a utility or a control, the first one the simulation does not have yet. */
export function newItem(what: NewItem, items: DraftItem[], catalog: SimulationCatalog): DraftItem {
  const base = { id: newItemId(what.type, items), when: { kind: 'whole' } as DraftWhen };
  switch (what.type) {
    case 'weather':
      return { ...base, type: 'weather', design: catalog.designWeather[0]?.id ?? null, offsetF: null };
    case 'equipment':
      return { ...base, type: 'equipment', nodeId: what.nodeId, units: null };
    case 'utility': {
      const used = new Set(items.filter((i): i is DraftUtility => i.type === 'utility').map((i) => i.utility));
      const utility = catalog.utilities.find((u) => !used.has(u.utility)) ?? catalog.utilities[0];
      return { ...base, type: 'utility', utility: utility?.utility ?? 'electricity' };
    }
    case 'sensor': {
      const sensor = catalog.sensors.find((s) => s.id === what.sensorId);
      return { ...base, type: 'sensor', sensorId: what.sensorId, offline: false, value: sensor ? sensorStart(sensor) : null };
    }
    case 'control': {
      const used = new Set(items.filter((i): i is DraftControl => i.type === 'control').map((i) => i.control));
      const control = catalog.controls.find((c) => !used.has(c.key)) ?? catalog.controls[0];
      return { ...base, type: 'control', control: control?.key ?? 'boilersOut', value: control ? controlStart(control) : null };
    }
  }
}

// ─── to the API ──────────────────────────────────────────────────────────────

const issue = (itemId: string | null, field: string | null, message: string): SimulationIssue => ({ itemId, field, message });

/**
 * What the API takes, when every field that needs a value has one; otherwise
 * `payload` is null and `issues` names the empty fields.
 */
export function draftPayload(draft: Draft): { payload: SimulationUpdate | null; issues: SimulationIssue[] } {
  const issues: SimulationIssue[] = [];
  if (draft.lengthValue === null) issues.push(issue(null, 'window.length.value', 'Enter how long the simulation is.'));
  if (draft.start === 'date' && !draft.date) issues.push(issue(null, 'window.start.date', 'Choose the date the simulation starts on.'));

  const items: SimulationItem[] = [];
  for (const item of draft.items) {
    let when: ItemWindow | undefined;
    if (item.when.kind === 'tonight') when = { kind: 'tonight' };
    if (item.when.kind === 'range') {
      if (item.when.start === null || item.when.duration === null) {
        issues.push(issue(item.id, 'when', 'Enter when this starts and how long it lasts.'));
        continue;
      }
      when = { kind: 'range', startHours: hoursOf(item.when.start, item.when.startUnit), durationHours: hoursOf(item.when.duration, item.when.durationUnit) };
    }
    const base = { id: item.id, ...(when ? { when } : {}) };
    switch (item.type) {
      case 'weather':
        items.push({ ...base, type: 'weather', ...(item.design ? { design: item.design } : {}), ...(item.offsetF !== null ? { offsetF: item.offsetF } : {}) });
        break;
      case 'equipment':
        items.push({ ...base, type: 'equipment', nodeId: item.nodeId, ...(item.units !== null ? { units: item.units } : {}) });
        break;
      case 'utility':
        items.push({ ...base, type: 'utility', utility: item.utility });
        break;
      case 'sensor':
        if (!item.offline && item.value === null) {
          issues.push(issue(item.id, 'reading.value', 'Enter what the sensor reads, or choose “Not reporting”.'));
          break;
        }
        items.push({ ...base, type: 'sensor', sensorId: item.sensorId, reading: item.offline ? { kind: 'offline' } : { kind: 'value', value: item.value as number } });
        break;
      case 'control':
        if (item.value === null) {
          issues.push(issue(item.id, 'value', 'Enter a value for this control.'));
          break;
        }
        items.push({ ...base, type: 'control', control: item.control, value: item.value });
        break;
    }
  }
  if (issues.length > 0) return { payload: null, issues };
  return {
    payload: {
      name: draft.name.trim(),
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      window: {
        start: draft.start === 'now' ? { kind: 'now' } : { kind: 'date', date: draft.date },
        length: { value: draft.lengthValue as number, unit: draft.lengthUnit },
      },
      items,
    },
    issues: [],
  };
}

/**
 * The checks against the building that the catalog alone can answer, in the
 * server's own sentences — used until the building itself has loaded.
 */
export function catalogIssues(items: SimulationItem[], catalog: SimulationCatalog): SimulationIssue[] {
  const issues: SimulationIssue[] = [];
  const nodes = new Map(catalog.equipment.flatMap((g) => g.nodes).map((n) => [n.id, n]));
  const sensors = new Set(catalog.sensors.map((s) => s.id));
  const controls = new Map(catalog.controls.map((c) => [c.key, c]));
  for (const item of items) {
    if (item.type === 'equipment') {
      const node = nodes.get(item.nodeId);
      if (!node) issues.push(issue(item.id, 'nodeId', `This building has no equipment with the id "${item.nodeId}".`));
      else if (item.units !== undefined && !node.units) issues.push(issue(item.id, 'units', `${node.name} is a single item in the twin: leave the number of units empty.`));
      else if (item.units !== undefined && node.units && item.units > node.units.count) {
        issues.push(issue(item.id, 'units', `${node.name} has ${node.units.count} ${node.units.unitName}${node.units.count === 1 ? '' : 's'}, not ${item.units}.`));
      }
    } else if (item.type === 'sensor') {
      if (!sensors.has(item.sensorId)) issues.push(issue(item.id, 'sensorId', `This building has no sensor with the id "${item.sensorId}".`));
    } else if (item.type === 'control') {
      const def = controls.get(item.control);
      if (!def) continue;
      if (item.value < def.min || item.value > def.max) issues.push(issue(item.id, 'value', `${def.label} must be from ${def.min} to ${def.max} ${def.unit}.`));
      else if (WHOLE_NUMBER_CONTROLS.has(item.control) && !Number.isInteger(item.value)) issues.push(issue(item.id, 'value', `${def.label} must be a whole number.`));
    }
  }
  return issues;
}

/**
 * Everything that would stop this draft from being saved, as the server would
 * say it: empty fields, then the shape and ranges of the contract, then the
 * building's own answer (unknown equipment, more units than it has, a control
 * outside its range, an item that starts after the window has ended) — from
 * the building when it is at hand, else what the catalog can tell.
 */
export function draftIssues(draft: Draft, building: BuildingConfig | null, nowMs: number, catalog: SimulationCatalog | null = null): SimulationIssue[] {
  const { payload, issues } = draftPayload(draft);
  if (!payload) return issues;
  const parsed = SimulationUpdateSchema.safeParse(payload);
  const contract = parsed.success
    ? []
    : parsed.error.issues.map((z) => {
        const [head, index, ...rest] = z.path;
        if (head === 'items' && typeof index === 'number') return issue(payload.items[index]?.id ?? null, rest.length > 0 ? rest.join('.') : null, z.message);
        return issue(null, z.path.length > 0 ? z.path.join('.') : null, z.message);
      });
  // The payload is built here, so its shape always holds: the building's checks can run on it whatever the contract said.
  const config = { window: payload.window, items: payload.items };
  const fromBuilding = building ? simulationIssues(building, config, nowMs) : catalog ? catalogIssues(payload.items, catalog) : [];
  // The contract has already said what is wrong with a window or a field: the building's word on the same is left out.
  const said = new Set(contract.map((i) => `${i.itemId ?? ''}|${i.itemId === null ? formSlot(i.field) : itemSlot(i.field)}`));
  return [...contract, ...fromBuilding.filter((i) => !said.has(`${i.itemId ?? ''}|${i.itemId === null ? formSlot(i.field) : itemSlot(i.field)}`))];
}

/**
 * The schema library's own wording for a number out of range ("Too big:
 * expected number to be <=40") in plain words; any other sentence as it is.
 */
export function plainMessage(message: string): string {
  const m = message.match(/^Too (big|small): expected number to be (<=|>=|<|>)\s*(-?[\d.]+)$/);
  if (!m) return message;
  const n = m[3].replace('-', '−');
  switch (m[2]) {
    case '<=': return `This must be at most ${n}.`;
    case '>=': return `This must be at least ${n}.`;
    case '<': return `This must be less than ${n}.`;
    default: return `This must be more than ${n}.`;
  }
}

// ─── where an issue is shown ─────────────────────────────────────────────────

export type ItemSlot = 'design' | 'offsetF' | 'units' | 'value' | 'when' | 'item';
export type FormSlot = 'name' | 'description' | 'window' | 'general';

/** The field of an item's card an issue belongs under ('item': the card as a whole). */
export function itemSlot(field: string | null): ItemSlot {
  if (!field) return 'item';
  if (field === 'when' || field.startsWith('when.')) return 'when';
  if (field === 'value' || field === 'reading' || field.startsWith('reading.')) return 'value';
  if (field === 'design' || field === 'offsetF' || field === 'units') return field;
  return 'item';
}

/** The part of the form an issue about the simulation as a whole belongs under. */
export function formSlot(field: string | null): FormSlot {
  if (field === 'name' || field === 'description') return field;
  if (field && (field === 'window' || field.startsWith('window.'))) return 'window';
  return 'general';
}

export interface PlacedIssues {
  form: Record<FormSlot, string[]>;
  /** Per item id, per slot. */
  items: Map<string, Partial<Record<ItemSlot, string[]>>>;
  count: number;
}

/**
 * Issues sorted to where the screen shows them, each sentence once. An issue
 * that names an item the draft no longer has goes to the general list.
 */
export function placeIssues(issues: SimulationIssue[], itemIds: Iterable<string>): PlacedIssues {
  const known = new Set(itemIds);
  const placed: PlacedIssues = { form: { name: [], description: [], window: [], general: [] }, items: new Map(), count: 0 };
  const seen = new Set<string>();
  for (const raw of issues) {
    const i = { ...raw, message: plainMessage(raw.message) };
    const inItem = i.itemId !== null && known.has(i.itemId);
    const key = `${inItem ? i.itemId : ''}|${i.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    placed.count++;
    if (inItem) {
      const slots = placed.items.get(i.itemId as string) ?? {};
      (slots[itemSlot(i.field)] ??= []).push(i.message);
      placed.items.set(i.itemId as string, slots);
    } else {
      placed.form[i.itemId === null ? formSlot(i.field) : 'general'].push(i.message);
    }
  }
  return placed;
}

// ─── words ───────────────────────────────────────────────────────────────────

const RESOLUTION_WORDS: Record<RunResolution, string> = {
  '15min': 'every 15 minutes',
  hour: 'hour by hour',
  day: 'day by day',
};

export interface WindowSummary {
  ok: boolean;
  /** "Sat 2 Jan, 3 pm to Mon 4 Jan, 3 pm (Seattle time) — 48 hours." or what is wrong with the window. */
  span: string;
  /** "Results are kept every 15 minutes." — empty when the window does not hold. */
  resolution: string;
  hours: number | null;
}

/** The window in words, as it would run if it were run now, and the resolution its results are kept at. */
export function windowSummary(draft: Pick<Draft, 'start' | 'date' | 'lengthValue' | 'lengthUnit'>, nowMs: number): WindowSummary {
  if (draft.lengthValue === null || !Number.isInteger(draft.lengthValue) || draft.lengthValue < 1) {
    return { ok: false, span: 'Enter how long the simulation is, as a whole number.', resolution: '', hours: null };
  }
  if (draft.start === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) {
    return { ok: false, span: 'Choose the date the simulation starts on.', resolution: '', hours: null };
  }
  try {
    const window = resolveWindow(
      { start: draft.start === 'now' ? { kind: 'now' } : { kind: 'date', date: draft.date }, length: { value: draft.lengthValue, unit: draft.lengthUnit } },
      nowMs,
    );
    const year = (ms: number) => seattleToday(ms).slice(0, 4);
    const from = draft.start === 'now' ? `Each run starts when it is run — now that is ${seattleDateClock(window.from)}` : `From midnight, ${dateInWords(draft.date)}`;
    const to = `${seattleDateClock(window.to)}${year(window.to) !== year(window.from) || draft.start === 'date' ? ` ${year(window.to)}` : ''}`;
    const resolution = resolutionFor(window.hours);
    return {
      ok: true,
      span: `${from}, to ${to} (Seattle time): ${lengthInWords(window.hours)}.`,
      resolution: `The model steps every 15 minutes; the results are kept ${RESOLUTION_WORDS[resolution]}${resolution === '15min' ? '' : ' (averages, lowest and highest, peaks and totals)'}.`,
      hours: window.hours,
    };
  } catch (err) {
    if (!(err instanceof WindowError)) throw err;
    return { ok: false, span: err.message, resolution: '', hours: null };
  }
}

/** When an item applies, in words ("The whole simulation" when it has no span of its own). */
export function draftWhenLabel(when: DraftWhen): string {
  if (when.kind === 'whole') return 'The whole simulation';
  if (when.kind === 'tonight') return whenLabel({ kind: 'tonight' }) as string;
  if (when.start === null || when.duration === null) return 'Part of it';
  return whenLabel({ kind: 'range', startHours: hoursOf(when.start, when.startUnit), durationHours: hoursOf(when.duration, when.durationUnit) }) as string;
}

/**
 * A few words for an item that has no place in the building (weather, a
 * control) or is named by what it does (a lost utility): "Cold snap",
 * "Outdoor +5 °F", "2 boilers out", "Gas supply lost". Null for equipment and
 * sensors: they are named by the 3D view's own labels.
 */
export function placelessLabel(item: DraftItem, catalog: Pick<SimulationCatalog, 'designWeather' | 'controls'>): string | null {
  if (item.type === 'weather') {
    const design = catalog.designWeather.find((d) => d.id === item.design)?.label ?? null;
    const shift = item.offsetF ? `${item.offsetF > 0 ? '+' : '−'}${Math.abs(item.offsetF)} °F` : null;
    if (design) return shift ? `${design}, ${shift}` : design;
    return shift ? `Outdoor ${shift}` : 'Weather';
  }
  if (item.type === 'control') {
    return item.value === null ? catalog.controls.find((c) => c.key === item.control)?.label ?? item.control : controlLabel(item.control, item.value);
  }
  if (item.type === 'utility') return `${UTILITY_LABEL[item.utility]} supply lost`;
  return null;
}

// ─── sensors: what a value would trip ────────────────────────────────────────

type AlarmLimit = CatalogSensor['alarmLimits'][number];
const SEVERITY_ORDER: Record<AlarmLimit['severity'], number> = { critical: 0, warning: 1, info: 2 };

/** The worst alarm level a value is at or past; null when it is inside all of them. */
export function trippedLimit(value: number, limits: AlarmLimit[]): AlarmLimit | null {
  const crossed = limits.filter((l) => (l.direction === 'above' ? value >= l.value : value <= l.value));
  if (crossed.length === 0) return null;
  return crossed.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])[0];
}

// ─── comparing ───────────────────────────────────────────────────────────────

/** Whether two drafts would save the same thing (used for "unsaved changes"). */
export function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
