/**
 * Built-in demo defaults of the cost book: utility tariffs and cost assumptions.
 *
 * NONE of these is verified. The utilities' rate pages could not be read when
 * this table was written (they refused automated requests), so every tariff is
 * marked `generated` — "demo estimate, replace with the utility's schedule" —
 * and `reference` names the page where the published figure can be checked.
 * The cost assumptions are ordinary planning figures for a mixed-use block in
 * Seattle; an administrator replaces them in Admin → Costs & tariffs, which
 * turns their origin into `configured` (or `real`, with a source).
 *
 * A row is stored for the demo tenant on first use (see ./schema.ts); for any
 * other tenant, and when the database is unavailable, these values are used as
 * they are.
 */
import type { TariffKind, ValueOrigin } from '@/lib/platform';
import type { EstimateKind } from './types';

export interface DefaultRate {
  key: string;
  source: 'tariff' | 'assumption';
  tariffKind?: TariffKind;
  label: string;
  unit: string;
  low: number;
  value: number;
  high: number;
  origin: ValueOrigin;
  reference?: string;
  notes: string;
  group: string;
  feeds: EstimateKind[];
}

const DEMO_TARIFF = 'Demo estimate — replace with the utility’s published schedule.';
const ALL: EstimateKind[] = ['fault', 'prediction', 'whatif', 'summary'];

function tariff(
  key: string, tariffKind: TariffKind, label: string, unit: string, low: number, value: number, high: number,
  reference: string, notes: string, feeds: EstimateKind[] = ALL,
): DefaultRate {
  return { key, source: 'tariff', tariffKind, label, unit, low, value, high, origin: 'generated', reference, notes: `${DEMO_TARIFF} ${notes}`, group: 'Utility tariffs', feeds };
}

function assume(
  group: string, key: string, label: string, unit: string, low: number, value: number, high: number, notes: string,
  feeds: EstimateKind[] = ['fault', 'prediction', 'summary'],
): DefaultRate {
  return { key, source: 'assumption', label, unit, low, value, high, origin: 'generated', notes, group, feeds };
}

const SCL_RATES = 'https://www.seattle.gov/city-light/business-solutions/business-billing-and-account-information/business-rates';
const SPU_WATER = 'Seattle Public Utilities — commercial water rates (seattle.gov/utilities, Rates)';
const SPU_SEWER = 'Seattle Public Utilities — sewer rates (seattle.gov/utilities, Rates)';
const PSE_GAS = 'Puget Sound Energy — natural gas tariff, Schedule 31 (pse.com, Rates and tariffs)';

