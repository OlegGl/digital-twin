// Run: npx tsx scripts/generate-2200-westlake.ts
// Generates public/buildings/2200-westlake.json and refreshes public/buildings/index.json
//
// 2200 Westlake — full-block mixed-use complex in Seattle's Denny Triangle
// (Denny Way / Westlake Ave / 9th Ave / Lenora St). Opened 2006, Vulcan Real Estate +
// Milliken Developments, architect Callison / Collins Woerman, built by Turner.
//
// Sources for the model:
//   - Footprints: OpenStreetMap building outlines (ways 223927923 hotel, 223927912 ARTE,
//     390512473 AZUR, 385177278 retail), simplified and converted to feet.
//   - Programme: Vulcan / Weingarten / Kimco property pages, 1 Hotel Seattle press release,
//     condo listings (tower names, storeys, unit counts).
//   - Installed systems: City of Seattle permit records (data.seattle.gov trade and electrical
//     permits for 2200/2210 Westlake Ave, 2121/2125 Terry Ave, 900/910 Lenora St) — a
//     water-source heat pump condenser loop with gas boilers (McKinstry, Holaday-Parks 2005–06),
//     no chiller and no district steam; ThyssenKrupp elevators (ten traction, three hydraulic,
//     two escalators), cars 1–9 being modernised by Mitsubishi Electric in 2026; Whole Foods
//     refrigeration racks A and B with a Micro Thermo (Parker) store controller; EVgo fast
//     chargers at Whole Foods. Brands that no public record names (BMS, fire alarm panel,
//     access control, generator) are left unnamed.
//   - Sensors, ratings and sizes are plausible DEMO data, not as-built information. The
//     "Chilled Water Supply" point and the chiller node exist only for the chiller-degradation
//     demo scenario (docs/MONITORING_SCENARIOS.md); the real block has no chiller.
//
// Coordinates: 1 unit = 1 ft. Site frame is (east, north) from the OSM conversion; the
// app's world frame is x = east, z = -north (so north is "into the screen"), y = up.
// y = 0 is the Westlake Ave sidewalk; the motor court / Terry Ave level is y = 20.

import * as fs from 'fs';
import * as path from 'path';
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

type Pt = [number, number];
type FloorType = FloorConfig['type'];

const ID = '2200-westlake';
const PFX = 'w22';
// Shift the OSM-derived site frame so the block is centred on the origin.
const SHIFT_E = -45;
const SHIFT_N = 36;
const PLAZA = 20; // elevation of the motor court / tower ground floors

const r1 = (v: number) => Math.round(v * 10) / 10;
/** site (east, north) → app outline [x, z] */
const o = (pts: Pt[]): Pt[] => pts.map(([e, n]) => [r1(e + SHIFT_E), r1(-(n + SHIFT_N))]);
/** site (east, north, y) → app world position */
const w = (e: number, n: number, y: number) => ({ x: r1(e + SHIFT_E), y: r1(y), z: r1(-(n + SHIFT_N)) });

// ─── Geometry helpers ────────────────────────────────────────────────────────
function area(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

function centroid(poly: Pt[]): Pt {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const f = x1 * y2 - x2 * y1;
    a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
  }
  return [cx / (3 * a), cy / (3 * a)];
}

function inside(p: Pt, poly: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function distToEdges(p: Pt, poly: Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy)));
  }
  return best;
}

function scaleAbout(poly: Pt[], s: number, c: Pt = centroid(poly)): Pt[] {
  return poly.map(([x, y]) => [c[0] + (x - c[0]) * s, c[1] + (y - c[1]) * s]);
}

/** Circular arc from a to c passing through b, sampled into `n` segments (inclusive ends). */
function arc(a: Pt, b: Pt, c: Pt, n: number): Pt[] {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const sq = (p: Pt) => p[0] * p[0] + p[1] * p[1];
  const ux = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d;
  const uy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
  const rad = Math.hypot(a[0] - ux, a[1] - uy);
  const ang = (p: Pt) => Math.atan2(p[1] - uy, p[0] - ux);
  const a0 = ang(a);
  const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccwToB = norm(ang(b) - a0);
  const ccwToC = norm(ang(c) - a0);
  const sweep = ccwToB < ccwToC ? ccwToC : ccwToC - 2 * Math.PI;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = a0 + (sweep * i) / n;
    return [ux + rad * Math.cos(t), uy + rad * Math.sin(t)] as Pt;
  });
}

/** k well-spread interior points (deterministic farthest-point sampling on a grid). */
function spread(poly: Pt[], k: number, margin = 9): Pt[] {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const cands: Pt[] = [];
  let m = margin;
  while (cands.length < k * 3 && m >= 2) {
    cands.length = 0;
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 6) {
      for (let y = Math.min(...ys); y <= Math.max(...ys); y += 6) {
        const p: Pt = [x, y];
        if (inside(p, poly) && distToEdges(p, poly) >= m) cands.push(p);
      }
    }
    m -= 2;
  }
  if (cands.length === 0) return Array.from({ length: k }, () => centroid(poly));
  const c = centroid(poly);
  const picked: Pt[] = [];
  let first = cands[0];
  for (const p of cands) if (Math.hypot(p[0] - c[0], p[1] - c[1]) < Math.hypot(first[0] - c[0], first[1] - c[1])) first = p;
  picked.push(first);
  while (picked.length < k) {
    let best = cands[0], bestD = -1;
    for (const p of cands) {
      const dmin = Math.min(...picked.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])));
      if (dmin > bestD) { bestD = dmin; best = p; }
    }
    picked.push(best);
  }
  return picked;
}

/** Buffer a polyline into one quad per segment (for streets). */
function strip(line: Pt[], width: number): Pt[][] {
  const quads: Pt[][] = [];
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i];
    const [bx, by] = line[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const nx = (-(by - ay) / len) * (width / 2);
    const ny = ((bx - ax) / len) * (width / 2);
    quads.push([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]);
  }
  return quads;
}

