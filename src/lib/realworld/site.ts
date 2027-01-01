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
  /**
   * Seattle Office of Sustainability & Environment benchmarking records that
   * together cover the site. Most sites have one; a site whose parts report
   * separately (a tower and the store under it) lists each, and their years are
   * added up.
   */
  energyRecords: Array<{ oseBuildingId: string; label: string }>;
  /** What a reader should know before reading the reported energy of this site. */
  energyNote: string;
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
    energyRecords: [{ oseBuildingId: '657', label: 'Whole block' }],
    energyNote:
      'One yearly report covers the whole block; there is no split by tower. Reported electricity roughly halves between 2019 and 2021 while the score jumps, which looks like a change in which meters are reported rather than a real saving — read the totals with that in mind.',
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
  {
    buildingId: 'newmark-tower',
    name: 'Newmark Tower',
    latitude: 47.6086,
    longitude: -122.3386,
    nwsStation: 'KBFI',
    nwsGrid: 'SEW/124,68',
    energyRecords: [
      { oseBuildingId: '26984', label: 'Newmark Tower (homes)' },
      { oseBuildingId: '34348', label: 'Target store (Pike Plaza)' },
    ],
    energyNote:
      'The tower and the store report separately; the figures here are the two reports added together, so there is no combined ENERGY STAR score. The tower reports no gas from 2018 on and about half the electricity of the years before, which looks like a change in what is reported rather than a real saving. The store opened in 2012, and its first reported years are low.',
    addresses: [
      { street: '1415 2nd Ave', structureId: 'nmk', structureName: 'Newmark Tower' },
      { street: '1401 2nd Ave', structureId: 'tgt', structureName: 'Target' },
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
