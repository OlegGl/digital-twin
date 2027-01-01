// Run: npx tsx scripts/generate-newmark-tower.ts
// Generates public/buildings/newmark-tower.json and refreshes public/buildings/index.json
//
// Newmark Tower — the half block on the west side of 2nd Ave between Union St and Pike St
// in downtown Seattle, built 1991: a three-level retail podium (1401 2nd Ave, the city's
// "Pike Plaza", a Target store since 2012) under a condominium tower (1415 2nd Ave) with a
// below-grade garage.
//
// ASSUMPTION: the twin treats the tower, the store and the garage as one property under one
// management. In reality the condominium association and the retail owner are separate
// parties; the city also keeps two energy records for the block.
//
// Sources for the model:
//   - Footprints: OpenStreetMap (way 231361925 podium, way 397007169 tower part; streets
//     2nd Avenue, Pike Street, Union Street and the alley it names News Lane), converted to feet.
//   - Programme: Seattle Building Energy Benchmarking — record 26984 "Newmark Tower
//     Condominium (multifamily portion)": 24 floors, built 1991, 174,428 sq ft of homes and
//     45,590 sq ft of parking; record 34348 "Pike Plaza - Target Store": 3 floors, 103,000 sq ft.
//   - Installed systems: City of Seattle permit records (data.seattle.gov trade and electrical
//     permits for 1401 and 1415 2nd Ave):
//       · store: wired as a new Target store in 2012 (Ken Bobko Electric); four rooftop units
//         (Hermanson, 2012) and VAV boxes; refrigeration equipment with low-voltage temperature
//         sensors (Source Refrigeration & HVAC, 2011), seven more cases in 2020; a new fire
//         alarm system (Convergint with Ken Bobko, 2012); access control; anti-theft pedestals
//         at the Pike St and Union St entrances, the first-floor elevators and the third-floor
//         restrooms; Mitsubishi Electric parking elevators 1–4, freight elevators 5–6 and
//         escalators 1–4 (2011); a dock lift (2012); lighting panel LP1-2; a CVS Pharmacy sign (2016).
//       · tower: homes heated by electric baseboards, with ductless heat pumps added home by
//         home (several dozen permits, 2005–2026); a pool with its dehumidification unit and a
//         pool / spa boiler (replaced 2002, 2008 and again since); Otis elevators, two of them
//         modernised in 2013; a split system for the elevator machine room on the roof; fire
//         alarm panel replaced in 2008 (Convergint), migrated from EST3 to EST4 in 2026.
//       · garage: two 600 A feeders with six 225 A panels (2017) and Tesla Wall Connectors
//         added under four permits in 2024–26 (26, 13, 10 and 18 of them); delayed-egress
//         stair doors (2002); public "PARK" signs (2008).
//   - The tower's energy record lists no gas since 2018, the store's about 10,000 therms a year.
//   - NOT from any record, and only plausible DEMO data: every sensor, rating and size; which
//     departments sit on which store level; the number of homes per floor (ten, from the unit
//     numbers in the permits — …01 to …10, floors up to 25 with no 13th); which level is the
//     amenity level; the fuel of the pool boiler (gas assumed); the generator; equipment brands
//     no record names.
//
// Coordinates: 1 unit = 1 ft. Site frame is (east, north) from the OSM conversion about
// 47.6086, −122.3386; the app's world frame is x = east, z = −north, y = up. y = 0 is the
// lowest store level. The real site slopes from 2nd Ave down to the alley; the twin is flat.

import { SensorType, SENSOR_UNITS } from '../src/types';
import {
  BuildingConfigSchema,
  type BuildingConfig,
  type FloorConfig,
  type SensorConfig,
  type SiteFeatureConfig,
  type StructureConfig,
  type SystemConfig,
  type SystemNodeConfig,
  type SystemPipeConfig,
} from '../src/lib/buildingSchema';
import { area, floorCode, inside, scaleAbout, SHORT, spread, strip, writeBuilding, type Pt } from './twin-kit';

type FloorType = FloorConfig['type'];

const ID = 'newmark-tower';
const PFX = 'nmk';
// Shift the OSM-derived site frame so the half block is centred on the origin.
const SHIFT_E = 45;
const SHIFT_N = -15;

const r1 = (v: number) => Math.round(v * 10) / 10;
/** site (east, north) → app outline [x, z] */
const o = (pts: Pt[]): Pt[] => pts.map(([e, n]) => [r1(e + SHIFT_E), r1(-(n + SHIFT_N))]);
/** site (east, north, y) → app world position */
const w = (e: number, n: number, y: number) => ({ x: r1(e + SHIFT_E), y: r1(y), z: r1(-(n + SHIFT_N)) });

// ─── Footprints (site frame: east, north — feet) ─────────────────────────────
// Podium: the whole half block except the 1910 building at the Union St / alley corner.
const PODIUM: Pt[] = [[0.4, -161.6], [-44.8, -88.4], [-37.3, -83.7], [-84.4, -7.5], [-92.3, -12.5], [-182.6, 133.8], [-173.2, 139.6], [-174.9, 142.3], [-94.5, 195.3], [91.1, -105.3], [22.7, -147.8]];
// Tower: over the Pike St end of the podium, from the alley to 2nd Ave.
const TOWER: Pt[] = [[-170.5, 138.1], [-108.6, 37.3], [-79, 55.4], [-82.4, 61], [-66.3, 70.9], [-63.9, 67], [-36.1, 84], [-96.9, 183], [-125, 165.8], [-122.2, 161.2], [-139, 150.9], [-141.9, 155.6]];
// The podium roof south of the tower, where the store's rooftop units stand.
const PODIUM_ROOF: Pt[] = [[-78, -4], [-30, 62], [66, -94], [12, -134]];
const GARAGE = scaleAbout(PODIUM, 0.8);