// ─── Footprints (site frame: east, north — feet) ─────────────────────────────
// Aria tower: wedge between Denny Way and the motor court; the south face is the long
// curved curtain wall that looks over the court.
const ARIA_ARC = arc([104, 30], [-22, 49], [-70, 97], 10);
const ARIA_TOWER: Pt[] = [[-70, 161], [12, 160.5], [125, 62], ...ARIA_ARC];
const ARIA_UPPER = scaleAbout(ARIA_TOWER, 0.9); // penthouse setback, levels 17–18
// Hotel base = tower + west wing (restaurant, back of house); the wing's roof is the event terrace.
const HOTEL_L1: Pt[] = [[-172, 162], [12, 160.5], [125, 62], ...ARIA_ARC, [-160, 97], [-163, 108.5], [-168.5, 117], [-173, 127], [-177, 137.6], [-179.5, 150], [-179.7, 159]];
// Whole Foods: Westlake-level floor plate under the hotel base and the motor court.
const WFM: Pt[] = [[-172, 162], [12, 160.5], [125, 62], [104, 30], [108, -22], [46, -62], [-45, -23], [-91, 17], [-110, 60], [-160, 97], [-163, 108.5], [-168.5, 117], [-173, 127], [-177, 137.6], [-179.5, 150], [-179.7, 159]];
// Low-rise retail building along Westlake / 9th with the rooftop garden.
const RETAIL: Pt[] = [[-178.6, -8.9], [-163.6, 38.9], [-91.4, 16.9], [-46.9, -22.7], [-4.5, -60.9], [-72.8, -103.4]];
const AZUR: Pt[] = [[-4.5, -60.9], [57, -111], [83.5, -130.7], [101, -160], [84.5, -184.5], [110.1, -206.2], [85.3, -234.3], [16, -179], [-72.8, -103.4]];
const ARTE: Pt[] = [[270, -65.6], [180.7, -168], [150, -140.7], [105, -90.3], [116.4, -70], [183, 4.5], [190, 4.8]];
// Garage: P1 is built into the grade under the east half of the block; P2 spans the block.
const GARAGE_P1: Pt[] = [[125, 62], [272, -64], [182, -170], [112, -208], [86, -237], [-72.8, -103.4], [-4.5, -60.9], [-45, -23], [46, -62], [108, -22], [104, 30]];
const BLOCK: Pt[] = [[-183, 163], [14, 163], [272, -64], [182, -170], [112, -208], [86, -237], [-183, -9]];
const MOTOR_COURT: Pt[] = [...ARIA_ARC, [-110, 60], [-91, 17], [-45, -23], [46, -62], [108, -22]];
const ENTRY_PLAZA: Pt[] = [[-183, 97], [-160, 97], [-110, 60], [-91, 17], [-163.6, 38.9], [-183, 34]];
const ELEVATOR_PAVILION: Pt[] = [[-115, 80.6], [-85, 67.4], [-93, 53], [-118, 61], [-120.7, 67.7]];

// ─── Structures ──────────────────────────────────────────────────────────────
const structures: StructureConfig[] = [
  {
    id: 'aria', name: 'Aria Tower — 1 Hotel Seattle', kind: 'tower', address: '2125 Terry Ave (hotel) · 2121 Terry Ave (residences)',
    description: '18-storey tower. 1 Hotel Seattle (153 keys incl. 45 suites, formerly Pan Pacific Seattle, rebranded 2025) occupies levels 1–11; 33 Aria condominium homes occupy levels 12–18.',
    color: '#d6c79c', glassColor: '#6f9fb0', label: w(30, 105, 252),
    facts: { storeys: 18, hotelKeys: 153, hotelSuites: 45, condoHomes: 33, operator: 'SH Hotels & Resorts / Starwood Hotels (1 Hotels)', owner: 'KHP Capital Partners', restaurants: 'La Loba, Drift', eventSpaces: 6, sustainability: 'Targeting LEED Silver', heatingCooling: 'Water-source heat pumps on the condenser loop', elevators: 'ThyssenKrupp (2006), under modernisation by Mitsubishi Electric (2026)', guestApp: 'Hudini (mobile key, check-in)' },
  },
  {
    id: 'arte', name: 'Arte Tower', kind: 'tower', address: '910 Lenora St',
    description: '15-storey condominium tower at Lenora St & Terry Ave with 126 homes over plaza-level shops (FedEx Office, salons). Houses the residents\' party room and theatre.',
    color: '#d9cba6', glassColor: '#7aa7b5', label: w(188, -82, 208),
    facts: { storeys: 15, condoHomes: 126, amenities: 'Party room with kitchen, 18-seat theatre, guest suite', unitPrefix: 'S', association: '2200 Residential Condominium', manager: 'CWD Group', heatingCooling: 'Water-source heat pump in each home', elevators: 'ThyssenKrupp (2006)' },
  },
  {
    id: 'azur', name: 'Azur Tower', kind: 'tower', address: '900 Lenora St',
    description: '12-storey condominium tower along 9th Ave with 102 homes including live/work lofts, plus the fitness centre and landscaped community terrace.',
    color: '#d4c7a4', glassColor: '#78a5b3', label: w(30, -150, 180),
    facts: { storeys: 12, condoHomes: 102, amenities: 'Fitness room, hot tub & sauna, community terrace', unitPrefix: 'W', association: '2200 Residential Condominium', manager: 'CWD Group', heatingCooling: 'Water-source heat pump in each home', elevators: 'ThyssenKrupp (2006)' },
  },
  {
    id: 'wfm', name: 'Whole Foods Market', kind: 'podium', address: '2210 Westlake Ave',
    description: 'Anchor grocer, 47,367 SF on the Westlake Ave level beneath the hotel base and motor court. Open 7am–10pm daily.',
    color: '#8c8272', glassColor: '#8fc0b0', label: w(-150, 128, 50),
    facts: { leasedSqft: 47367, hours: '7am–10pm daily', landlord: 'Kimco Realty', refrigeration: 'Racks A and B (installed 2006)', storeController: 'Micro Thermo (Parker)', evCharging: '6 EVgo DC fast chargers in the garage' },
  },
  {
    id: 'rtl', name: 'Westlake Shops', kind: 'podium', address: '2200 Westlake Ave',
    description: 'Two-level retail building along Westlake Ave and 9th Ave with a rooftop garden: Bank of America, Xfinity, 45th Stop N Shop & Poke Bar, salons, dentistry and wellness tenants.',
    color: '#9a6f55', glassColor: '#93b9c4', label: w(-95, -28, 62),
    facts: { retailSqftComplex: 87014, landlord: 'Kimco Realty', tenants: 'Bank of America, Xfinity, 45th Stop N Shop & Poke Bar, 2200 Westlake Dentistry, Salon Refine, Amazing Lash Studio, Dryp Yoga' },
  },
  {
    id: 'gar', name: 'Parking Garage', kind: 'parking', address: 'Entrance at 2190 9th Ave',
    description: 'Below-grade garage with 412 stalls shared by shoppers, hotel valet and residents, operated by SP+ (Metropolis). Six EVgo DC fast chargers for Whole Foods shoppers plus three Level 2 stations. The block has thirteen elevators (ten traction, three hydraulic) and two escalators.',
    color: '#4b4b52', glassColor: '#4b4b52',
    facts: { stalls: 412, levels: 2, operator: 'SP+ (Metropolis)', hours: '6am–10:30pm', evCharging: '6 EVgo DC fast, 3 Level 2', blockElevators: '10 traction, 3 hydraulic, 2 escalators' },
  },
];

