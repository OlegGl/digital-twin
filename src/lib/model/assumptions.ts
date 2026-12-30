/**
 * Every engineering assumption the behaviour model rests on, in one table.
 *
 * None of these numbers is measured at the building. Some follow from public
 * records (boiler count, the heat-pump loop, the EV chargers); the rest are
 * ordinary engineering estimates for a 2006 mixed-use high-rise in Seattle,
 * adjusted so a modelled typical year lands near the energy the block reports
 * to the city (see validate.ts). The UI lists this table as it is.
 */

export type AssumptionBasis = 'record' | 'estimate' | 'tuned';

export interface Assumption {
  /** Plain-language name. */
  label: string;
  unit: string;
  value: number;
  group: 'Comfort' | 'Envelope and air' | 'Use of the space' | 'Heat pumps' | 'Condenser loop' | 'Boilers' | 'Heat rejection' | 'Hot water' | 'Garage and plant';
  /**
   * Where the number comes from: a public record about the block, a plain
   * engineering estimate, or an estimate adjusted against the reported yearly energy.
   */
  basis: AssumptionBasis;
  note?: string;
}

export const BASIS_LABEL: Record<AssumptionBasis, string> = {
  record: 'public record',
  estimate: 'engineering estimate',
  tuned: 'estimate, adjusted to the reported yearly energy',
};

const a = (
  group: Assumption['group'], label: string, value: number, unit: string, basis: AssumptionBasis, note?: string,
): Assumption => ({ group, label, value, unit, basis, ...(note ? { note } : {}) });