const LEVEL = 18; // store floor to floor
const PODIUM_TOP = 3 * LEVEL;

// Elevator / stair cores (site frame) — risers and lift sensors sit here.
const CORE = { tower: [-105, 112] as Pt, store: [-20, 10] as Pt };

// ─── Structures ──────────────────────────────────────────────────────────────
const structures: StructureConfig[] = [
  {
    id: 'nmk', name: 'Newmark Tower', kind: 'tower', address: '1415 2nd Ave',
    description: '24-storey condominium tower of 1991 over the retail podium: an amenity level with the pool and spa, then twenty floors of homes numbered 5 to 25. Homes are all-electric — baseboard heat, with ductless heat pumps added home by home.',
    color: '#cdbfa8', glassColor: '#7fa3b4', label: w(-105, 112, 298),
    facts: {
      storeys: 24, yearBuilt: 1991, condoHomes: 'About 200 (ten to a floor, from unit numbers — not a record)', homesSqft: 174428,
      heatingCooling: 'Electric baseboards; ductless heat pumps added home by home (permits 2005–2026)',
      elevators: 'Otis, two cars modernised 2013', fireAlarm: 'Replaced 2008 (Convergint); EST3 to EST4 migration 2026',
      amenities: 'Pool and spa with dehumidification unit', energyRecord: 'Seattle benchmarking 26984 — no gas reported since 2018',
      management: 'One management for tower, store and garage (assumption of this twin)',
    },
  },
  {
    id: 'tgt', name: 'Target', kind: 'podium', address: '1401 2nd Ave',
    description: 'Three-level Target store in the podium the city records as Pike Plaza (103,000 sq ft), opened 2012 with entrances at Pike St and Union St, a CVS Pharmacy inside, four escalators and a grocery department with refrigerated cases.',
    color: '#9b8f84', glassColor: '#9cc3cf', label: w(40, -60, PODIUM_TOP + 26),
    facts: {
      levels: 3, recordedSqft: 103000, opened: 2012, pharmacy: 'CVS Pharmacy (sign permit 2016)',
      heatingCooling: 'Four rooftop units (Hermanson, 2012) with VAV boxes', refrigeratedCases: 'Source Refrigeration & HVAC (2011); seven cases added 2020',
      conveyance: 'Mitsubishi Electric: parking elevators 1–4, freight elevators 5–6, escalators 1–4 (2011); dock lift (2012)',
      fireAlarm: 'New system 2012 (Convergint / Ken Bobko Electric)', lossPrevention: 'Pedestals at both entrances, the first-floor elevators and the third-floor restrooms',
      energyRecord: 'Seattle benchmarking 34348',
    },
  },
  {
    id: 'gar', name: 'Parking Garage', kind: 'parking', address: 'Below 1401–1415 2nd Ave',
    description: 'Below-grade garage (45,590 sq ft on the city record) for residents and the public, reached from the store by four parking elevators. Tesla Wall Connectors on six dedicated 225 A panels were added stall by stall in 2024–26.',
    color: '#4b4b52', glassColor: '#4b4b52',
    facts: { recordedSqft: 45590, levels: 'Two (assumed)', evCharging: 'Tesla Wall Connectors — 67 by permit, 2024–26', evPanels: 'Two 600 A feeders, six 225 A panels (2017)', stairDoors: 'Delayed egress (2002)' },
  },
];

// ─── Floors ──────────────────────────────────────────────────────────────────
interface FloorSpec {
  structureId: string;
  zone: 'rtl' | 'gar' | 'res';
  number: number;
  name: string;
  type: FloorType;
  elevation: number;
  height: number;
  outline: Pt[]; // site frame
  sqft?: number;
  sensors: SensorSpec[];
}
type Extra = Pick<SensorConfig, 'role' | 'alarm'>;
type SensorSpec = [type: SensorType, name: string, min: number, max: number, at?: Pt, extra?: Extra];

const T = SensorType;
// Comfort zones alarm outside 62–80°F; plant and cold-storage points carry their own limits.
const hvac = (name: string, at?: Pt): SensorSpec => [T.HVAC, name, 60, 85, at, { role: 'zone-temp', alarm: { low: 62, high: 80 } }];
const temp = (name: string, min: number, max: number, role: NonNullable<Extra['role']>, alarm?: Extra['alarm'], at?: Pt): SensorSpec =>
  [T.HVAC, name, min, max, at, { role, ...(alarm ? { alarm } : {}) }];
const elecC = (name: string, max = 400, at?: Pt): SensorSpec => [T.ELECTRICAL, name, 0, max, at];
const elecR = (name: string, at?: Pt): SensorSpec => [T.ELECTRICAL, name, 0, 40, at];
const fire = (name: string, at?: Pt): SensorSpec => [T.FIRE, name, 0, 1, at];
const water = (name: string, at?: Pt, max = 20): SensorSpec => [T.WATER, name, 0, max, at];
const lift = (name: string, at?: Pt): SensorSpec => [T.ELEVATOR, name, 0, 100, at];
const sec = (name: string, at?: Pt): SensorSpec => [T.SECURITY, name, 0, 25, at];
const light = (name: string, at?: Pt): SensorSpec => [T.LIGHTING, name, 0, 800, at];
const gas = (name: string, at?: Pt): SensorSpec => [T.GAS, name, 0, 8, at];