// ─── Floors ──────────────────────────────────────────────────────────────────
interface FloorSpec {
  structureId: string;
  zone: 'wfm' | 'rtl' | 'htl' | 'gar' | 'res';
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

// Elevator / stair cores (site frame) — risers and lift sensors sit here.
const CORE = { aria: [35, 105] as Pt, arte: [188, -82] as Pt, azur: [30, -148] as Pt };

const specs: FloorSpec[] = [];

// Garage
specs.push({
  structureId: 'gar', zone: 'gar', number: -2, name: 'Garage P2 — Resident & Valet Parking', type: 'parking',
  elevation: -11, height: 11, outline: BLOCK,
  sensors: [
    elecC('P2 Lighting & Ventilation Panel', 120), elecC('EV Charging — Level 2 Stations (3)', 120), elecC('EV Charging — EVgo DC Fast (6 chargers)', 400),
    fire('P2 Sprinkler Flow — North'), fire('P2 Sprinkler Flow — South'), fire('P2 CO / NO₂ Detection Loop'),
    water('Storm Sump Pump Discharge'), water('Fire Pump Room Test Header'),
    sec('Resident Gate Reader'), sec('P2 Stair 3 Door Contact'), sec('Hotel Valet Key Vault'),
    light('P2 Drive Aisle A'), light('P2 Drive Aisle C'),
  ],
});
specs.push({
  structureId: 'gar', zone: 'gar', number: -1, name: 'Garage P1 — Retail & Hotel Parking', type: 'parking',
  elevation: 0, height: PLAZA, outline: GARAGE_P1,
  sensors: [
    elecC('P1 Lighting & Exhaust Fan Panel', 120), elecC('Garage Entry Gate & Signage', 120),
    fire('P1 Sprinkler Flow'), fire('P1 CO / NO₂ Detection Loop'),
    sec('9th Ave Entry Gate — Ticket Dispenser'), sec('9th Ave Exit Gate — Pay Station'), sec('Whole Foods Shopper Lobby Camera'),
    light('P1 Drive Aisle'), light('P1 Shopper Elevator Lobby'),
    lift('Garage Shuttle Elevator G1 Load'), lift('Garage Shuttle Elevator G2 Load'),
  ],
});

// Whole Foods
specs.push({
  structureId: 'wfm', zone: 'wfm', number: 1, name: 'Whole Foods Market', type: 'retail',
  elevation: 0, height: PLAZA, outline: WFM, sqft: 47367,
  sensors: [
    hvac('Produce'), hvac('Prepared Foods & Hot Bar'), hvac('Bakery'), hvac('Meat & Seafood'), hvac('Grocery Aisles'),
    hvac('Checkout & Self-Checkout'), hvac('Coffee & Juice Bar'), hvac('Receiving Dock'),
    // Cold storage sits in the back of house under the hotel's west wing (the corner the store is entered from).
    temp('Walk-In Freezer', -12, 2, 'cold-storage', { high: 5 }, [-125, 142]), temp('Frozen Foods Case Line-Up', -10, 4, 'cold-storage', { high: 8 }, [-100, 118]),
    temp('Dairy & Deli Cooler', 32, 42, 'cold-storage', { high: 41 }, [-70, 140]), temp('Meat & Seafood Walk-In Cooler', 30, 40, 'cold-storage', { high: 41 }, [-40, 122]),
    elecC('Whole Foods Main Service'), elecC('Refrigeration Rack A (medium temp)', 250), elecC('Refrigeration Rack B (low temp)', 250),
    elecC('Sales Floor Lighting Panel', 100), elecC('Kitchen & Bakery Panel', 150),
    fire('Sprinkler Riser Flow'), fire('Kitchen Hood Suppression'), fire('Smoke Detection — Sales Floor'), fire('Smoke Detection — Back of House'), fire('Pull Station — Westlake Entry'),
    water('Domestic Cold Water Main'), water('Prepared Foods Hot Water'), water('Produce Misting System'),
    gas('Bakery Ovens'), gas('Prepared Foods Kitchen Line'),
    sec('Westlake Ave Entry Doors'), sec('Garage Elevator Lobby Doors'), sec('Receiving Dock Roll-Up'), sec('Cash Office'),
    light('Sales Floor — Produce'), light('Sales Floor — Centre Store'), light('Westlake Entry Canopy'),
  ],
});

// Westlake Shops
specs.push({
  structureId: 'rtl', zone: 'rtl', number: 11, name: 'Westlake Shops — Street Level', type: 'retail',
  elevation: 0, height: PLAZA, outline: RETAIL,
  sensors: [
    hvac('Bank of America Banking Hall'), hvac('Xfinity Store'), hvac('45th Stop N Shop & Poke Bar'), hvac('Suite 112 (vacant restaurant)'),
    elecC('Retail House Panel', 200), elecC('Bank of America Tenant Meter', 100), elecC('Xfinity Tenant Meter', 100),
    fire('Sprinkler Flow — Street Level'), fire('Poke Bar Kitchen Hood Suppression'),
    water('Retail Domestic Water Meter'), gas('45th Poke Bar Kitchen'),
    sec('Bank of America ATM Vestibule'), sec('Westlake Ave Arcade Camera'),
    light('Westlake Ave Arcade'), light('9th Ave Storefronts'),
  ],
});
specs.push({
  structureId: 'rtl', zone: 'rtl', number: 12, name: 'Westlake Shops — Plaza Level', type: 'retail',
  elevation: PLAZA, height: 14, outline: RETAIL,
  sensors: [
    hvac('2200 Westlake Dentistry'), hvac('Salon Refine'), hvac('Amazing Lash Studio'), hvac('Dryp Yoga Studio'), hvac('Prime IV Hydration & Wellness'),
    elecC('Plaza Level Tenant Panel', 150), elecC('Dryp Yoga Infrared Heating', 100),
    fire('Sprinkler Flow — Plaza Level'), fire('Smoke Detection — Common Corridor'),
    water('Salon & Dental Hot Water Loop'), water('Rooftop Garden Irrigation'),
    sec('Plaza Level Corridor Door'), light('Plaza Storefronts'), light('Rooftop Garden Path Lighting'),
  ],
});

// Aria tower — hotel
let y = PLAZA;
specs.push({
  structureId: 'aria', zone: 'htl', number: 101, name: '1 Hotel Seattle — Lobby, Drift & La Loba', type: 'lobby',
  elevation: y, height: 16, outline: HOTEL_L1,
  sensors: [
    hvac('Lobby & Living Wall'), hvac('Drift Café & Bar'), hvac('La Loba Dining Room'), hvac('La Loba Kitchen'), hvac('Front Desk & Back Office'),
    elecC('Hotel Main Switchboard'), elecC('La Loba Kitchen Panel', 150), elecC('Lobby Lighting & AV Panel', 100),
    fire('Lobby Smoke Detection'), fire('La Loba Hood Suppression'), fire('Fire Command Centre Panel'), fire('Sprinkler Flow — Level 1'),
    water('Hotel Domestic Water Main'), water('La Loba Kitchen Hot Water'),
    gas('La Loba Wood-Fire & Range Line'), gas('Drift Fireplace'),
    lift('Hotel Elevator H1 Load', CORE.aria), lift('Hotel Elevator H2 Load', [45, 97]), lift('Hotel Elevator H3 Load', [25, 113]), lift('Hotel Service Elevator Load', [50, 110]),
    lift('Aria Residences Elevator R1 Load', [10, 125]), lift('Aria Residences Elevator R2 Load', [0, 135]),
    sec('Terry Ave Main Entrance'), sec('Motor Court Porte-Cochère'), sec('Aria Residences Lobby Door'), sec('Loading Dock — Denny Way'),
    light('Lobby'), light('Drift Art Wall'), light('La Loba Dining Room'),
  ],
});
y += 16;
specs.push({
  structureId: 'aria', zone: 'htl', number: 102, name: '1 Hotel Seattle — Event Level (Rainier Ballroom)', type: 'commercial',
  elevation: y, height: 14, outline: ARIA_TOWER,
  sensors: [
    hvac('Rainier Ballroom'), hvac('Meeting Rooms East'), hvac('Meeting Rooms West'), hvac('Pre-Function Gallery'), hvac('Fitness Centre'),
    elecC('Event Level Panel', 200), elecC('Banquet Kitchen Panel', 150),
    fire('Ballroom Smoke Detection'), fire('Sprinkler Flow — Level 2'),
    water('Banquet Kitchen Water'), sec('Terrace Doors'), sec('Event Level Service Corridor'),
    light('Rainier Ballroom'), light('Event Terrace Fire Pits'),
  ],
});
y += 14;
for (let lvl = 3; lvl <= 11; lvl++) {
  specs.push({
    structureId: 'aria', zone: 'htl', number: 100 + lvl, name: `1 Hotel Seattle — Guest Rooms L${lvl} (17 keys)`, type: 'commercial',
    elevation: y, height: 9.5, outline: ARIA_TOWER,
    sensors: [
      hvac(`L${lvl} Guest Corridor East`), hvac(`L${lvl} Guest Corridor West`),
      elecC(`L${lvl} Guest Room Panel`, 100), fire(`L${lvl} Corridor Smoke Detection`), fire(`L${lvl} Sprinkler Flow`),
      water(`L${lvl} Domestic Water`), sec(`L${lvl} Elevator Lobby Reader`), light(`L${lvl} Corridor Lighting`),
    ],
  });
  y += 9.5;
}
// Aria tower — residences
for (let lvl = 12; lvl <= 18; lvl++) {
  const homes = lvl <= 16 ? 5 : 4;
  specs.push({
    structureId: 'aria', zone: 'res', number: 100 + lvl, name: `Aria Residences L${lvl} (${homes} homes)`, type: 'residential',
    elevation: y, height: 10.5, outline: lvl <= 16 ? ARIA_TOWER : ARIA_UPPER,
    sensors: residentialSensors(`Aria L${lvl}`),
  });
  y += 10.5;
}
const ARIA_ROOF = y;
specs.push({
  structureId: 'aria', zone: 'htl', number: 119, name: 'Aria Roof — Central Plant', type: 'mechanical',
  elevation: y, height: 12, outline: scaleAbout(ARIA_TOWER, 0.5),
  sensors: [
    temp('Chilled Water Supply', 38, 50, 'chilled-water', { high: 48 }), temp('Condenser Water Return', 75, 95, 'process-temp'),
    temp('Heating Hot Water Supply', 140, 180, 'process-temp'),
    elecC('Chiller Plant Panel', 400), elecC('Emergency Generator Output', 400),
    gas('Boiler Plant'), water('Cooling Tower Make-Up'), fire('Roof Standpipe Pressure Switch'),
  ],
});

function residentialSensors(tag: string): SensorSpec[] {
  return [
    hvac(`${tag} Corridor North`), hvac(`${tag} Corridor South`),
    elecR(`${tag} House & Unit Panel`), fire(`${tag} Corridor Smoke Detection`), fire(`${tag} Sprinkler Flow`),
    water(`${tag} Domestic Water`, undefined, 30), sec(`${tag} Elevator Lobby Reader`), light(`${tag} Corridor Lighting`),
  ];
}

function condoTower(
  id: 'arte' | 'azur', label: string, base: number, levels: number, outline: Pt[],
  l1: { name: string; sensors: SensorSpec[] }, homesAt: (lvl: number) => string, roofName: string,
): number {
  let yy = PLAZA;
  specs.push({ structureId: id, zone: 'rtl', number: base + 1, name: l1.name, type: 'retail', elevation: yy, height: 16, outline, sensors: l1.sensors });
  yy += 16;
  for (let lvl = 2; lvl <= levels; lvl++) {
    specs.push({
      structureId: id, zone: 'res', number: base + lvl, name: `${label} Residences L${lvl} (${homesAt(lvl)})`, type: 'residential',
      elevation: yy, height: 9.75, outline, sensors: residentialSensors(`${label} L${lvl}`),
    });
    yy += 9.75;
  }
  specs.push({
    structureId: id, zone: 'res', number: base + levels + 1, name: roofName, type: 'mechanical',
    elevation: yy, height: 10, outline: scaleAbout(outline, 0.42),
    sensors: [
      temp(`${label} Make-Up Air Unit Discharge`, 55, 95, 'process-temp'), elecR(`${label} Roof Mechanical Panel`),
      gas(`${label} Domestic Hot Water Boilers`), water(`${label} Booster Pump Discharge`),
    ],
  });
  return yy;
}

const ARTE_ROOF = condoTower('arte', 'Arte', 200, 15, ARTE, {
  name: 'Arte — Plaza Shops, Lobby & Party Room',
  sensors: [
    hvac('FedEx Office Print & Ship Center'), hvac('Queen Bee Salon & Spa'), hvac('E-Brow Lounge'), hvac('Arte Lobby & Concierge'), hvac('Party Room & Theatre'),
    elecC('Arte Retail Panel', 150), elecC('FedEx Office Tenant Meter', 100), elecR('Arte House Panel'),
    fire('Arte Fire Alarm Control Panel'), fire('Sprinkler Flow — Arte Level 1'),
    water('Arte Domestic Water Meter'), sec('910 Lenora Lobby Entry'), sec('Arte Mail & Package Room'),
    light('Arte Lobby'), light('Lenora St Storefronts'),
    lift('Arte Elevator 1 Load', CORE.arte), lift('Arte Elevator 2 Load', [196, -74]), lift('Arte Elevator 3 Load', [180, -90]),
  ],
}, () => '9 homes', 'Arte Roof — Mechanical');

const AZUR_ROOF = condoTower('azur', 'Azur', 300, 12, AZUR, {
  name: 'Azur — 9th Ave Shops, Lobby & 3 Live/Work Lofts',
  sensors: [
    hvac('Swan Healthy Gourmet'), hvac('Westlake Cleaners'), hvac('Goodsoul Boutique'), hvac('Azur Lobby'), hvac('Fitness Room & Sauna'),
    elecC('Azur Retail Panel', 150), elecR('Azur House Panel'), elecR('Live/Work Lofts Panel'),
    fire('Azur Fire Alarm Control Panel'), fire('Sprinkler Flow — Azur Level 1'),
    water('Azur Domestic Water Meter'), water('Hot Tub Make-Up'), sec('900 Lenora Lobby Entry'), sec('9th Ave Loft Entries'),
    light('Azur Lobby'), light('Community Terrace'),
    lift('Azur Elevator 1 Load', CORE.azur), lift('Azur Elevator 2 Load', [38, -156]),
  ],
}, () => '9 homes', 'Azur Roof — Mechanical');

// ─── Build floors + sensors ──────────────────────────────────────────────────
const SHORT: Record<SensorType, string> = {
  [T.HVAC]: 'hvac', [T.ELECTRICAL]: 'elec', [T.FIRE]: 'fire', [T.WATER]: 'water',
  [T.ELEVATOR]: 'elev', [T.SECURITY]: 'sec', [T.LIGHTING]: 'light', [T.GAS]: 'gas',
};

function floorCode(n: number): string {
  return n < 0 ? `p${-n}` : `f${n}`;
}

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
    description: string, sp: Record<string, string | number>, yAbs?: number,
  ) => {
    const position = w(at[0], at[1], yAbs ?? yOf(floor));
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
  s.node('src', 'Seattle City Light Service Vault', 'source', [150, -160], -2, 'Network service from the Lenora St vault, 480/277V 3-phase, serving separate hotel, retail and residential services.', { voltage: '480/277V', phase: '3-phase', utility: 'Seattle City Light', feeders: 3 });
  s.node('swgr', 'Main Switchgear Room', 'equipment', [120, -140], -2, 'Service-entrance switchgear line-up with utility metering sections for each ownership unit of the commercial condominium.', { amperage: 4000, voltage: '480/277V', sections: 6, aic: '65 kA' });
  s.node('gar', 'Garage Panel GP', 'panel', [60, -90], -2, 'Garage lighting, exhaust fans and gate equipment.', { amperage: 400, voltage: '480/277V' });
  s.node('ev', 'EV Charging Distribution', 'terminal', [-40, -40], -2, 'Six EVgo DC fast chargers for Whole Foods shoppers (installed 2020) and three Level 2 stations (installed 2011).', { dcFastChargers: 6, level2Stations: 3, dcNetwork: 'EVgo' });
  s.node('wfm-meter', 'Whole Foods Utility Meter', 'meter', [80, -20], 1, 'Dedicated tenant service for the grocery anchor.', { amperage: 2000, voltage: '480/277V' }, 6);
  s.node('wfm-msb', 'Whole Foods Main Switchboard', 'panel', [-40, 120], 1, 'Store main distribution: refrigeration, kitchen, HVAC and lighting.', { amperage: 2000, voltage: '480/277V', sections: 4 });
  s.node('wfm-ref', 'Refrigeration Rack Panel', 'panel', [-110, 140], 1, 'Feeds refrigeration racks A (medium temp) and B (low temp), installed with the store in 2006.', { amperage: 800, racks: 2 });
  s.node('wfm-kit', 'Bakery & Kitchen Panel', 'terminal', [-140, 115], 1, 'Prepared foods kitchen, bakery and coffee bar loads.', { amperage: 400, voltage: '208/120V' });
  s.node('wfm-ltg', 'Sales Floor Lighting Panel', 'terminal', [20, 30], 1, 'LED sales-floor and case lighting on daylight and schedule control.', { amperage: 225, voltage: '277V' });
  s.node('rtl', 'Retail House Switchboard', 'panel', [-100, -25], 11, 'House loads and tenant meter stack for the Westlake Shops.', { amperage: 1200, voltage: '208/120V', tenantMeters: 14 });
  s.node('rtl2', 'Plaza Level Tenant Panel', 'terminal', [-100, -25], 12, 'Salon, dental and fitness tenants on the plaza level.', { amperage: 400, voltage: '208/120V' });
  s.node('htl-msb', 'Hotel Main Switchboard', 'panel', off(CORE.aria, 30, -15), 101, '1 Hotel Seattle service: guest floors, kitchens, central plant.', { amperage: 3000, voltage: '480/277V' });
  s.node('htl-ats', 'Life-Safety ATS', 'junction', off(CORE.aria, 12, -6), 101, 'Automatic transfer switches for emergency, legally-required standby and optional standby branches.', { amperage: 800, transferSec: 10, branches: 3 });
  s.node('aria-r1', 'Aria Bus Riser — Level 2', 'riser', CORE.aria, 102, 'Bus duct riser tap for the event level.', { amperage: 2500, type: 'Copper bus duct' });
  s.node('aria-r2', 'Aria Bus Riser — Level 7', 'riser', CORE.aria, 107, 'Mid-rise tap feeding guest-room panels on levels 3–11.', { amperage: 2500, floorsServed: 9 });
  s.node('aria-r3', 'Aria Residences Meter Centre', 'meter', CORE.aria, 112, 'Residential meter stack for the 33 Aria homes.', { amperage: 1200, meters: 33, voltage: '208/120V' });
  s.node('aria-r4', 'Aria Penthouse Panel', 'terminal', CORE.aria, 118, 'Penthouse levels 17–18 distribution.', { amperage: 400, voltage: '208/120V' });
  s.node('aria-plant', 'Central Plant MCC', 'panel', off(CORE.aria, -10, 5), 119, 'Motor control centre for condenser loop pumps, heat rejection fans and boiler auxiliaries.', { amperage: 1600, voltage: '480V', vfds: 8 });
  s.node('gen', 'Emergency Generator', 'equipment', off(CORE.aria, 15, 10), 119, 'Diesel standby generator serving life safety for the hotel tower and garage; load-bank tested yearly (Pacific Power Group).', { kw: 750, fuel: 'Diesel', runtimeHrs: 24, voltage: '480/277V' });
  s.node('arte-r1', 'Arte Main Distribution', 'panel', CORE.arte, 201, 'Residential service and meter centre for 126 homes.', { amperage: 2500, voltage: '208/120V', meters: 126 });
  s.node('arte-r2', 'Arte Riser — Level 8', 'riser', CORE.arte, 208, 'Mid-rise riser tap.', { amperage: 1600, floorsServed: 14 });
  s.node('arte-r3', 'Arte Roof Mechanical Panel', 'terminal', CORE.arte, 216, 'Make-up air unit, loop boilers and elevator controllers (machine-room-less cars).', { amperage: 400, voltage: '208V' });
  s.node('azur-r1', 'Azur Main Distribution', 'panel', CORE.azur, 301, 'Residential service and meter centre for 102 homes.', { amperage: 2000, voltage: '208/120V', meters: 102 });
  s.node('azur-r2', 'Azur Riser — Level 6', 'riser', CORE.azur, 306, 'Mid-rise riser tap.', { amperage: 1200, floorsServed: 11 });
  s.node('azur-r3', 'Azur Roof Mechanical Panel', 'terminal', CORE.azur, 313, 'Make-up air unit, loop boilers and elevator controllers (machine-room-less cars).', { amperage: 400, voltage: '208V' });
  s.pipe('src', 'swgr', 1.8, 'Service lateral');
  s.pipe('swgr', 'gar', 0.8); s.pipe('gar', 'ev', 0.6, 'EV feeder');
  s.pipe('swgr', 'wfm-meter', 1.5, 'Whole Foods service'); s.pipe('wfm-meter', 'wfm-msb', 1.5);
  s.pipe('wfm-msb', 'wfm-ref', 1); s.pipe('wfm-msb', 'wfm-kit', 0.8); s.pipe('wfm-msb', 'wfm-ltg', 0.6);
  s.pipe('swgr', 'rtl', 1, 'Retail service'); s.pipe('rtl', 'rtl2', 0.6);
  s.pipe('swgr', 'htl-msb', 1.5, 'Hotel service'); s.pipe('htl-msb', 'htl-ats', 0.8); s.pipe('htl-msb', 'aria-r1', 1.5, 'Bus duct riser');
  s.pipe('aria-r1', 'aria-r2', 1.5); s.pipe('aria-r2', 'aria-r3', 1.5); s.pipe('aria-r3', 'aria-r4', 1); s.pipe('aria-r4', 'aria-plant', 1);
  s.pipe('gen', 'htl-ats', 0.8, 'Emergency feeder');
  s.pipe('swgr', 'arte-r1', 1.5, 'Arte service'); s.pipe('arte-r1', 'arte-r2', 1); s.pipe('arte-r2', 'arte-r3', 0.8);
  s.pipe('swgr', 'azur-r1', 1.5, 'Azur service'); s.pipe('azur-r1', 'azur-r2', 1); s.pipe('azur-r2', 'azur-r3', 0.8);
  return s.build();
}

