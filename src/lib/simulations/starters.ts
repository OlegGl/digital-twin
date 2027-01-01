/**
 * The starter simulations: the six presets of the old what-if page
 * (`WHATIF_PRESETS`) as saved simulations — same names, the same hints as
 * descriptions, the same effect, each from now for 48 hours. They are created
 * once per tenant and building; after that they are ordinary simulations.
 */
import { DEFAULT_WHATIF_HOURS, WHATIF_PRESETS } from '@/lib/whatif/changes';
import type { SimulationItem, SimulationWindow } from './types';

export interface StarterSimulation {
  starterKey: string;
  name: string;
  description: string;
  window: SimulationWindow;
  items: SimulationItem[];
}

const ITEMS: Record<string, SimulationItem[]> = {
  'cold-snap-2-boilers': [
    { id: 'weather', type: 'weather', design: 'cold-snap' },
    { id: 'boilers', type: 'control', control: 'boilersOut', value: 2 },
  ],
  'cold-snap-4-boilers': [
    { id: 'weather', type: 'weather', design: 'cold-snap' },
    { id: 'boilers', type: 'control', control: 'boilersOut', value: 4 },
  ],
  'heat-wave-half-rejection': [
    { id: 'weather', type: 'weather', design: 'heat-wave' },
    { id: 'rejection', type: 'control', control: 'heatRejectionPct', value: 50 },
  ],
  'six-more-chargers': [{ id: 'chargers', type: 'control', control: 'extraEvChargers', value: 6 }],
  'sold-out-weekend': [
    { id: 'hotel', type: 'control', control: 'occupancy.hotel', value: 130 },
    { id: 'shops', type: 'control', control: 'occupancy.shops', value: 120 },
  ],
  'lose-boiler-tonight': [{ id: 'boiler', type: 'control', control: 'boilersOut', value: 1, when: { kind: 'tonight' } }],
};

/** In the order the old page offered them. */
export const STARTER_SIMULATIONS: StarterSimulation[] = WHATIF_PRESETS.map((preset) => {
  const items = ITEMS[preset.id];
  if (!items) throw new Error(`No starter simulation for the preset "${preset.id}"`);
  return {
    starterKey: preset.id,
    name: preset.label,
    description: preset.hint,
    window: { start: { kind: 'now' }, length: { value: DEFAULT_WHATIF_HOURS, unit: 'hours' } },
    items,
  };
});