const specs: FloorSpec[] = [];

// Garage
specs.push({
  structureId: 'gar', zone: 'gar', number: -2, name: 'Garage P2 — Resident Parking', type: 'parking',
  elevation: -22, height: 11, outline: GARAGE, sqft: 22800,
  sensors: [
    elecC('P2 Lighting & Ventilation Panel', 120), elecC('EV Panels 1–3 — Tesla Wall Connectors', 225), elecC('EV Panels 4–6 — Tesla Wall Connectors', 225),
    fire('P2 Sprinkler Flow'), fire('P2 CO / NO₂ Detection Loop'),
    water('Sump Pump Discharge'), water('Fire Pump Room Test Header'),
    sec('Resident Gate Reader'), sec('P2 Stair Door — Delayed Egress'), sec('Resident Storage Room Door'),
    light('P2 Drive Aisle'), light('P2 EV Stalls'),
  ],
});
specs.push({
  structureId: 'gar', zone: 'gar', number: -1, name: 'Garage P1 — Public & Shopper Parking', type: 'parking',
  elevation: -11, height: 11, outline: GARAGE, sqft: 22790,
  sensors: [
    elecC('P1 Lighting & Exhaust Fan Panel', 120), elecC('Garage Entry Gate & "PARK" Signs', 120),
    fire('P1 Sprinkler Flow'), fire('P1 CO / NO₂ Detection Loop'),
    sec('Garage Entry Gate — Ticket Dispenser'), sec('Garage Exit Gate — Pay Station'), sec('P1 Stair Door — Delayed Egress'), sec('Parking Elevator Lobby Camera'),
    light('P1 Drive Aisle'), light('P1 Parking Elevator Lobby'),
    lift('Parking Elevator 1 Load', [-26, 16]), lift('Parking Elevator 2 Load', [-14, 4]),
  ],
});

// Target — three store levels and the podium roof
specs.push({
  structureId: 'tgt', zone: 'rtl', number: 1, name: 'Target — Level 1: Grocery, Pharmacy & Union St Entrance', type: 'retail',
  elevation: 0, height: LEVEL, outline: PODIUM, sqft: 34340,
  sensors: [
    hvac('Grocery Aisles'), hvac('Fresh & Chilled Department'), hvac('CVS Pharmacy'), hvac('Order Pickup & Guest Services'),
    hvac('Checkout Lanes'), hvac('Union St Entrance Vestibule'), hvac('Receiving Dock'),
    // Refrigerated cases and walk-ins stand along the alley side, by the receiving dock.
    temp('Walk-In Freezer', -12, 2, 'cold-storage', { high: 5 }, [-120, 62]), temp('Frozen Food Cases', -10, 4, 'cold-storage', { high: 8 }, [-100, 30]),
    temp('Dairy & Deli Cases', 32, 42, 'cold-storage', { high: 41 }, [-70, -10]), temp('Walk-In Cooler', 30, 40, 'cold-storage', { high: 41 }, [-135, 85]),
    elecC('Target Main Service'), elecC('Refrigeration Panel', 250), elecC('Lighting Panel LP1-2', 100), elecC('Pharmacy & Checkout Panel', 100),
    fire('Fire Alarm Control Panel — Store'), fire('Sprinkler Riser Flow — Level 1'), fire('Smoke Detection — Sales Floor L1'), fire('Smoke Detection — Receiving'), fire('Pull Station — Union St Entrance'),
    water('Store Domestic Cold Water Main'), water('Grocery Case Defrost & Floor Drains'),
    sec('Union St Entrance — Anti-Theft Pedestals'), sec('First-Floor Elevators — Anti-Theft Pedestals'), sec('Receiving Dock Roll-Up'), sec('Cash Office'), sec('Pharmacy Counter Gate'),
    light('Sales Floor L1 — Grocery'), light('Sales Floor L1 — Checkout'), light('Union St Entry Canopy'),
    lift('Freight Elevator 5 Load', [-112, 50]), lift('Freight Elevator 6 Load', [-124, 70]),
  ],
});
specs.push({
  structureId: 'tgt', zone: 'rtl', number: 2, name: 'Target — Level 2: Apparel, Beauty & Pike St Entrance', type: 'retail',
  elevation: LEVEL, height: LEVEL, outline: PODIUM, sqft: 34330,
  sensors: [
    hvac('Apparel & Accessories'), hvac('Beauty & Personal Care'), hvac('Café'), hvac('Pike St Entrance Vestibule'), hvac('Fitting Rooms'), hvac('Stockroom L2'),
    elecC('Level 2 Distribution Panel', 200), elecC('Escalators 1–4 Panel', 150), elecC('Sales Floor L2 Lighting Panel', 100), elecC('Café Panel', 100),
    fire('Sprinkler Riser Flow — Level 2'), fire('Smoke Detection — Sales Floor L2'), fire('Pull Station — Pike St Entrance'),
    water('Café Water'), water('Level 2 Restrooms'),
    sec('Pike St Entrance — Anti-Theft Pedestals'), sec('Pike St Entrance Doors'), sec('Stockroom L2 Door'), sec('Escalator Landing Camera'),
    light('Sales Floor L2 — Apparel'), light('Sales Floor L2 — Beauty'), light('Pike St Entry & Bullseye Sign'),
    lift('Parking Elevator 3 Load', [-26, 16]), lift('Parking Elevator 4 Load', [-14, 4]),
  ],
});
specs.push({
  structureId: 'tgt', zone: 'rtl', number: 3, name: 'Target — Level 3: Home, Electronics & Toys', type: 'retail',
  elevation: 2 * LEVEL, height: LEVEL, outline: PODIUM, sqft: 34330,
  sensors: [
    hvac('Home & Kitchen'), hvac('Electronics'), hvac('Toys & Sporting Goods'), hvac('Team Member Break Room'), hvac('Store Offices'), hvac('Stockroom L3'),
    elecC('Level 3 Distribution Panel', 200), elecC('Sales Floor L3 Lighting Panel', 100), elecC('Electronics Display Panel', 100),
    fire('Sprinkler Riser Flow — Level 3'), fire('Smoke Detection — Sales Floor L3'), fire('Smoke Detection — Stockroom L3'),
    water('Level 3 Restrooms'), water('Break Room Water'),
    sec('Third-Floor Restrooms — Anti-Theft Pedestals'), sec('Electronics Lock-Up'), sec('Store Office Door'), sec('Stockroom L3 Door'),
    light('Sales Floor L3 — Home'), light('Sales Floor L3 — Electronics'),
  ],
});
specs.push({
  structureId: 'tgt', zone: 'rtl', number: 4, name: 'Podium Roof — Rooftop Units', type: 'mechanical',
  elevation: PODIUM_TOP, height: 10, outline: PODIUM_ROOF,
  sensors: [
    temp('RTU-1 Supply Air', 50, 70, 'process-temp'), temp('RTU-2 Supply Air', 50, 70, 'process-temp'),
    temp('RTU-3 Supply Air', 50, 70, 'process-temp'), temp('RTU-4 Supply Air', 50, 70, 'process-temp'),
    elecC('Rooftop Unit Panel', 400), elecC('Refrigeration Condenser Fans', 100),
    gas('Rooftop Unit Gas Heaters'), fire('Podium Roof Standpipe Pressure Switch'),
  ],
});

