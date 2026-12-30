/**
 * What ties a twin to the real world: where it stands and how public records
 * refer to it. Only buildings listed here have real-world data.
 */

export interface RealWorldSite {
  buildingId: string;
  name: string;
  latitude: number;
  longitude: number;
  /** National Weather Service observation station and forecast grid point. */
  nwsStation: string;
  nwsGrid: string;
  /** Seattle Office of Sustainability & Environment benchmarking id. */
  oseBuildingId: string;
  /** Street addresses of the block, and the structure of the twin each belongs to. */
  addresses: Array<{ street: string; structureId: string | null; structureName: string }>;
}

const SITES: RealWorldSite[] = [
  {
    buildingId: '2200-westlake',
    name: '2200 Westlake',
    latitude: 47.6178,
    longitude: -122.3383,
    nwsStation: 'KBFI',
    nwsGrid: 'SEW/125,69',
    oseBuildingId: '657',
    addresses: [
      { street: '2125 Terry Ave', structureId: 'aria', structureName: '1 Hotel Seattle' },
      { street: '2121 Terry Ave', structureId: 'aria', structureName: 'Aria residences' },
      { street: '910 Lenora St', structureId: 'arte', structureName: 'Arte' },
      { street: '900 Lenora St', structureId: 'azur', structureName: 'Azur' },
      { street: '2210 Westlake Ave', structureId: 'wfm', structureName: 'Whole Foods Market' },
      { street: '2200 Westlake Ave', structureId: 'rtl', structureName: 'Retail & block' },
      { street: '2202 Westlake Ave', structureId: 'rtl', structureName: 'Retail' },
    ],
  },
];

export function getRealWorldSite(buildingId: string): RealWorldSite | null {
  return SITES.find((s) => s.buildingId === buildingId) ?? null;
}

/** Great-circle distance in miles. */
export function distanceMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}
