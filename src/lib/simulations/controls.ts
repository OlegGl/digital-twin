/**
 * The controls a simulation can set: what each is called, its range, what the
 * baseline has, and how items for the same control combine when they overlap
 * in time. Pure.
 *
 * How overlapping items combine, per 15-minute step:
 *  - boilersOut            ADD UP, together with boilers of equipment items; at most every boiler of the block.
 *  - heatRejectionPct      MULTIPLY (two items at 50 % leave 25 %), together with the shares equipment items leave.
 *  - extraEvChargers       ADD UP.
 *  - occupancy.*           the LAST item in the list that applies at the step wins.
 *  - setpoint.*            the LAST item in the list that applies at the step wins.
 *
 * The setpoints are the ones the behaviour model really has (its assumptions
 * table): the two loop setpoints and the two indoor temperatures. Their ranges
 * keep the low one below the high one and both inside the heat pumps' limits.
 */
import { ASSUMPTIONS, type AssumptionValues } from '@/lib/model/assumptions';
import type { CatalogControl, ControlKey } from './types';

const A = ASSUMPTIONS;

export function controlDefs(values: Pick<AssumptionValues, 'boilerCount' | 'evChargerCount' | 'loopLowF' | 'loopHighF' | 'heatingSetpointF' | 'coolingSetpointF'>): CatalogControl[] {
  const occupancy = (key: ControlKey, label: string, help: string): CatalogControl => ({
    key, label, group: 'Use of the space', unit: '%', min: 0, max: 150, step: 5, default: 100, help, combine: 'last',
  });
  return [
    {
      key: 'boilersOut', label: 'Boilers out of service', group: 'Plant', unit: 'boilers', min: 0, max: values.boilerCount, step: 1, default: 0,
      help: `How many of the ${values.boilerCount} loop boilers cannot fire. Adds to boilers taken out as equipment.`, combine: 'add',
    },
    {
      key: 'heatRejectionPct', label: 'Heat rejection in service', group: 'Plant', unit: '%', min: 0, max: 100, step: 5, default: 100,
      help: 'Share of the installed heat-rejection capacity that is running.', combine: 'multiply',
    },
    {
      key: 'extraEvChargers', label: 'Extra EV fast chargers', group: 'Plant', unit: 'chargers', min: 0, max: 100, step: 1, default: 0,
      help: `DC fast chargers added to the ${values.evChargerCount} in the garage.`, combine: 'add',
    },
    occupancy('occupancy.hotel', 'Hotel use', 'Use of the hotel floors, percent of a typical day.'),
    occupancy('occupancy.homes', 'Use of the homes', 'Use of the homes, percent of a typical day.'),
    occupancy('occupancy.shops', 'Use of the shops', 'Use of the grocery and the shops, percent of a typical day.'),
    {
      key: 'setpoint.loopLowF', label: 'Loop low setpoint', group: 'Setpoints', unit: '°F', min: 50, max: 75, step: 1, default: values.loopLowF,
      help: `The loop temperature the boilers hold (${A.loopLowF.value} °F in the plant drawings).`, combine: 'last',
    },
    {
      key: 'setpoint.loopHighF', label: 'Loop high setpoint', group: 'Setpoints', unit: '°F', min: 80, max: 100, step: 1, default: values.loopHighF,
      help: `The loop temperature heat rejection holds (${A.loopHighF.value} °F in the plant drawings).`, combine: 'last',
    },
    {
      key: 'setpoint.heatingF', label: 'Indoor temperature when heating', group: 'Setpoints', unit: '°F', min: 60, max: 72, step: 1, default: values.heatingSetpointF,
      help: 'The indoor temperature the spaces are heated to.', combine: 'last',
    },
    {
      key: 'setpoint.coolingF', label: 'Indoor temperature when cooling', group: 'Setpoints', unit: '°F', min: 72, max: 85, step: 1, default: values.coolingSetpointF,
      help: 'The indoor temperature the spaces are cooled to.', combine: 'last',
    },
  ];
}

/** Controls that take whole numbers only. */
export const WHOLE_NUMBER_CONTROLS: ReadonlySet<ControlKey> = new Set<ControlKey>(['boilersOut', 'extraEvChargers']);

/** A control's value in a few words: "2 boilers out", "Heat rejection at 50 %", "Loop low setpoint 60 °F". */
export function controlLabel(key: ControlKey, value: number): string {
  switch (key) {
    case 'boilersOut': return `${value} boiler${value === 1 ? '' : 's'} out`;
    case 'heatRejectionPct': return `Heat rejection at ${value} %`;
    case 'extraEvChargers': return `+${value} EV charger${value === 1 ? '' : 's'}`;
    case 'occupancy.hotel': return `Hotel use ${value} %`;
    case 'occupancy.homes': return `Use of the homes ${value} %`;
    case 'occupancy.shops': return `Use of the shops ${value} %`;
    case 'setpoint.loopLowF': return `Loop low setpoint ${value} °F`;
    case 'setpoint.loopHighF': return `Loop high setpoint ${value} °F`;
    case 'setpoint.heatingF': return `Heat indoors to ${value} °F`;
    case 'setpoint.coolingF': return `Cool indoors to ${value} °F`;
  }
}