// Newmark Tower — amenity level, then twenty floors of homes labelled 5–12 and 14–25
let y = PODIUM_TOP;
specs.push({
  structureId: 'nmk', zone: 'res', number: 104, name: 'Newmark Tower — Lobby Services, Pool & Spa (L4)', type: 'lobby',
  elevation: y, height: 12, outline: TOWER,
  sensors: [
    hvac('Residents\' Lobby & Concierge'), hvac('Pool & Spa Hall'), hvac('Fitness Room'), hvac('Residents\' Lounge'),
    temp('Pool Water', 76, 88, 'process-temp'), temp('Spa Water', 96, 106, 'process-temp'),
    elecC('Tower House Panel', 200), elecC('Pool Dehumidification Unit', 100), elecR('Amenity Level Panel'),
    fire('Fire Alarm Control Panel — Tower (EST4)'), fire('Sprinkler Flow — Level 4'), fire('Smoke Detection — Amenity Level'),
    water('Tower Domestic Water Meter'), water('Pool & Spa Make-Up'),
    gas('Pool & Spa Boiler'),
    sec('1415 2nd Ave Lobby Entry'), sec('Mail & Package Room'), sec('Pool Hall Door'), sec('Stairwell Door Locks'),
    light('Residents\' Lobby'), light('Pool & Spa Hall'),
    lift('Tower Elevator 1 Load', CORE.tower), lift('Tower Elevator 2 Load', [-97, 118]),
  ],
});
y += 12;

function residentialSensors(tag: string): SensorSpec[] {
  return [
    hvac(`${tag} Corridor North`), hvac(`${tag} Corridor South`),
    elecR(`${tag} House & Unit Panel`), fire(`${tag} Corridor Smoke Detection`), fire(`${tag} Sprinkler Flow`),
    water(`${tag} Domestic Water`, undefined, 30), sec(`${tag} Elevator Lobby Reader`), light(`${tag} Corridor Lighting`),
  ];
}

const HOME_LEVELS = Array.from({ length: 21 }, (_, i) => 5 + i).filter((lvl) => lvl !== 13); // 5…25 without 13
for (const lvl of HOME_LEVELS) {
  specs.push({
    structureId: 'nmk', zone: 'res', number: 100 + lvl, name: `Newmark Residences L${lvl} (10 homes)`, type: 'residential',
    elevation: y, height: 9.5, outline: TOWER, sqft: 8720, sensors: residentialSensors(`Newmark L${lvl}`),
  });
  y += 9.5;
}
const TOWER_ROOF = y;
specs.push({
  structureId: 'nmk', zone: 'res', number: 126, name: 'Newmark Roof — Mechanical', type: 'mechanical',
  elevation: y, height: 12, outline: scaleAbout(TOWER, 0.55),
  sensors: [
    temp('Corridor Make-Up Air Unit Discharge', 55, 95, 'process-temp'), temp('Elevator Machine Room', 60, 90, 'process-temp', { high: 88 }),
    elecR('Roof Mechanical Panel'), elecC('Elevator Machine Room Feeder', 200),
    water('Booster Pump Discharge'), fire('Roof Standpipe Pressure Switch'),
  ],
});