function hvacSystem(): SystemConfig {
  const s = makeSystem(T.HVAC);
  const c = CORE.aria;
  s.node('ct', 'Cooling Towers CT-1/2', 'source', off(c, -25, 15), 119, 'Rooftop heat rejection for the condenser water loop that every heat pump in the block rejects to. Inferred: a heat-pump loop needs it, but no permit names the equipment.', { tons: 700, cells: 2, fans: 'VFD', evidence: 'Inferred' });
  s.node('ch', 'Chiller Plant CH-1/2', 'equipment', off(c, -8, 12), 119, 'Demo equipment for the chiller-degradation scenario. City permit records show no chiller on this block: cooling comes from water-source heat pumps on the condenser loop.', { evidence: 'Demo only — not installed', chwSupplyF: 44 });
  s.node('blr', 'Aria Roof Boilers B-1/2', 'equipment', off(c, 8, -4), 119, 'Two gas boilers on the tower roof that add heat to the condenser loop in cold weather (installed by McKinstry, 2005), with hot-water storage and expansion tanks.', { boilers: 2, fuel: 'Natural gas', installer: 'McKinstry (2005)' });
  s.node('hx', 'Loop Heat Exchangers HX-1/2', 'equipment', off(c, 14, 4), 119, 'Plate heat exchangers separating the boiler and heat-rejection circuits from the building loop (Holaday-Parks, 2005–06).', { exchangers: 2, installer: 'Holaday-Parks' });
  s.node('doas', 'Guest Room DOAS', 'equipment', off(c, 20, 12), 119, 'Dedicated outdoor air unit with energy recovery ventilating guest corridors and rooms.', { cfm: 22000, recovery: 'Enthalpy wheel' });
  s.node('r-res', 'Aria Residences Heat Pump Loop', 'terminal', c, 115, 'Water-source heat pump in each Aria home on the condenser water loop; units are replaced one home at a time.', { homes: 33, loopF: '65–90' });
  s.node('r-mid', 'Guest Floors Heat Pump Riser', 'riser', c, 107, 'Condenser water risers to a water-source heat pump in each guest room, with occupancy-sensing thermostats added in the 2025 renovation.', { guestRooms: 153, pipes: 2 });
  s.node('ahu2', 'AHU-2 Rainier Ballroom', 'equipment', off(c, -45, 20), 102, 'Variable-air-volume unit with demand-controlled ventilation for the ballroom and meeting rooms.', { cfm: 18000, control: 'CO₂ DCV' });
  s.node('ahu1', 'AHU-1 Lobby, Drift & La Loba', 'equipment', off(c, 30, -30), 101, 'Lobby and restaurant air handler with enhanced filtration.', { cfm: 24000, filtration: 'MERV 14' });
  s.node('kex', 'La Loba Kitchen Exhaust', 'terminal', [88, 80], 101, 'Wood-fire and range hood exhaust with pollution control unit and make-up air.', { cfm: 9000, hoods: 3 });
  s.node('wf-ahu', 'Whole Foods AHUs', 'equipment', [-60, 135], 1, 'Dehumidifying air handlers with refrigeration heat reclaim for the sales floor.', { cfm: 48000, units: 3, heatReclaim: 'Yes' });
  s.node('wf-rack', 'Refrigeration Racks A/B', 'equipment', [-115, 148], 1, 'Refrigeration racks A and B serving display cases and walk-ins (Key Mechanical, 2006), supervised by a Micro Thermo (Parker) store controller since 2011.', { racks: 2, controller: 'Micro Thermo (Parker)', installer: 'Key Mechanical (2006)' });
  s.node('wf-cond', 'Refrigeration Condensers', 'terminal', [-120, 125], 101, 'Air-cooled condensers on the west wing roof behind the terrace screen.', { fans: 12, control: 'Floating head pressure' });
  s.node('wf-floor', 'Sales Floor Supply Loop', 'terminal', [10, 40], 1, 'Overhead supply ductwork loop for produce, centre store and checkout zones.', { zones: 8 });
  s.node('rtl', 'Retail Condenser Water Tap', 'junction', [-100, -30], 12, 'Tenant water-source heat pumps on the shared condenser loop (Kimco-owned retail).', { tenants: 14 });
  s.node('gar-ef', 'Garage Exhaust Fans', 'equipment', [100, -120], -2, 'CO / NO₂-controlled exhaust fans with VFDs.', { cfm: 90000, fans: 4, control: 'CO / NO₂ demand' });
  s.node('gar-blr', 'Garage Level Boilers B-7/8', 'equipment', [60, 20], -2, 'Two gas boilers at the lowest garage level heating the condenser loop (installed by McKinstry, 2005; level P-4 in the real garage).', { boilers: 2, fuel: 'Natural gas', installer: 'McKinstry (2005)' });
  s.node('gar-p1', 'P1 Exhaust Plenum', 'terminal', [150, -80], -1, 'Upper garage level exhaust pick-up.', { cfm: 30000 });
  s.node('arte-mau', 'Arte Make-Up Air Unit', 'source', off(CORE.arte, 6, 6), 216, 'Gas-fired rooftop unit pressurising residential corridors.', { cfm: 14000, heating: 'Gas, 800 MBH' });
  s.node('arte-mid', 'Arte Corridor Riser', 'riser', off(CORE.arte, 6, 6), 208, 'Corridor supply riser with fire/smoke dampers at each floor.', { floorsServed: 14 });
  s.node('arte-l1', 'Arte Lobby & Retail Heat Pumps', 'terminal', off(CORE.arte, 6, 6), 201, 'Water-source heat pumps for the lobby, party room and shops.', { units: 9 });
  s.node('arte-blr', 'Arte Roof Boilers B-3/4', 'equipment', off(CORE.arte, -4, 10), 216, 'Two gas boilers on the tower roof heating the condenser loop for the heat pump in each of the 126 homes (installed by McKinstry, 2005).', { boilers: 2, fuel: 'Natural gas', installer: 'McKinstry (2005)' });
  s.node('azur-mau', 'Azur Make-Up Air Unit', 'source', off(CORE.azur, 6, 6), 313, 'Gas-fired rooftop unit pressurising residential corridors.', { cfm: 11000, heating: 'Gas, 650 MBH' });
  s.node('azur-mid', 'Azur Corridor Riser', 'riser', off(CORE.azur, 6, 6), 306, 'Corridor supply riser with fire/smoke dampers at each floor.', { floorsServed: 11 });
  s.node('azur-l1', 'Azur Lobby & Fitness Heat Pumps', 'terminal', off(CORE.azur, 6, 6), 301, 'Water-source heat pumps for the lobby, fitness room and shops.', { units: 8 });
  s.node('azur-blr', 'Azur Roof Boilers B-5/6', 'equipment', off(CORE.azur, -4, 10), 313, 'Two gas boilers on the tower roof heating the condenser loop for the heat pump in each of the 102 homes (installed by McKinstry, 2005).', { boilers: 2, fuel: 'Natural gas', installer: 'McKinstry (2005)' });
  s.pipe('ct', 'ch', 1.8, 'Condenser water'); s.pipe('ch', 'r-res', 1.5, 'Demo chilled water'); s.pipe('ct', 'hx', 1.5, 'Heat rejection'); s.pipe('blr', 'hx', 1, 'Boiler water'); s.pipe('hx', 'r-res', 1.5, 'Condenser loop risers'); s.pipe('doas', 'r-res', 1.5, 'Ventilation riser');
  s.pipe('r-res', 'r-mid', 1.5); s.pipe('r-mid', 'ahu2', 1.5); s.pipe('r-mid', 'ahu1', 1.5); s.pipe('ahu1', 'kex', 1);
  s.pipe('ahu1', 'rtl', 0.8, 'Condenser loop to retail');
  s.pipe('wf-rack', 'wf-cond', 0.8, 'Refrigerant discharge'); s.pipe('wf-rack', 'wf-ahu', 0.6, 'Heat reclaim'); s.pipe('wf-ahu', 'wf-floor', 1.8, 'Supply duct');
  s.pipe('gar-ef', 'gar-p1', 1.8, 'Exhaust duct');
  s.pipe('arte-blr', 'arte-mid', 1, 'Condenser loop'); s.pipe('azur-blr', 'azur-mid', 1, 'Condenser loop'); s.pipe('gar-blr', 'rtl', 1, 'Condenser loop');
  s.pipe('arte-mau', 'arte-mid', 1.5, 'Corridor supply'); s.pipe('arte-mid', 'arte-l1', 1.5);
  s.pipe('azur-mau', 'azur-mid', 1.5, 'Corridor supply'); s.pipe('azur-mid', 'azur-l1', 1.5);
  return s.build();
}