export const DEFAULT_RATES: readonly DefaultRate[] = [
  // ── utility tariffs ────────────────────────────────────────────────────────
  tariff(
    'tariff.electricity.energy', 'electricity', 'Electricity — energy charge', '$/kWh', 0.095, 0.1066, 0.1312, SCL_RATES,
    'Starting point: Seattle City Light, Medium General Service (City), flat energy charge; the high end is the optional time-of-use peak rate. Not read from the publisher’s page — check the schedule the building is billed on.',
  ),
  tariff(
    'tariff.electricity.demand', 'demand', 'Electricity — demand charge', '$/kW-month', 4.5, 5.9, 13.41, SCL_RATES,
    'Starting point: Seattle City Light, Medium General Service (City); the high end is the Downtown Network charge. Billed on the month’s highest 15-minute demand. Not read from the publisher’s page.',
  ),
  tariff(
    'tariff.gas', 'gas', 'Natural gas', '$/therm', 1.3, 1.45, 1.7, PSE_GAS,
    'Starting point: Puget Sound Energy Schedule 31 (commercial and industrial), average all-in rate. Not read from the publisher’s page.',
  ),
  tariff(
    'tariff.water', 'water', 'Water', '$/CCF', 5.8, 6.5, 7.6, SPU_WATER,
    'Starting point: Seattle Public Utilities commercial commodity rate, off-peak to peak season. 1 CCF = 748 gallons. Not read from the publisher’s page.',
    ['fault', 'prediction', 'summary'],
  ),
  tariff(
    'tariff.sewer', 'water', 'Sewer (charged on water used)', '$/CCF', 17.5, 18.5, 20, SPU_SEWER,
    'Starting point: Seattle Public Utilities wastewater rate. Not read from the publisher’s page.',
    ['fault', 'prediction', 'summary'],
  ),
  tariff(
    'tariff.carbon', 'carbon', 'Carbon price or penalty', '$/tCO2e', 0, 0, 0, 'Seattle Building Emissions Performance Standard; Washington Clean Buildings Performance Standard',
    'Seattle’s Building Emissions Performance Standard and Washington’s Clean Buildings standard set targets; no penalty figure per tonne was found. At 0 the carbon cost is “not included”. Set a price to see it listed — it is never added to a total.',
    ['summary'],
  ),

  // ── labour ─────────────────────────────────────────────────────────────────
  assume('Labour', 'labour.technician.hourly', 'Technician labour', '$/h', 95, 135, 185, 'Loaded hourly rate of a service technician (HVAC, electrical, plumbing).', ALL),
  assume('Labour', 'labour.callout.hours', 'Typical call-out', 'h', 2, 3, 6, 'Hours billed for one call-out: travel, diagnosis and a first repair.'),
  assume('Labour', 'labour.minor.hours', 'Minor visit (sensor or communication check)', 'h', 1, 1.5, 3, 'Hours billed to check a point that stopped reporting.'),
  assume('Labour', 'labour.emergency.multiplier', 'Emergency call-out multiplier', '×', 1.25, 1.5, 2, 'Applied to labour when a fault is critical (after hours, immediate response).'),
  assume('Labour', 'labour.firewatch.hourly', 'Fire watch', '$/h', 40, 55, 85, 'A person on fire watch while a life-safety point is out of service for more than 4 hours. The low end of an estimate assumes none is required.'),

  // ── equipment ──────────────────────────────────────────────────────────────
  assume('Equipment replacement', 'equipment.boiler', 'Boiler (one loop boiler, installed)', '$', 30000, 45000, 80000, 'A 1,500 kBtu/h condensing boiler, installed.', ['prediction']),
  assume('Equipment replacement', 'equipment.heat-pump', 'Water-source heat pump or air handler repair', '$', 6000, 9000, 15000, 'One zone unit replaced, or a major air-handler repair.', ['prediction']),
  assume('Equipment replacement', 'equipment.pump', 'Loop pump (motor and drive)', '$', 6000, 12000, 25000, 'One condenser-loop pump with its drive.', ['prediction']),
  assume('Equipment replacement', 'equipment.compressor-rack', 'Refrigeration compressor (one on the rack)', '$', 8000, 18000, 45000, 'One compressor of a grocery rack replaced, with refrigerant.', ['prediction']),
  assume('Equipment replacement', 'equipment.chiller', 'Chiller major repair', '$', 15000, 35000, 90000, 'Condenser re-tube or compressor overhaul.', ['prediction']),
  assume('Equipment replacement', 'equipment.elevator-repair', 'Elevator repair call (parts)', '$', 800, 2500, 8000, 'Parts for one unplanned elevator repair, outside the service contract.', ['prediction']),
  assume('Equipment replacement', 'equipment.panel-breaker', 'Panel or breaker', '$', 1500, 4000, 12000, 'A main breaker, or a damaged panel section.', ['prediction']),
  assume('Equipment replacement', 'equipment.sprinkler-repair', 'Sprinkler repair', '$', 500, 1500, 5000, 'Heads, a section of pipe, refilling and re-testing the zone.', ['prediction']),
  assume('Equipment replacement', 'equipment.plumbing-repair', 'Plumbing repair', '$', 400, 1200, 4000, 'A supply line, valve or fixture.', ['prediction']),
  assume('Equipment replacement', 'equipment.gas-repair', 'Gas line or appliance valve repair', '$', 500, 1500, 4000, 'A valve, regulator or appliance connection, with the pressure test.', ['prediction']),
  assume('Equipment replacement', 'equipment.sensor', 'Sensor or gateway replacement', '$', 150, 400, 1200, 'One field device.', ['prediction']),
  assume('Equipment replacement', 'parts.planned.share', 'Parts when the work is planned', 'fraction', 0.05, 0.15, 0.3, 'Share of the replacement cost spent when the problem is fixed before it fails (a service, a part, a cleaning).', ['prediction']),
  assume('Equipment replacement', 'parts.failure.share', 'Parts when it is left to fail', 'fraction', 0.3, 0.6, 1, 'Share of the replacement cost spent after a failure (1 = the equipment is replaced).', ['prediction']),

  // ── downtime ───────────────────────────────────────────────────────────────
  assume('Downtime by space use', 'downtime.hotel', 'Hotel floor out of service', '$/1,000 sq ft·h', 4, 10, 25, 'Room and food-and-beverage revenue per 1,000 sq ft of the hotel’s whole floor area (about 0.6 rooms per 1,000 gross sq ft), spread over 24 hours.', ALL),
  assume('Downtime by space use', 'downtime.event', 'Ballroom or event space out of service', '$/1,000 sq ft·h', 15, 60, 220, 'Event revenue per hour of the space. The low end assumes nothing was booked; the high end an event under way.', ALL),
  assume('Downtime by space use', 'downtime.grocery', 'Grocery sales floor closed', '$/1,000 sq ft·h', 25, 65, 180, 'Gross margin lost per trading hour.', ALL),
  assume('Downtime by space use', 'downtime.retail', 'Retail unit closed', '$/1,000 sq ft·h', 15, 40, 110, 'Gross margin lost per trading hour.', ALL),
  assume('Downtime by space use', 'downtime.residential', 'Homes affected (nuisance, goodwill credit)', '$/1,000 sq ft·h', 0, 2, 8, 'Owner-occupied homes: no rent is lost; this is the cost of complaints, credits and temporary measures.', ALL),
  assume('Downtime by space use', 'downtime.garage', 'Parking out of service', '$/1,000 sq ft·h', 0.5, 2, 5, 'Parking revenue lost.', ALL),
  assume('Downtime by space use', 'downtime.plant', 'Plant room (no direct loss)', '$/1,000 sq ft·h', 0, 0, 0, 'A plant room earns nothing itself; what it serves is counted where it is used.', ALL),
  assume('Downtime by space use', 'downtime.elevator', 'Elevator out of service', '$/h', 25, 75, 250, 'Guest and tenant impact of one car out of service, and staff time.'),
  assume('Downtime by space use', 'impact.plant.share', 'Share of the served space lost when central plant falls short', 'fraction', 0.05, 0.1, 0.25, 'When chilled water or the loop is out of range, or a what-if run reports unmet heating or cooling: the share of the served floor area that cannot be used.', ALL),

  // ── spoilage and damage ────────────────────────────────────────────────────
  assume('Spoilage and damage', 'spoilage.case.value', 'Stock in one walk-in or case line-up', '$', 8000, 18000, 45000, 'Retail value of the product one cold-storage point watches.'),
  assume('Spoilage and damage', 'spoilage.hours-to-first-loss', 'Hours of warming before stock is lost', 'h', 1, 2, 4, 'From the start of the warming. Frozen product in a closed walk-in holds longer than an open case.'),
  assume('Spoilage and damage', 'spoilage.hours-to-total-loss', 'Hours of warming until all stock is lost', 'h', 6, 10, 24, 'Loss is taken to grow evenly between the two times.'),
  assume('Spoilage and damage', 'damage.water.per-sqft', 'Water damage per affected floor area', '$/sq ft', 4, 12, 30, 'Drying, and repair of finishes; the high end includes the ceiling of the floor below.'),
  assume('Spoilage and damage', 'damage.leak.spread', 'Floor area a leak wets', 'sq ft/h', 0, 20, 100, 'The low end is a fixture left running: water wasted, nothing wetted.'),
  assume('Spoilage and damage', 'damage.sprinkler.spread', 'Floor area a flowing sprinkler wets', 'sq ft/min', 1, 5, 15, 'One head delivers 20–25 gal/min. Also used for a burst pipe.'),
  assume('Spoilage and damage', 'damage.sprinkler.real-flow', 'Chance a flow alarm is water actually flowing', 'probability', 0.05, 0.25, 0.8, 'Flow switches also trip on pressure surges and testing.'),

  // ── energy ─────────────────────────────────────────────────────────────────
  assume('Energy', 'energy.chiller.kw', 'Chiller plant electric draw', 'kW', 80, 120, 200, 'Average draw of the chilled-water plant while it runs.'),
  assume('Energy', 'energy.chiller.penalty', 'Extra chiller energy per °F of supply drift', 'fraction/°F', 0.01, 0.02, 0.03, 'A fouled condenser raises the lift the compressor works against.'),
  assume('Energy', 'energy.demand.coincidence', 'Chance a higher peak sets the month’s billed demand', 'probability', 0, 0.5, 1, 'An overload or a what-if peak only costs a demand charge when it coincides with the building’s monthly peak.', ALL),
  assume('Emissions', 'emissions.electricity', 'Emissions factor — electricity', 'kg CO2e/kWh', 0.005, 0.02, 0.3, 'Seattle City Light’s supply is mostly hydro; the high end is the regional grid average. Not a published figure — replace with the utility’s reported factor.', ['summary']),
  assume('Emissions', 'emissions.gas', 'Emissions factor — natural gas', 'kg CO2e/therm', 5.3, 5.3, 5.3, 'Combustion of natural gas, about 53 kg CO2 per million Btu. Quoted from memory, not read from a publisher’s page.', ['summary']),

  // ── probabilities ──────────────────────────────────────────────────────────
  assume('If ignored', 'prob.hvac-zone-temp', 'Chance a drifting zone ends in a comfort failure', 'probability', 0.25, 0.5, 0.8, 'If an early warning on a zone temperature is ignored.', ['prediction']),
  assume('If ignored', 'prob.refrigeration-loss', 'Chance a warming case ends in a refrigeration loss', 'probability', 0.3, 0.6, 0.85, 'If an early warning on cold storage is ignored.', ['prediction']),
  assume('If ignored', 'prob.chiller-degradation', 'Chance drifting chilled water ends in a plant shortfall', 'probability', 0.25, 0.5, 0.8, 'If an early warning on chilled water is ignored.', ['prediction']),
  assume('If ignored', 'prob.water-leak', 'Chance unexplained water flow is a leak', 'probability', 0.4, 0.7, 0.95, 'If an early warning on water flow is ignored.', ['prediction']),
  assume('If ignored', 'prob.electrical-overload', 'Chance a rising panel load ends in a trip', 'probability', 0.1, 0.3, 0.6, 'If an early warning on a panel is ignored.', ['prediction']),
  assume('If ignored', 'prob.power-loss', 'Chance a falling panel load ends in a loss of supply', 'probability', 0.1, 0.3, 0.6, 'If an early warning on a panel is ignored.', ['prediction']),
  assume('If ignored', 'prob.sensor-offline', 'Chance an erratic point stops reporting', 'probability', 0.05, 0.2, 0.5, 'If an early warning on a status or other point is ignored.', ['prediction']),
  assume('If ignored', 'prob.fire-alarm', 'Chance a drifting life-safety point ends in a discharge or alarm', 'probability', 0.02, 0.1, 0.3, 'If an early warning on a life-safety point is ignored.', ['prediction']),
  assume('If ignored', 'prob.elevator-fault', 'Chance an elevator off its pattern ends in a stoppage', 'probability', 0.15, 0.4, 0.7, 'If an early warning on an elevator is ignored.', ['prediction']),
  assume('If ignored', 'prob.gas-leak', 'Chance unexplained gas flow is a leak', 'probability', 0.2, 0.5, 0.8, 'If an early warning on gas flow is ignored.', ['prediction']),
  assume('If ignored', 'prob.no-projection.factor', 'Reduction when no limit crossing is projected', 'fraction', 0.25, 0.5, 0.75, 'Applied to the probability when the point is off its expected value but not heading for a limit.', ['prediction']),
  assume('If ignored', 'repair.outage.hours', 'Hours a failure lasts before it is repaired', 'h', 4, 8, 24, 'From the failure to service restored, when nothing was planned.', ['prediction']),
  assume('If ignored', 'avoided.undetected.hours', 'Hours a fault would have run on without monitoring', 'h', 4, 12, 48, 'Used for “avoided cost”: what a resolved fault would have added had it been found this much later.', ['summary']),
];

const BY_KEY = new Map(DEFAULT_RATES.map((r) => [r.key, r]));

export function defaultRate(key: string): DefaultRate | null {
  return BY_KEY.get(key) ?? null;
}

export const DEFAULT_RATE_KEYS: readonly string[] = DEFAULT_RATES.map((r) => r.key);

/** Things that may be worth money but are not bankable yet — listed, never totalled. */
export const POSSIBLE_UPSIDE = [
  {
    id: 'insurance',
    label: 'Insurance premium credit',
    detail: 'Some property insurers credit monitored leak detection and equipment monitoring. No insurer has confirmed a figure for this building.',
  },
  {
    id: 'credits',
    label: 'Environmental credits and utility incentives',
    detail: 'Measured energy savings may qualify for utility incentives or credits. None has been applied for.',
  },
  {
    id: 'compliance',
    label: 'Emissions compliance',
    detail: 'Seattle and Washington set emissions and energy targets for large buildings. No penalty figure is included; set a carbon price in the cost book to see one listed.',
  },
] as const;