// ─── Build floors + sensors ──────────────────────────────────────────────────
const floors: FloorConfig[] = specs
  .sort((a, b) => a.number - b.number)
  .map((s) => {
    const auto = s.sensors.filter((x) => !x[4]);
    const pts = spread(s.outline, auto.length);
    let autoIdx = 0;
    const counts: Partial<Record<SensorType, number>> = {};
    const sensors: SensorConfig[] = s.sensors.map(([type, name, min, max, at, extra]) => {
      const p = at ?? pts[autoIdx++];
      if (!inside(p, s.outline)) throw new Error(`Sensor "${name}" is outside floor ${s.number}`);
      const n = (counts[type] = (counts[type] ?? 0) + 1);
      return {
        id: `${PFX}-${s.zone}-${floorCode(s.number)}-${SHORT[type]}-${n}`,
        name, type, position: w(p[0], p[1], s.elevation + s.height / 2),
        unit: SENSOR_UNITS[type], min, max, status: 'normal', ...extra,
      };
    });
    return {
      id: `${PFX}-${floorCode(s.number)}`,
      number: s.number, name: s.name, type: s.type, height: s.height,
      outline: o(s.outline), sqft: s.sqft ?? Math.round(area(s.outline) / 10) * 10,
      structureId: s.structureId, elevation: s.elevation, sensors,
    };
  });

// ─── MEP systems ─────────────────────────────────────────────────────────────
const yOf = (num: number, frac = 0.85) => {
  const f = floors.find((x) => x.number === num);
  if (!f) throw new Error(`no floor ${num}`);
  return (f.elevation ?? 0) + f.height * frac;
};

function makeSystem(type: SensorType) {
  const nodes: SystemNodeConfig[] = [];
  const pipes: SystemPipeConfig[] = [];
  const short = SHORT[type];
  const node = (
    key: string, name: string, nodeType: SystemNodeConfig['nodeType'], at: Pt, floor: number,
    description: string, sp: Record<string, string | number>,
  ) => {
    const position = w(at[0], at[1], yOf(floor));
    nodes.push({ id: `${PFX}-${short}-${key}`, name, systemType: type, nodeType, position, floor, description, specs: sp, status: 'normal' });
  };
  const pipe = (from: string, to: string, diameter: number, label?: string) => {
    const a = nodes.find((n) => n.id === `${PFX}-${short}-${from}`);
    const b = nodes.find((n) => n.id === `${PFX}-${short}-${to}`);
    if (!a || !b) throw new Error(`pipe ${type} ${from}→${to}: missing node`);
    pipes.push({
      id: `${PFX}-${short}-p-${from}-${to}`, systemType: type, fromNode: a.id, toNode: b.id,
      waypoints: [[a.position.x, a.position.y, a.position.z], [b.position.x, b.position.y, b.position.z]],
      diameter, ...(label ? { label } : {}),
    });
  };
  return { nodes, pipes, node, pipe, build: (): SystemConfig => ({ type, nodes, pipes }) };
}

const off = (p: Pt, de: number, dn: number): Pt => [p[0] + de, p[1] + dn];