function waterSystem(): SystemConfig {
  const s = makeSystem(T.WATER);
  s.node('src', 'SPU Water Service (Westlake Ave)', 'source', [-181, 70], -2, 'Seattle Public Utilities combined domestic and fire service from the Westlake Ave main.', { sizeIn: 8, pressurePsi: 85, utility: 'Seattle Public Utilities' });
  s.node('meter', 'Water Meter Vault', 'meter', [-165, 60], -2, 'Compound domestic meters per ownership unit plus detector check on the fire line.', { domesticMeters: 5, sizeIn: 6 });
  s.node('bfp', 'Backflow Preventers', 'valve', [-140, 45], -2, 'Reduced-pressure backflow assemblies, tested annually.', { type: 'RPBA', sizeIn: 6, assemblies: 3 });
  s.node('main', 'Domestic Water Header', 'junction', [-30, -10], -2, 'Garage-level distribution header.', { sizeIn: 6 });
  s.node('fp', 'Fire Pump', 'equipment', [40, 60], -2, 'Electric fire pump feeding combined standpipe / sprinkler risers in all three towers.', { gpm: 1000, psi: 175, driver: 'Electric, 150 hp' });
  s.node('wfm', 'Whole Foods Domestic & Prepared Foods', 'terminal', [-80, 125], 1, 'Store domestic water, kitchen, misting and case defrost drains.', { sizeIn: 3, greaseInterceptorGal: 1500 });
  s.node('rtl', 'Retail Tenant Sub-Meters', 'terminal', [-95, -20], 11, 'Sub-metered tenant connections.', { subMeters: 14, sizeIn: 2 });
  s.node('aria-bp', 'Hotel Booster Pump Skid', 'equipment', off(CORE.aria, -8, -8), 101, 'Triplex variable-speed booster with UV treatment (Aquafine) for hotel drinking water.', { gpm: 350, pumps: 3, treatment: 'UV filtration' });
  s.node('aria-mid', 'Aria Riser — Level 11 PRV Station', 'valve', off(CORE.aria, -8, -8), 111, 'Pressure-reducing station splitting hotel and residential zones.', { zones: 2, setPsi: 65 });
  s.node('aria-top', 'Aria Residences Riser', 'terminal', off(CORE.aria, -8, -8), 118, 'Domestic riser to the Aria homes.', { homes: 33 });
  s.node('aria-dhw', 'Hotel Domestic Hot Water Plant', 'equipment', off(CORE.aria, -18, 0), 119, 'Semi-instantaneous water heaters with recirculation; low-flow fixtures cut use 37%.', { gph: 2400, storageGal: 1500, reductionPct: 37 });
  s.node('arte-bp', 'Arte Booster Pump', 'equipment', off(CORE.arte, -6, -6), 201, 'Duplex variable-speed booster.', { gpm: 220, pumps: 2 });
  s.node('arte-mid', 'Arte Riser — Level 8', 'riser', off(CORE.arte, -6, -6), 208, 'Domestic cold / hot / recirculation risers.', { sizeIn: 4 });
  s.node('arte-top', 'Arte Hot Water Boilers', 'terminal', off(CORE.arte, -6, -6), 216, 'Central gas water heaters for 126 homes.', { gph: 1500 });
  s.node('azur-bp', 'Azur Booster Pump', 'equipment', off(CORE.azur, -6, -6), 301, 'Duplex variable-speed booster.', { gpm: 180, pumps: 2 });
  s.node('azur-mid', 'Azur Riser — Level 6', 'riser', off(CORE.azur, -6, -6), 306, 'Domestic cold / hot / recirculation risers.', { sizeIn: 4 });
  s.node('azur-top', 'Azur Hot Water Boilers', 'terminal', off(CORE.azur, -6, -6), 313, 'Central gas water heaters for 102 homes.', { gph: 1200 });
  s.node('irr', 'Rooftop Garden Irrigation', 'terminal', [-95, -40], 12, 'Drip irrigation for the retail rooftop garden and hotel terrace planters.', { zones: 6, control: 'Weather-based' });
  s.pipe('src', 'meter', 1.5, '8" service'); s.pipe('meter', 'bfp', 1.5); s.pipe('bfp', 'main', 1.5); s.pipe('bfp', 'fp', 1.5, 'Fire service');
  s.pipe('main', 'wfm', 0.8); s.pipe('main', 'rtl', 0.6); s.pipe('rtl', 'irr', 0.4);
  s.pipe('main', 'aria-bp', 1); s.pipe('aria-bp', 'aria-mid', 1); s.pipe('aria-mid', 'aria-top', 0.8); s.pipe('aria-top', 'aria-dhw', 0.8);
  s.pipe('main', 'arte-bp', 1); s.pipe('arte-bp', 'arte-mid', 0.8); s.pipe('arte-mid', 'arte-top', 0.8);
  s.pipe('main', 'azur-bp', 1); s.pipe('azur-bp', 'azur-mid', 0.8); s.pipe('azur-mid', 'azur-top', 0.8);
  return s.build();
}

