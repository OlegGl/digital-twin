/**
 * What a what-if run assumes on top of the behaviour model's own table
 * (src/lib/model/assumptions.ts). None of these is measured at the building:
 * they are engineering estimates, listed with every result.
 */

export interface WhatIfAssumption {
  label: string;
  unit: string;
  value: number;
  note?: string;
}

const a = (label: string, value: number, unit: string, note?: string): WhatIfAssumption => ({ label, value, unit, ...(note ? { note } : {}) });

export const WHATIF_ASSUMPTIONS = {
  coldSnapLowF: a('Cold snap: overnight low', 20, '°F', 'A hard Seattle cold spell; the low falls at about 3 am.'),
  coldSnapHighF: a('Cold snap: afternoon high', 32, '°F'),
  heatWaveLowF: a('Heat wave: overnight low', 68, '°F'),
  heatWaveHighF: a('Heat wave: afternoon high', 95, '°F', 'Well above the roughly 85 °F Seattle plant is usually sized for; the high falls at about 3 pm.'),
  weatherRampHours: a('Hours over which changed weather sets in', 6, 'h', 'Changed weather is eased in from the present temperature, not switched on.'),
  indoorMassBtuPerSqFtF: a(
    'Heat stored indoors per °F (air, furnishings, the inner face of the structure)', 8, 'Btu/°F·sq ft',
    'Sets how fast rooms drift when heating or cooling falls short. A concrete high-rise; real rooms vary widely.',
  ),
  serviceCapacityKw: a(
    'Electric service the block can draw continuously', 2400, 'kW',
    'The twin’s 4,000 A, 480 V switchgear at 80 % continuous load and 0.9 power factor. The switchgear rating is itself a demo figure.',
  ),
  electricityUsdPerKwh: a('Electricity price', 0.11, '$/kWh', 'A round commercial rate; demand charges are left out.'),
  gasUsdPerTherm: a('Gas price', 1.3, '$/therm', 'A round commercial rate.'),
} satisfies Record<string, WhatIfAssumption>;

export type WhatIfAssumptionKey = keyof typeof WHATIF_ASSUMPTIONS;
export type WhatIfAssumptionValues = Record<WhatIfAssumptionKey, number>;

export function whatIfAssumptionValues(): WhatIfAssumptionValues {
  const out = {} as WhatIfAssumptionValues;
  for (const key of Object.keys(WHATIF_ASSUMPTIONS) as WhatIfAssumptionKey[]) out[key] = WHATIF_ASSUMPTIONS[key].value;
  return out;
}

/** One row of the assumptions a response lists: the model's and the what-if's own, in one shape. */
export interface AssumptionUsed {
  key: string;
  label: string;
  value: number;
  unit: string;
  group: string;
  /** Where the number comes from, in words. */
  basisLabel: string;
  note?: string;
}

export function whatIfAssumptionRows(): AssumptionUsed[] {
  return (Object.keys(WHATIF_ASSUMPTIONS) as WhatIfAssumptionKey[]).map((key) => ({
    key,
    ...WHATIF_ASSUMPTIONS[key],
    group: 'What-if',
    basisLabel: 'engineering estimate',
  }));
}