function electrical(): SystemConfig {
  const s = makeSystem(T.ELECTRICAL);
  const c = CORE.tower;
  s.node('src', 'Seattle City Light Service Vault', 'source', [40, -105], -2, 'Utility service to the half block, 480/277V 3-phase, with separate services for the store and the tower.', { voltage: '480/277V', phase: '3-phase', utility: 'Seattle City Light', services: 2 });
  s.node('swgr', 'Main Switchgear Room', 'equipment', [15, -80], -2, 'Service-entrance switchgear with utility metering for the store, the tower and the garage.', { amperage: 4000, voltage: '480/277V', sections: 5 });
  s.node('gar', 'Garage Panel GP', 'panel', [-30, -10], -2, 'Garage lighting, exhaust fans, gates and the illuminated "PARK" signs.', { amperage: 400, voltage: '480/277V' });
  s.node('ev', 'EV Charging Panels 1–6', 'terminal', [-80, 55], -2, 'Six 225 A panels on two 600 A feeders (2017) serving the Tesla Wall Connectors owners have added stall by stall — 67 by permit between 2024 and 2026.', { panels: 6, panelAmperage: 225, feeders: '2 × 600 A', wallConnectors: 67 });
  s.node('tgt-meter', 'Target Utility Meter', 'meter', [30, -70], 1, 'Dedicated service for the store, wired new in 2012.', { amperage: 3000, voltage: '480/277V' });
  s.node('tgt-msb', 'Target Main Switchboard', 'panel', [-60, 20], 1, 'Store main distribution: refrigeration, rooftop units, escalators and lighting on all three levels.', { amperage: 3000, voltage: '480/277V', sections: 4 });
  s.node('tgt-ref', 'Refrigeration Panel', 'panel', [-105, 55], 1, 'Feeds the grocery refrigeration equipment (2011); five circuits for more refrigerators were added in 2021.', { amperage: 600 });
  s.node('tgt-lp1', 'Lighting Panel LP1-2', 'terminal', [10, -40], 1, 'Level 1 sales-floor lighting.', { amperage: 225, voltage: '277V' });
  s.node('tgt-l2', 'Level 2 Distribution', 'panel', CORE.store, 2, 'Level 2 sales floor, café and the four escalators.', { amperage: 800, voltage: '480/277V' });
  s.node('tgt-esc', 'Escalators 1–4', 'terminal', [5, -15], 2, 'Four Mitsubishi Electric escalators linking the three store levels (2011).', { escalators: 4, make: 'Mitsubishi Electric' });
  s.node('tgt-l3', 'Level 3 Distribution', 'panel', CORE.store, 3, 'Level 3 sales floor, offices and stockroom.', { amperage: 800, voltage: '480/277V' });
  s.node('tgt-rtu', 'Rooftop Unit Panel', 'terminal', [5, -40], 4, 'Four rooftop units and the refrigeration condenser fans on the podium roof.', { amperage: 800, voltage: '480V' });
  s.node('nmk-msb', 'Tower Service & Meter Centre', 'panel', off(c, 8, -8), 104, 'Residential service with a meter for each home; the homes are all-electric.', { amperage: 3000, voltage: '208/120V', meters: 200 });
  s.node('nmk-ats', 'Life-Safety ATS', 'junction', off(c, -8, 6), 104, 'Automatic transfer switch for emergency lighting, the fire alarm and one elevator.', { amperage: 400, transferSec: 10 });
  s.node('gen', 'Emergency Generator', 'equipment', [-110, 80], -1, 'Standby generator for life safety in the tower and the garage. Demo equipment: no public record names it.', { kw: 350, fuel: 'Diesel', evidence: 'Assumed' });
  s.node('nmk-r1', 'Tower Riser — Level 12', 'riser', c, 112, 'Riser tap for the homes on levels 5–12.', { amperage: 1600, floorsServed: 8 });
  s.node('nmk-r2', 'Tower Riser — Level 20', 'riser', c, 120, 'Riser tap for the homes on levels 14–25.', { amperage: 1600, floorsServed: 12 });
  s.node('nmk-roof', 'Roof Mechanical Panel', 'terminal', c, 126, 'Elevator machine room, its split system, the corridor make-up air unit and the booster pump.', { amperage: 400, voltage: '208V' });
  s.pipe('src', 'swgr', 1.8, 'Service lateral');
  s.pipe('swgr', 'gar', 0.8); s.pipe('gar', 'ev', 0.8, 'EV feeders');
  s.pipe('swgr', 'tgt-meter', 1.5, 'Target service'); s.pipe('tgt-meter', 'tgt-msb', 1.5);
  s.pipe('tgt-msb', 'tgt-ref', 1); s.pipe('tgt-msb', 'tgt-lp1', 0.6); s.pipe('tgt-msb', 'tgt-l2', 1); s.pipe('tgt-l2', 'tgt-esc', 0.6);
  s.pipe('tgt-l2', 'tgt-l3', 1); s.pipe('tgt-l3', 'tgt-rtu', 1);
  s.pipe('swgr', 'nmk-msb', 1.5, 'Tower service'); s.pipe('nmk-msb', 'nmk-ats', 0.8); s.pipe('gen', 'nmk-ats', 0.8, 'Emergency feeder');
  s.pipe('nmk-msb', 'nmk-r1', 1.5, 'Bus riser'); s.pipe('nmk-r1', 'nmk-r2', 1.5); s.pipe('nmk-r2', 'nmk-roof', 1);
  return s.build();
}

function hvacSystem(): SystemConfig {
  const s = makeSystem(T.HVAC);
  const c = CORE.tower;
  s.node('rtu', 'Rooftop Units RTU-1 to RTU-4', 'source', [0, -45], 4, 'Four packaged rooftop units on the podium roof that heat (gas) and cool the store (Hermanson, 2012).', { units: 4, heating: 'Natural gas', installer: 'Hermanson (2012)' });
  s.node('vav3', 'Level 3 VAV Boxes', 'terminal', [-5, -30], 3, 'Variable-air-volume boxes on the supply duct from the rooftop units.', { level: 3 });
  s.node('vav2', 'Level 2 VAV Boxes', 'terminal', [-5, -30], 2, 'Variable-air-volume boxes; two more were added in 2012.', { level: 2 });
  s.node('vav1', 'Level 1 VAV Boxes', 'terminal', [-5, -30], 1, 'Variable-air-volume boxes for the grocery level.', { level: 1 });
  s.node('rack', 'Refrigeration Rack', 'equipment', [-118, 60], 1, 'Compressor rack for the grocery cases and walk-ins (Source Refrigeration & HVAC, 2011), with low-voltage temperature sensors on the cases.', { installer: 'Source Refrigeration & HVAC (2011)' });
  s.node('cases', 'Refrigerated Cases & Walk-Ins', 'terminal', [-85, 10], 1, 'Display cases, the walk-in cooler and the walk-in freezer; seven cases were added in 2020 without changing the rack.', { casesAdded2020: 7 });
  s.node('cond', 'Refrigeration Condenser', 'terminal', [-45, 20], 4, 'Air-cooled condenser on the podium roof.', { fans: 6 });
  s.node('gar-ef', 'Garage Exhaust Fans', 'equipment', [20, -70], -2, 'CO / NO₂-controlled exhaust fans.', { fans: 2, control: 'CO / NO₂ demand' });
  s.node('gar-p1', 'P1 Exhaust Plenum', 'terminal', [-40, 30], -1, 'Upper garage level exhaust pick-up.', { level: 'P1' });
  s.node('mau', 'Corridor Make-Up Air Unit', 'source', off(c, 6, 6), 126, 'Rooftop unit that supplies tempered outdoor air to the residential corridors.', { heating: 'Electric' });
  s.node('mid', 'Corridor Supply Riser', 'riser', off(c, 6, 6), 115, 'Corridor supply riser with fire / smoke dampers at each floor.', { floorsServed: 20 });
  s.node('l4', 'Amenity Level Air Handler', 'terminal', off(c, 6, 6), 104, 'Lobby, lounge and fitness room.', { level: 4 });
  s.node('pool-dh', 'Pool Dehumidification Unit', 'equipment', off(c, -30, 12), 104, 'Dehumidifier for the pool hall, replaced like for like in 2012.', { replaced: 2012 });
  s.node('pool', 'Pool & Spa Hall', 'terminal', off(c, -45, 22), 104, 'Supply and return for the pool and spa hall.', { level: 4 });
  s.node('emr', 'Elevator Machine Room Split System', 'equipment', off(c, -6, -4), 126, 'Three-ton ductless split that cools the elevator machine room (installed 2009, replaced 2018).', { tons: 3, replaced: 2018 });
  s.node('homes', 'In-Home Heating & Ductless Heat Pumps', 'terminal', off(c, -14, 4), 115, 'Each home heats itself: electric baseboards since 1991, and a ductless heat pump in a growing number of homes (several dozen permits, 2005–2026). Nothing central to lose.', { central: 'None', baseboards: 'Electric' });
  s.pipe('rtu', 'vav3', 1.8, 'Supply duct'); s.pipe('vav3', 'vav2', 1.5); s.pipe('vav2', 'vav1', 1.5);
  s.pipe('rack', 'cases', 0.8, 'Refrigerant'); s.pipe('rack', 'cond', 0.8, 'Refrigerant discharge');
  s.pipe('gar-ef', 'gar-p1', 1.8, 'Exhaust duct');
  s.pipe('mau', 'mid', 1.5, 'Corridor supply'); s.pipe('mid', 'l4', 1.5);
  s.pipe('pool-dh', 'pool', 1, 'Pool hall air');
  return s.build();
}