function gasSystem(): SystemConfig {
  const s = makeSystem(T.GAS);
  s.node('src', 'PSE Gas Service (9th Ave)', 'source', [-125, -62], -2, 'Puget Sound Energy intermediate-pressure service from the 9th Ave main.', { psig: 45, sizeIn: 4, utility: 'Puget Sound Energy' });
  s.node('meter', 'Gas Meter Room', 'meter', [-105, -45], 11, 'Meter bank with seismic shut-off valve; separate meters for Whole Foods, hotel, retail and each residential tower.', { meters: 6, deliveryPsig: 2, seismicValve: 'Yes' });
  s.node('wfm', 'Whole Foods Bakery & Kitchen', 'terminal', [-135, 118], 1, 'Bakery deck ovens, prepared-foods cook line and rotisserie.', { mbh: 2400 });
  s.node('rtl', '45th Poke Bar Kitchen', 'terminal', [-60, -30], 11, 'Tenant kitchen range line.', { mbh: 300 });
  s.node('htl-kit', 'La Loba Kitchen', 'terminal', [88, 84], 101, 'Range line supplementing the wood-fired hearth.', { mbh: 1200 });
  s.node('aria-riser', 'Aria Gas Riser', 'riser', off(CORE.aria, 10, -12), 110, 'Welded steel riser in rated shaft to the rooftop plant.', { sizeIn: 3, psig: 2 });
  s.node('aria-blr', 'Hotel Boiler Plant', 'equipment', off(CORE.aria, 10, -12), 119, 'Two loop boilers and the hotel domestic hot water boiler (replaced 2018). The block has no district steam: all heat is gas.', { mbh: 8000 });
  s.node('arte-top', 'Arte Rooftop MAU & Boilers', 'terminal', off(CORE.arte, 0, 10), 216, 'Make-up air heating, two condenser loop boilers and central water heaters.', { mbh: 2300 });
  s.node('azur-top', 'Azur Rooftop MAU & Boilers', 'terminal', off(CORE.azur, 0, 10), 313, 'Make-up air heating, two condenser loop boilers and central water heaters.', { mbh: 1850 });
  s.pipe('src', 'meter', 1, '4" service'); s.pipe('meter', 'wfm', 0.7, 'Whole Foods'); s.pipe('meter', 'rtl', 0.4);
  s.pipe('meter', 'htl-kit', 0.7, 'Hotel'); s.pipe('htl-kit', 'aria-riser', 0.6); s.pipe('aria-riser', 'aria-blr', 0.6);
  s.pipe('meter', 'azur-top', 0.6, 'Azur'); s.pipe('meter', 'arte-top', 0.6, 'Arte');
  return s.build();
}