export const ASSUMPTIONS = {
  // ── comfort ──
  heatingSetpointF: a('Comfort', 'Indoor temperature held when heating', 70, '°F', 'estimate'),
  coolingSetpointF: a('Comfort', 'Indoor temperature held when cooling', 74, '°F', 'estimate'),

  // ── envelope and outdoor air: heat lost per sq ft of floor for each °F between indoors and outdoors ──
  uaHotel: a('Envelope and air', 'Heat loss, hotel floors', 0.3, 'Btu/h·sq ft·°F', 'tuned', 'Walls, glazing and outdoor air together.'),
  uaResidential: a('Envelope and air', 'Heat loss, homes', 0.28, 'Btu/h·sq ft·°F', 'tuned', 'Walls, glazing and outdoor air together.'),
  uaGrocery: a('Envelope and air', 'Heat loss, grocery', 0.3, 'Btu/h·sq ft·°F', 'tuned'),
  uaRetail: a('Envelope and air', 'Heat loss, shops', 0.28, 'Btu/h·sq ft·°F', 'tuned'),
  solarHotel: a('Envelope and air', 'Sun through glazing at its strongest, hotel floors', 2.5, 'Btu/h·sq ft', 'estimate'),
  solarResidential: a('Envelope and air', 'Sun through glazing at its strongest, homes', 3, 'Btu/h·sq ft', 'estimate'),
  solarGrocery: a('Envelope and air', 'Sun through glazing at its strongest, grocery', 0.5, 'Btu/h·sq ft', 'estimate'),
  solarRetail: a('Envelope and air', 'Sun through glazing at its strongest, shops', 1.5, 'Btu/h·sq ft', 'estimate'),

  // ── electricity used in the space (lights, appliances, equipment), which also warms it ──
  plugHotel: a('Use of the space', 'Lights and equipment at full use, hotel floors', 0.95, 'W/sq ft', 'tuned'),
  plugResidential: a('Use of the space', 'Lights and appliances at full use, homes', 0.55, 'W/sq ft', 'tuned'),
  plugGrocery: a('Use of the space', 'Lights and equipment at full use, grocery', 2.3, 'W/sq ft', 'estimate', 'Refrigeration is counted separately.'),
  plugRetail: a('Use of the space', 'Lights and equipment at full use, shops', 1.4, 'W/sq ft', 'estimate'),
  plugGarage: a('Use of the space', 'Lights and exhaust fans, garage', 0.18, 'W/sq ft', 'estimate'),
  alwaysOnShare: a('Use of the space', 'Share of that electricity that never switches off', 0.35, 'fraction', 'estimate'),
  peopleGain: a('Use of the space', 'Heat given off by people at full use', 0.8, 'Btu/h·sq ft', 'estimate'),
  groceryRefrigerationKw: a('Use of the space', 'Whole Foods refrigeration racks at 55 °F outdoors', 95, 'kW', 'estimate', 'Racks A and B reject their heat outdoors, not to the loop.'),
  groceryRefrigerationPerF: a('Use of the space', 'Extra refrigeration power per °F of outdoor warmth', 0.01, 'fraction/°F', 'estimate'),

  // ── water-source heat pumps ──
  copHeating: a('Heat pumps', 'Heat delivered per unit of electricity (heating)', 4.2, 'COP', 'estimate'),
  copCooling: a('Heat pumps', 'Heat removed per unit of electricity (cooling)', 4, 'COP', 'estimate'),

  // ── shared condenser water loop ──
  loopLowF: a('Condenser loop', 'Lowest loop temperature (boilers hold it)', 65, '°F', 'record', 'The plant drawings give a 65–90 °F loop.'),
  loopHighF: a('Condenser loop', 'Highest loop temperature (heat rejection holds it)', 90, '°F', 'record', 'The plant drawings give a 65–90 °F loop.'),
  loopGallons: a('Condenser loop', 'Water in the loop', 15000, 'gal', 'estimate', 'Sets how fast the loop warms and cools.'),
  loopFlowGpm: a('Condenser loop', 'Loop flow', 2400, 'gal/min', 'estimate', 'Sets the difference between supply and return.'),
  loopTripLowF: a('Condenser loop', 'Coldest loop the heat pumps can heat from', 45, '°F', 'estimate', 'Below this the heat pumps deliver only the heating the plant can supply.'),
  loopTripHighF: a('Condenser loop', 'Warmest loop the heat pumps can cool into', 105, '°F', 'estimate', 'Above this the heat pumps deliver only the cooling the plant can reject.'),
  loopPumpKw: a('Condenser loop', 'Loop pumps', 40, 'kW', 'estimate'),

  // ── gas boilers B-1 … B-8 ──
  boilerCount: a('Boilers', 'Boilers on the loop (B-1 to B-8)', 8, 'boilers', 'record', 'City permits: roofs of the three towers and garage level P-4.'),
  boilerInputMbh: a('Boilers', 'Gas input of one boiler', 1500, 'kBtu/h', 'estimate'),
  boilerEfficiency: a('Boilers', 'Boiler efficiency', 0.84, 'fraction', 'estimate'),

  // ── heat rejection ──
  heatRejectionTons: a('Heat rejection', 'Heat rejection capacity', 700, 'tons', 'estimate', 'Inferred; the equipment is not in the permits.'),
  heatRejectionKwPerTon: a('Heat rejection', 'Fan power per ton rejected', 0.06, 'kW/ton', 'estimate'),

  // ── gas hot water and cooking (not on the loop) ──
  hotWaterHotel: a('Hot water', 'Gas for hot water, laundry and kitchens at full use, hotel floors', 3.4, 'Btu/h·sq ft', 'tuned'),
  hotWaterResidential: a('Hot water', 'Gas for hot water at full use, homes', 1.5, 'Btu/h·sq ft', 'tuned'),
  hotWaterAlwaysShare: a('Hot water', 'Share of that gas used around the clock', 0.3, 'fraction', 'estimate'),

  // ── garage ──
  evChargerCount: a('Garage and plant', 'DC fast chargers (EVgo)', 6, 'chargers', 'record'),
  evChargerKw: a('Garage and plant', 'Power of one charger while charging', 50, 'kW', 'estimate'),
  evBusyShare: a('Garage and plant', 'Share of chargers in use at the busiest hour', 0.3, 'fraction', 'estimate'),
} satisfies Record<string, Assumption>;

export type AssumptionKey = keyof typeof ASSUMPTIONS;
export type AssumptionValues = Record<AssumptionKey, number>;

/** The values alone, with any overrides applied. */
export function assumptionValues(overrides: Partial<AssumptionValues> = {}): AssumptionValues {
  const out = {} as AssumptionValues;
  for (const key of Object.keys(ASSUMPTIONS) as AssumptionKey[]) {
    const o = overrides[key];
    out[key] = typeof o === 'number' && Number.isFinite(o) ? o : ASSUMPTIONS[key].value;
  }
  return out;
}

export interface AssumptionRow extends Assumption {
  key: AssumptionKey;
  basisLabel: string;
}

/** The table as rows, for a UI or an API response. */
export function assumptionRows(overrides: Partial<AssumptionValues> = {}): AssumptionRow[] {
  const values = assumptionValues(overrides);
  return (Object.keys(ASSUMPTIONS) as AssumptionKey[]).map((key) => ({
    key, ...ASSUMPTIONS[key], value: values[key], basisLabel: BASIS_LABEL[ASSUMPTIONS[key].basis],
  }));
}