function waterSystem(): SystemConfig {
  const s = makeSystem(T.WATER);
  const c = CORE.tower;
  s.node('src', 'SPU Water Service (2nd Ave)', 'source', [55, -80], -2, 'Seattle Public Utilities combined domestic and fire service from the 2nd Ave main.', { sizeIn: 8, utility: 'Seattle Public Utilities' });
  s.node('meter', 'Water Meter Vault', 'meter', [40, -65], -2, 'Domestic meters for the store and the tower, and a detector check on the fire line.', { domesticMeters: 2, sizeIn: 6 });
  s.node('bfp', 'Backflow Preventers', 'valve', [20, -45], -2, 'Reduced-pressure backflow assemblies, tested annually.', { type: 'RPBA', assemblies: 2 });
  s.node('main', 'Domestic Water Header', 'junction', [-20, 0], -2, 'Garage-level distribution header.', { sizeIn: 6 });
  s.node('fp', 'Fire Pump', 'equipment', [-60, 50], -2, 'Fire pump feeding the standpipe and sprinkler risers of the tower and the store.', { driver: 'Electric' });
  s.node('tgt', 'Target Domestic Water', 'terminal', [-40, 0], 1, 'Store domestic water, café, restrooms and case defrost drains.', { sizeIn: 3 });
  s.node('tgt3', 'Level 3 Restrooms & Break Room', 'terminal', [-40, 0], 3, 'Guest restrooms on the third floor and the team break room.', { level: 3 });
  s.node('bp', 'Tower Booster Pump Skid', 'equipment', off(c, -8, -8), -1, 'Variable-speed booster lifting domestic water to the tower.', { pumps: 2 });
  s.node('mid', 'Tower Riser — Level 12 PRV Station', 'valve', off(c, -8, -8), 112, 'Pressure-reducing station between the lower and upper zones.', { zones: 2 });
  s.node('top', 'Tower Upper Riser', 'terminal', off(c, -8, -8), 122, 'Domestic riser to the upper homes; each home has its own electric water heater.', { waterHeaters: 'Electric, in each home' });
  s.node('pool', 'Pool & Spa Fill & Filtration', 'terminal', off(c, -40, 16), 104, 'Make-up water, filtration and the spa on the amenity level.', { level: 4 });
  s.pipe('src', 'meter', 1.5, '8" service'); s.pipe('meter', 'bfp', 1.5); s.pipe('bfp', 'main', 1.5); s.pipe('bfp', 'fp', 1.5, 'Fire service');
  s.pipe('main', 'tgt', 0.8); s.pipe('tgt', 'tgt3', 0.6);
  s.pipe('main', 'bp', 1); s.pipe('bp', 'pool', 0.6); s.pipe('bp', 'mid', 1); s.pipe('mid', 'top', 0.8);
  return s.build();
}