// ─── Site context (streets, plazas, terraces) ────────────────────────────────
const features: SiteFeatureConfig[] = [];
const feat = (id: string, name: string, kind: SiteFeatureConfig['kind'], outline: Pt[], elevation: number, height: number, label = false) =>
  features.push({ id: `${PFX}-site-${id}`, name, kind, outline: o(outline), elevation, height, ...(label ? { label: true } : {}) });

const roads: [string, string, Pt[], number][] = [
  ['denny', 'Denny Way', [[-330, 198], [360, 198]], 62],
  ['westlake', 'Westlake Ave', [[-218, 330], [-214, -40], [-196, -330]], 62],
  ['ninth', '9th Ave', [[-262, 10], [-110, -116], [110, -302]], 48],
  ['lenora', 'Lenora St', [[110, -330], [215, -205], [345, -52]], 48],
  ['terry', 'Terry Ave', [[98, 198], [118, 150], [345, -52]], 40],
];
for (const [id, name, line, width] of roads) {
  strip(line, width).forEach((q, i) => feat(`${id}-${i}`, name, 'road', q, -0.4, 0.5, i === 0));
}
feat('court', 'Motor Court', 'plaza', MOTOR_COURT, PLAZA, 0.6, true);
feat('entry', 'Westlake Entry Plaza', 'plaza', ENTRY_PLAZA, 0, 0.5);
feat('pavilion', 'Garage Elevator Pavilion', 'canopy', ELEVATOR_PAVILION, 0, 16);
feat('wfm-canopy', 'Whole Foods Entry Canopy', 'canopy', [[-162, 99], [-168, 117], [-177, 137.6], [-180, 160], [-192, 162], [-189, 134], [-179, 110], [-171, 96]], 15, 1);
feat('porte', 'Hotel Porte-Cochère', 'canopy', [[-8, 44], [34, 38], [28, 14], [-14, 22]], PLAZA + 14, 1);
feat('terrace', 'Event Terrace', 'green', [[-78, 104], [-155, 104], [-168, 128], [-170, 154], [-78, 154]], PLAZA + 16, 1.2, true);
feat('roofgarden', 'Rooftop Garden', 'green', scaleAbout(RETAIL, 0.8), PLAZA + 14, 1.2, true);
feat('azur-terrace', 'Community Terrace', 'green', scaleAbout(AZUR, 0.35, [60, -170]).map((p) => [p[0] + 12, p[1] - 12] as Pt), AZUR_ROOF, 1);
feat('court-trees', 'Court Planting', 'green', [[30, -5], [62, -12], [56, -34], [24, -28]], PLAZA + 0.6, 2.5);

