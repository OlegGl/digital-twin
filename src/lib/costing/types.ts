/**
 * Costing contract — shared by the estimators, the API routes and the UI.
 *
 * Every dollar figure is quantity × rate, kept as a range (low / expected /
 * high), and every input says where it comes from. Pure: safe in client
 * components, server code and tests.
 */
import type { Money, TariffKind, ValueOrigin } from '@/lib/platform';

/** Three figures with low ≤ expected ≤ high. */
export interface Range {
  low: number;
  expected: number;
  high: number;
}

/** What an estimate is about. */
export type EstimateKind = 'fault' | 'prediction' | 'whatif' | 'summary';

/**
 * One number of the cost book: a utility tariff or a cost assumption, already
 * resolved for a tenant (and building) — the stored row where there is one,
 * the built-in demo default otherwise.
 */
export interface Rate {
  /** Id that goes into `Money.basis`: the stored row's id (or the id it would be stored under). */
  id: string;
  /** Stable machine name, e.g. "tariff.electricity.energy", "labour.technician.hourly". */
  key: string;
  source: 'tariff' | 'assumption';
  /** Set for tariffs. */
  tariffKind?: TariffKind;
  label: string;
  /** What the value is per, with the currency where it is money: "$/kWh", "h", "fraction". */
  unit: string;
  low: number;
  value: number;
  high: number;
  origin: ValueOrigin;
  /** Where a published figure can be read (URL), or who configured it. */
  reference?: string | null;
  notes?: string | null;
  /** When a published rate took effect (ISO). */
  effectiveFrom?: string | null;
  updatedAt?: string | null;
  /** Heading it is listed under in the admin page. */
  group: string;
  /** Which estimates it feeds. */
  feeds: EstimateKind[];
  /** True when the value is the built-in demo default (nothing stored, or stored unchanged). */
  isDefault: boolean;
}

/** The resolved numbers the estimators read. */
export interface CostBook {
  tenantId: string;
  /** The building the book was resolved for (building rows win over tenant rows), or null. */
  buildingId: string | null;
  currency: string;
  rates: Record<string, Rate>;
  /** Set when the stored values could not be read and the built-in defaults are used instead. */
  degraded?: string;
}

/** One factor of a cost line, with its uncertainty and its origin. */
export interface CostTerm {
  label: string;
  low: number;
  expected: number;
  high: number;
  unit: string;
  origin: ValueOrigin;
  /** `Rate.id` when the term is a tariff or an assumption. */
  id?: string;
  key?: string;
}

export type CostGroup = 'energy' | 'business' | 'labour' | 'parts';

export const COST_GROUP_LABEL: Record<CostGroup, string> = {
  energy: 'Energy and water',
  business: 'Business impact',
  labour: 'Labour',
  parts: 'Parts and equipment',
};

/** One line of a breakdown: amount = quantity × rate × every factor. */
export interface CostLine {
  id: string;
  group: CostGroup;
  /** Which side of a comparison the line is on (early warnings: "if ignored" against "act now"). */
  side?: 'if-ignored' | 'act-now';
  label: string;
  quantity: CostTerm;
  rate: CostTerm;
  /** Further multipliers (an emergency multiplier, a probability, a share). */
  factors: CostTerm[];
  /** Inputs that shaped the quantity without multiplying it (hours before stock is lost, a spread rate). */
  uses: CostTerm[];
  amount: Range;
  note?: string;
}

/** The mark of a whole estimate: `generated` as soon as one input is a demo estimate. */
export type EstimateMark = ValueOrigin;

export const MARK_LABEL: Record<EstimateMark, string> = {
  generated: 'Includes demo estimates',
  configured: 'From your configured rates',
  real: 'From published rates and real readings',
};

/** Something that may be worth money but is not bankable yet: listed, never totalled. */
export interface UpsideItem {
  id: string;
  label: string;
  detail: string;
}

export interface CostEstimate {
  kind: 'fault' | 'prediction' | 'whatif' | 'incident';
  /** What the headline figure is, e.g. "Cost so far", "Expected saving from acting now". */
  headline: string;
  /** The headline figure. `basis` holds the ids of every tariff and assumption used. */
  money: Money;
  /** Faults: what one more hour / one more day of the fault adds. Absent once the fault has cleared. */
  perHour?: Money;
  perDay?: Money;
  /** Faults: whether cost is still accruing. */
  accruing?: boolean;
  /** Hours the estimate covers (fault duration, what-if horizon). */
  hours?: number;
  /** Early warnings: probability × consequence against the cost of acting now. */
  ifIgnored?: Money;
  actNow?: Money;
  probability?: CostTerm;
  /** What-if: energy cost of each run over the horizon. */
  baselineCost?: Money;
  scenarioCost?: Money;
  lines: CostLine[];
  mark: EstimateMark;
  markLabel: string;
  origins: Record<ValueOrigin, number>;
  /** Every tariff and assumption behind the figure. */
  assumptionsUsed: Rate[];
  /** What the figure leaves out or simplifies, in plain words. */
  notes: string[];
  /** Possible upside — not included in any total. */
  upside?: UpsideItem[];
}