function gasSystem(): SystemConfig {
  const s = makeSystem(T.GAS);
  const c = CORE.tower;
  s.node('src', 'PSE Gas Service (2nd Ave)', 'source', [60, -70], -1, 'Puget Sound Energy service from the 2nd Ave main.', { utility: 'Puget Sound Energy' });
  s.node('meter', 'Gas Meter Room', 'meter', [35, -55], 1, 'Meters for the store and the tower, with a seismic shut-off valve. The store reports about 10,000 therms a year to the city.', { meters: 2, seismicValve: 'Yes' });
  s.node('rtu', 'Rooftop Unit Gas Heaters', 'terminal', [0, -50], 4, 'Gas heat sections of the four rooftop units — the store\'s only gas use.', { units: 4 });
  s.node('pool', 'Pool & Spa Boiler', 'equipment', off(c, -34, 8), 104, 'Boiler for the pool and spa, replaced like for like in 2002, 2008 and again since (Auburn Mechanical). Gas is assumed: the permits do not give the fuel, and the tower\'s energy record lists no gas since 2018.', { fuel: 'Assumed natural gas', evidence: 'Boiler: permits. Fuel: assumed' });
  s.pipe('src', 'meter', 1, 'Service'); s.pipe('meter', 'rtu', 0.7, 'Target'); s.pipe('meter', 'pool', 0.5, 'Tower');
  return s.build();
}

// ─── Site context (streets, entries) ─────────────────────────────────────────
const features: SiteFeatureConfig[] = [];
const feat = (id: string, name: string, kind: SiteFeatureConfig['kind'], outline: Pt[], elevation: number, height: number, label = false) =>
  features.push({ id: `${PFX}-site-${id}`, name, kind, outline: o(outline), elevation, height, ...(label ? { label: true } : {}) });

const roads: [string, string, Pt[], number][] = [
  ['second', '2nd Ave', [[-200, 443], [-81.6, 251.2], [145, -113.3], [265, -307]], 66],
  ['pike', 'Pike St', [[-330, 97], [-211.8, 170.5], [-81.6, 251.2], [60, 343]], 56],
  ['union', 'Union St', [[-120, -279.5], [12.4, -195.6], [145, -113.3], [285, -27]], 56],
  ['alley', 'Alley (News Lane)', [[12.4, -195.6], [-146.5, 63.8], [-211.8, 170.5]], 16],
];
for (const [id, name, line, width] of roads) {
  // One label per street: on the stretch beside the block (the alley has two stretches, the others three).
  strip(line, width).forEach((q, i) => feat(`${id}-${i}`, name, 'road', q, -0.4, 0.5, i === (id === 'alley' ? 0 : 1)));
}
feat('pike-entry', 'Pike St Entrance', 'canopy', [[-150, 160], [-108, 188], [-103, 180], [-145, 152]].map(([e, n]) => [e - 6, n + 9] as Pt), LEVEL + 14, 1);
feat('union-entry', 'Union St Entrance', 'canopy', [[30, -146], [84, -112], [89, -120], [35, -154]], 14, 1);
feat('podium-roof', 'Podium Roof', 'plaza', scaleAbout(PODIUM_ROOF, 1.12), PODIUM_TOP, 0.6, true);

// ─── Assemble + validate ─────────────────────────────────────────────────────
const stamp = '2027-01-01T00:00:00.000Z';
const config: BuildingConfig = BuildingConfigSchema.parse({
  id: ID,
  name: 'Newmark Tower',
  address: '1415 2nd Ave, Seattle, WA 98101',
  type: 'mixed-use',
  createdAt: stamp,
  updatedAt: stamp,
  defaultView: { cameraPosition: [430, 330, -250], cameraTarget: [0, 110, 0] },
  structures,
  site: { features },
  floors,
  systems: [electrical(), hvacSystem(), waterSystem(), gasSystem()],
});

// Sanity checks
const ids = new Set<string>();
const uniq = (id: string) => { if (ids.has(id)) throw new Error(`duplicate id ${id}`); ids.add(id); };
config.floors.forEach((f) => { uniq(f.id); f.sensors.forEach((s) => uniq(s.id)); });
config.systems.forEach((s) => { s.nodes.forEach((n) => uniq(n.id)); s.pipes.forEach((p) => uniq(p.id)); });
if (new Set(config.floors.map((f) => f.number)).size !== config.floors.length) throw new Error('floor numbers must be unique');
if (!inside(CORE.tower, TOWER)) throw new Error('tower core is outside the tower footprint');
if (!inside(CORE.store, PODIUM)) throw new Error('store core is outside the podium footprint');
for (const p of TOWER) {
  // The tower stands on the podium: every corner must be on it (or within a foot of its edge).
  if (!inside(p, scaleAbout(PODIUM, 1.02))) throw new Error(`tower corner ${p} is off the podium`);
}

writeBuilding(config);

const sensorCount = config.floors.reduce((n, f) => n + f.sensors.length, 0);
const sqft = (structureId: string, type?: FloorType) =>
  config.floors.filter((f) => f.structureId === structureId && (!type || f.type === type)).reduce((n, f) => n + f.sqft, 0);
console.log(`Newmark Tower generated: ${config.floors.length} floors, ${sensorCount} sensors, ` +
  `${config.systems.reduce((n, s) => n + s.nodes.length, 0)} MEP nodes, ${config.systems.reduce((n, s) => n + s.pipes.length, 0)} pipes`);
console.log(`  Podium plate: ${Math.round(area(PODIUM)).toLocaleString()} sf · store ${sqft('tgt', 'retail').toLocaleString()} sf (city record 103,000)`);
console.log(`  Tower plate: ${Math.round(area(TOWER)).toLocaleString()} sf · homes ${sqft('nmk', 'residential').toLocaleString()} sf (city record 174,428)`);
console.log(`  Garage: ${sqft('gar').toLocaleString()} sf (city record 45,590) · tower roof ${TOWER_ROOF} ft`);