// ─── Assemble + validate ─────────────────────────────────────────────────────
const stamp = '2026-12-29T00:00:00.000Z';
const config: BuildingConfig = BuildingConfigSchema.parse({
  id: ID,
  name: '2200 Westlake',
  address: '900 Lenora St, Seattle, WA 98121',
  type: 'mixed-use',
  createdAt: stamp,
  updatedAt: stamp,
  defaultView: { cameraPosition: [-470, 400, 190], cameraTarget: [0, 70, 0] },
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
for (const [name, poly, core] of [['aria', ARIA_UPPER, CORE.aria], ['arte', ARTE, CORE.arte], ['azur', AZUR, CORE.azur]] as [string, Pt[], Pt][]) {
  if (!inside(core, poly)) throw new Error(`${name} core is outside its tower footprint`);
}

// ─── Write (one object per line keeps the file diffable and small) ───────────
function fmt(v: unknown, depth = 0): string {
  const pad = '  '.repeat(depth);
  if (Array.isArray(v)) {
    const flat = JSON.stringify(v);
    if (flat.length <= 220 || v.every((x) => typeof x !== 'object' || x === null)) return flat;
    return `[\n${v.map((x) => `${pad}  ${fmt(x, depth + 1)}`).join(',\n')}\n${pad}]`;
  }
  if (v && typeof v === 'object') {
    const flat = JSON.stringify(v);
    if (flat.length <= 420) return flat;
    return `{\n${Object.entries(v).map(([k, x]) => `${pad}  ${JSON.stringify(k)}: ${fmt(x, depth + 1)}`).join(',\n')}\n${pad}}`;
  }
  return JSON.stringify(v);
}

const outDir = path.resolve(__dirname, '../public/buildings');
fs.writeFileSync(path.join(outDir, `${ID}.json`), fmt(config) + '\n');

const indexPath = path.join(outDir, 'index.json');
const index: { id: string; name: string; address: string; type: string }[] = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
const entry = { id: config.id, name: config.name, address: config.address, type: config.type };
const next = [...index.filter((b) => b.id !== config.id), entry].sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(indexPath, JSON.stringify(next, null, 2) + '\n');

const sensorCount = config.floors.reduce((n, f) => n + f.sensors.length, 0);
console.log(`2200 Westlake generated: ${config.floors.length} floors, ${sensorCount} sensors, ` +
  `${config.systems.reduce((n, s) => n + s.nodes.length, 0)} MEP nodes, ${config.systems.reduce((n, s) => n + s.pipes.length, 0)} pipes`);
console.log(`  Whole Foods plate: ${Math.round(area(WFM)).toLocaleString()} sf (leased 47,367)`);
console.log(`  Aria plate ${Math.round(area(ARIA_TOWER)).toLocaleString()} sf · Arte ${Math.round(area(ARTE)).toLocaleString()} sf · Azur ${Math.round(area(AZUR)).toLocaleString()} sf · Retail ${Math.round(area(RETAIL)).toLocaleString()} sf`);
console.log(`  Roofs: Aria ${ARIA_ROOF} ft · Arte ${ARTE_ROOF} ft · Azur ${AZUR_ROOF} ft · garage ${Math.round(area(BLOCK) + area(GARAGE_P1)).toLocaleString()} sf`);
