# Digital Twin — Commercial Real Estate

Interactive 3D digital twin for mixed-use commercial buildings. Built with Next.js, Three.js (React Three Fiber), and Recharts.

**Live Demo:** [digital-twin-chi-seven.vercel.app](https://digital-twin-chi-seven.vercel.app)

## Features

### 3D View (`/`)
- Interactive 3D model with orbit controls; every building is drawn from its own data (floor outlines, elevations, structures)
- Each sensor is a small 3D model of its type (fan unit, lightning bolt, smoke detector, drop, elevator car, camera, bulb, gas cylinder) in its system colour; sensors in alarm turn amber / red, pulse and are listed in an open-alerts overlay
- In the X-Ray systems view each piece of equipment is a 3D model of what it is (supply tank, machine on a skid, cabinet, dial meter, valve, tee junction, riser, outlet) in its system colour, with a key in the legend
- X-Ray mode shows the MEP systems (electrical, HVAC, water, gas)
- `/?sensor=<id>` opens a sensor directly and points the camera at it

### Dashboard (`/dashboard`)
- Health header: critical / warning counts, sensors online, per-structure status
- Active alerts, then system cards and charts with a time-range selector and per-sensor drill-down

### Simulation (`/whatif`)
- **Saved simulations**: each simulation is a saved configuration that can be run as often as needed — a window of time (from now, or from a date, for hours, days or up to a year) and any number of items: weather, equipment out of service, a utility supply lost, what a sensor reads, a control or setpoint. Six starter simulations are there from the first visit (cold snap with boilers out, heat wave with half the heat rejection, more EV chargers, a sold-out weekend, a boiler lost tonight)
- **Create / edit** (`/whatif/new`, `/whatif/<id>/edit`): the items beside a 3D view of the building — click a piece of equipment or a sensor to add it; everything included is highlighted. Also reached from the 3D view's equipment panel ("What if this fails?")
- **Run and results** (`/whatif/<id>`): every run is stored (the newest 20 are kept). Findings in plain words, worst first; baseline-against-scenario charts; the alarms a forced reading would raise (none is raised); what depends on lost equipment or utilities; a table of the data; export as CSV or JSON

### Alerts (`/alerts`)
- Open / acknowledged / resolved tabs; each alert shows severity, location, current value against its limit
- Detail: chart with the alarm limit and fault period, evidence, impact, first-response runbook, related points and equipment, timeline
- Operator workflow: acknowledge, add notes, resolve with a resolution note, reopen
- **Fault simulator** — injects synthetic faults (per browser) into the building on screen — ten at 2200 Westlake, nine at Newmark Tower — so every scenario can be exercised end to end

The ten faults, their detection rules and the acceptance criteria are specified in
[docs/MONITORING_SCENARIOS.md](docs/MONITORING_SCENARIOS.md).

### Demo buildings

**2200 Westlake** (bundled, default) — the full-block complex at Denny Way / Westlake Ave in Seattle:

| Structure | What it is |
|---|---|
| Aria Tower | 18 storeys — 1 Hotel Seattle (153 keys, levels 1–11) and 33 Aria residences (levels 12–18) |
| Arte Tower | 15 storeys, 126 condominium homes, plaza-level shops |
| Azur Tower | 12 storeys, 102 homes incl. live/work lofts, fitness and terrace |
| Whole Foods Market | 47,367 SF anchor grocer on the Westlake Ave level |
| Westlake Shops | Two-level retail building with a rooftop garden |
| Parking Garage | Two levels, 412 stalls |

53 levels, 510 sensors, 78 MEP nodes. Footprints come from OpenStreetMap; the programme (storeys, unit and key
counts, tenants) from public sources. Installed systems follow City of Seattle permit records: a water-source
heat pump condenser loop with gas boilers (no chiller, no district steam), ThyssenKrupp elevators under
modernisation by Mitsubishi Electric, Whole Foods refrigeration racks A and B with a Micro Thermo controller,
EVgo fast chargers in the garage. Brands no public record names (BMS, fire panel, access control) are left
unnamed. Sensors, ratings and sizes are plausible demo data, not as-built records; the chiller node and its
"Chilled Water Supply" point exist only for the chiller-degradation demo scenario. Regenerate with
`npm run generate:2200-westlake` (`scripts/generate-2200-westlake.ts`).

**Newmark Tower** (bundled) — the half block on the west side of 2nd Ave between Union St and Pike St in
downtown Seattle (1991):

| Structure | What it is |
|---|---|
| Newmark Tower | 1415 2nd Ave — 24 storeys: an amenity level with the pool and spa, then twenty floors of all-electric homes numbered 5–25 |
| Target | 1401 2nd Ave — three-level store (103,000 sq ft, the city's "Pike Plaza"), opened 2012, with a CVS Pharmacy and a grocery department |
| Parking Garage | Two levels below grade (45,590 sq ft), with residents' Tesla Wall Connectors |

28 levels, 297 sensors, 49 MEP nodes. **Assumption: the tower, the store and the garage are treated as one
property under one management** — in reality the condominium association and the retail owner are separate
parties, and the city keeps a separate energy record for each. Footprints come from OpenStreetMap; floor
areas, storeys and the year built from the city's energy benchmarking records. Installed systems follow City
of Seattle permit records: the store's four rooftop units with VAV boxes, its refrigeration equipment with
temperature sensors, its 2012 fire alarm, the Mitsubishi Electric parking and freight elevators and four
escalators; the tower's electric baseboards with ductless heat pumps added home by home, its pool
dehumidification unit and pool / spa boiler, Otis elevators (two modernised in 2013), the EST3-to-EST4 fire
alarm migration of 2026; the garage's six EV panels and Tesla Wall Connectors. Not from any record, and demo
data only: every sensor, rating and size, which department sits on which store level, ten homes to a floor
(inferred from unit numbers), which level holds the amenities, the fuel of the pool boiler and the generator.
Regenerate with `npm run generate:newmark-tower` (`scripts/generate-newmark-tower.ts`); both generators share
`scripts/twin-kit.ts`.

What each bundled building has:

| | 2200 Westlake | Newmark Tower |
|---|---|---|
| 3D twin, sensors, systems, generated telemetry, alert rules, early warnings | yes | yes |
| Real-world data (weather, fire dispatch, outages, earthquakes, reported energy, permits) | yes | yes |
| Behaviour model, simulations, energy comparison | yes | no — see below |
| Fault simulator scenarios | ten | nine (no chiller) |

The behaviour model describes one kind of plant — heat pumps on a shared condenser loop with gas boilers —
which Newmark Tower does not have, so the model is not run on it (`src/lib/model/registry.ts`): a building
has a model only when it is listed there, whether or not it has real-world data.

## Several locations under one management

Every screen shows one building — the one chosen in the top bar. With more than one location that is not
enough on its own: a fault at one would go unseen while the other is on screen. So:

- **The bell counts every location.** Its number is the open alerts of all the organisation's buildings; its
  label and tooltip say how many are at the building on screen and how many elsewhere.
- **The building selector** shows each building's state (a dot, and "2 critical" / "3 open"), and carries a
  dot when closed if a location that is not on screen needs attention.
- **Dashboard and Alerts** open with a line for each *other* location that has something open — which
  location, how many, the most severe alert in words — and a button that goes there. Nothing is shown while
  the others are normal.
- **Buildings** (`/buildings`) shows every location's state and sensors online; clicking it opens that
  location's alerts.
- **A location that cannot be evaluated is "status unknown"**, listed and marked — never shown as normal.
- **Links open on the building they are about.** `/?sensor=…`, `/?alert=…`, `/?incident=…`,
  `/?node=…`, `/alerts?alert=…` do not say which building they belong to; the app asks
  (`GET /api/portfolio/locate`) and switches. `?building=<id>` names one outright. Switching by hand
  afterwards is not undone.
- **The technician's jobs say where they are**: the job list and the job page give the building's name and
  address (two locations can each have a "Walk-In Freezer"), and the job's 3D link opens that building.
- **The fault simulator** offers the scenarios of the building on screen, says when simulated faults are
  running at another location, and counts only this building's. "Reset all" still clears every location.

```
GET /api/portfolio            → { locations: [{ buildingId, name, address, status, open, critical, warning,
                                   unacknowledged, sensorsTotal, sensorsOffline, top }], totals }
GET /api/portfolio/locate?building=|sensor=|warning=|node=|alert=|incident=   → { buildingId | null }
```

Both answer only about the caller's own organisation. The summary is the alert service's own answer per
building (`src/lib/portfolio/`), polled every 15 s by one shared store in the browser.

**Not there yet:** incidents, early warnings, costs and work orders are still listed per building (the
technician's job list is the exception); Newmark Tower has no behaviour model, so no simulations or energy
comparison; the audit log names buildings by id.

## Tech Stack

- **Next.js 16** (App Router, Turbopack)
- **React Three Fiber** + **@react-three/drei** (3D rendering)
- **Recharts** (data visualization)
- **Tailwind CSS v4** (styling)
- **TypeScript** (strict mode)

## Telemetry

Real readings posted to `/api/ingest` are stored in the `sensor_readings` hypertable and used whenever a sensor
has them. Otherwise telemetry is synthetic and deterministic (same sensor + same timestamp = same value),
following each point's range and rating: comfort zones swing with the day, controlled points (freezers, chilled
water) hold their setpoint, electrical load is a fraction of the panel rating, and so on.

## Real-world data

Real data about each bundled building's site (`GET /api/realworld?buildingId=…`) is shown inside the views it bears on, not on a page of its own: a row of **Site conditions** tiles on the dashboard (each opens its full detail in place), a line of real context in every system drill-down, sensor panel and alert, and an "Around this structure" block in the 3D view's floating window. All of it comes from public sources that need no key and no access to the building; requests carry only the block's public addresses and coordinates.

Every figure carries one of two small marks (`src/components/DataOrigin.tsx`): a **green plug** for real data and a **violet flask** for test data — generated sensor readings and simulated faults. Violet is used for nothing else. A sensor turns green on its own once the building feeds it real readings through `POST /api/ingest`.

| What | Source |
|---|---|
| Outdoor temperature, humidity, wind, forecast, weather alerts | National Weather Service (`api.weather.gov`, station KBFI, each site's own forecast grid point) |
| Fire alarms, elevator rescues, gas odors and fires dispatched to the block | Seattle Fire real-time 911 calls (`kzjm-xkqj`). Medical responses are never requested or shown. |
| Power outages within a mile | The feed behind Seattle City Light's outage map — undocumented, may change |
| Earthquakes within 150 km | U.S. Geological Survey |
| Electricity, gas, ENERGY STAR score per year, 2015 onward | Seattle Building Energy Benchmarking (`teqw-tu6e`): building 657 for 2200 Westlake — one record for the whole block; buildings 26984 (tower) and 34348 (store) for Newmark Tower, added together year by year, with each record listed under the totals and no combined score |
| Elevator, boiler, refrigeration, mechanical, sprinkler and electrical work | Seattle SDCI permits (`c87v-5hwh`, `c4tj-daue`) |

Each source is cached in memory for a few minutes and fails on its own: one that does not answer is shown as unavailable, never replaced with invented values. The sources and addresses of each site are configured in `src/lib/realworld/site.ts`; every request is about that site's own addresses and coordinates.

## Behaviour model

Sensor readings in the twin are generated point by point; they do not know how the building works. The behaviour model (`src/lib/model/`, `GET /api/model?buildingId=…&hours=…`) adds that: a small, deterministic physics model of the plant, shown as the **Plant model** section of the dashboard and as a "Modelled now" block in the 3D view's floating window. It runs alongside the sensors and does not change what any of them reads.

**What is modelled**, on a 15-minute grid for the hours before and after now:

- each structure's heating and cooling load from an energy balance — heat lost through the envelope and outdoor air against the outdoor temperature, minus the heat from lights, equipment, people and sun;
- water-source heat pumps moving that heat from or to the shared condenser loop (their efficiency also gives their electricity);
- the loop temperature, with thermal mass: gas boilers B-1 to B-8 stage on to hold it at 65 °F, heat rejection holds it at 90 °F, and in between it floats;
- gas use (loop boilers, plus hot water and cooking) and electric demand per structure and in total (lights and equipment, heat pumps, Whole Foods refrigeration, the garage's EVgo chargers, loop pumps and fans).

Heat is conserved exactly: heat into the loop minus heat out equals the change in the heat it stores.

**What is real and what is generated.** The outdoor temperature is real wherever the National Weather Service publishes it — observed for the past, its forecast for the next 24 hours — and every input point carries its origin (`real`, `forecast` or `generated`). Gaps, anything beyond the forecast, and the whole series when the weather source does not answer are filled from a generated Seattle climate profile (monthly normals with a daily swing), and the response says so. Sun and schedules of use are always generated. Every output is modelled, never measured: it carries the violet flask, with "modelled from real outdoor temperature" or "from generated weather" as its detail; real inputs carry the green plug. In the outdoor-temperature chart observed is solid, forecast dashed and generated dotted.

**Assumptions.** Every number the model rests on — heat loss per square foot, heat-pump efficiency, boiler count and size, loop volume and setpoints, charger power and so on — is in one table, `src/lib/model/assumptions.ts`, each with a plain label, a unit and where it comes from (public record, engineering estimate, or estimate adjusted to the reported energy). The dashboard lists the same table.

**The check.** A modelled typical year (generated climate) is compared with the electricity and gas the block reports to the city. The twin's floor plates add up to more floor area than the city's record covers, so the modelled totals are scaled to the reported floor area first; the model is expected to land within ±25 %, and the dashboard shows both figures and the difference. The report may not include every meter on the block, so agreement means the model is plausible, not exact.

`simulate(plant, inputs, options)` accepts overrides — boilers or heat rejection out of service, more chargers, another outdoor temperature, scaled use of the space — for what-if runs.

## Early warnings

The alert rules speak up when a limit is crossed (or, for two faults, when a breach is close). Early warnings come before that: every analog point (temperatures, electrical load, water and gas flow — 265 of the 510 points; status points, event counts and elevator load are left out, a drift means nothing there) is compared with what it is **expected** to read, and a point that keeps moving away from that is listed in plain words — *"Chilled Water Supply is drifting up 0.35 °F/h — expected 44.0 °F, reading 44.8 °F — reaches its 48 °F limit in about 9.5 h (8–12 h)"* — on the dashboard (under the health overview), above the alert list, in the 3D view's floating window and on the point itself. Code: `src/lib/predict/`; `GET /api/predictions?buildingId=…`.

**Expected value and normal band.**

- *Generated sensors:* the fault-free profile of the generator itself — no simulated fault, no sample noise. The band is the range that sensor's healthy noise can reach at that moment, never narrower than 2 % of the instrument range.
- *Real (ingested) sensors:* the sensor's own history — the median of its readings at the same time of day one day earlier (± 30 min); with less than a day of history, the median of its readings before the last three hours. The band is three robust standard deviations of how far it normally strays from that, with the same 2 % floor. A sensor with under an hour of history is not judged.

**What is reported.** Nothing while a reading is inside its band. Once it has been outside on one side for at least three consecutive 5-minute readings, a robust (Theil–Sen) line is fitted to actual − expected:

- a steady trend away from expected (Mann–Kendall z ≥ 3.3, explaining at least one band half-width, half of the deviation and five times the scatter around the line; a single step is not a trend) is a **drift**. It is projected forward on top of the expected shape of the hours ahead to give the time until the alarm limit on that side is reached, with a range (the rate taken 25 % faster and slower, or more when the readings disagree) and a confidence;
- a deviation of at least two band half-widths that has lasted 30 minutes without a trend is **off-expected** — no time is promised.

Of the ten fault scenarios this catches the slow ones: the chiller drift is announced about an hour after onset — two to three hours before its alert — with the time to the limit within ± 25 minutes of the truth, and the water leak shows as off-expected 25 minutes before its 60-minute rule fires. Step faults (power loss, sensor offline, fire, gas leak, overload, a stopped elevator) give no notice and none is invented; the two fast ramps (freezer, ballroom) reach their alert or their limit before a trend can be established. With no fault, nothing is ever listed (tested across 7 days for all 510 points).

**Advisory.** An early warning is not an alert: it has no workflow, is not stored, does not count in the navigation badge, the tabs or the health overview, and the predictor never writes to the alert registry or changes what `/api/alerts` answers. A point drops off the list the moment it has an alert, is at or past a limit, or goes offline — from there on it is the alert engine's.

**Real and test data.** Warnings computed from generated readings carry the violet flask, like the readings themselves; on a real sensor the reading carries the green plug and the expected value is labelled as derived from that sensor's own history. In the trend charts (periods up to 24 h) the expected value is the dashed gray line inside a faint band of normal variation, and a point with a drift warning gets a dotted projection to its limit. `GET /api/predictions/expected?buildingId=…&sensorId=…&from=…&to=…&interval=…` returns that line, band and projection.

**Seeing one.** The simulator's normal *Start fault* backdates every fault so its alert fires at once. For the two slow faults the simulator also offers *Start early — warning before the alert* (test data): the same scenario with a recent onset, so the early warning is on screen for a while before the alert takes over.

The plant-level behaviour model is not used here: its electric demand is calibrated to the block's yearly energy report and the panel sensors to their own ratings, so the two are not on a common basis and their difference says nothing about a fault.

## Simulation

Saved simulations (`src/lib/simulations/`, `/api/simulations/*`) are built on the what-if engine described here: several items with their own time spans, utility losses, forced sensor readings checked against the monitoring rules, windows of up to 366 days (results kept every 15 minutes up to 14 days, hourly up to 92 days, daily beyond), stored runs and export. The single-run engine below is still what `POST /api/whatif` answers.

The behaviour model answers "what is the plant doing"; **Simulation** (`/whatif`, `src/lib/whatif/`, `POST /api/whatif`) answers "what would it do if…". A run is the model twice over the same hours — the baseline as things are, and a scenario with the changes — and the two compared. Both share the 12 hours of warm-up before now, so they start from the same loop temperature, and every change takes effect from now on (default: the next 48 hours).

**What can be changed.**

- *Outdoor temperature:* a shift in °F, or a named design day — a **cold snap** (20 °F overnight low, 32 °F afternoon high, January sun) or a **heat wave** (95 °F high, 68 °F low, July sun). Changed weather is eased in over the first 6 hours from the present temperature.
- *Boilers out of service* (0–8), *heat-rejection capacity* in service (%), optionally only inside an **outage window** (starts in *n* hours, lasts *m* hours).
- *More EV chargers* in the garage.
- *Use of the space* for hotel floors, homes and shops, as a percentage of the typical schedule (a sold-out weekend is hotel 130 %, shops 120 %).
- *One piece of equipment out of service* (see the dependency graph below).

`simulate()` gained one backward-compatible option for this, `equipmentAt(point, index)`, which gives the equipment in service at a single step; without it a run is exactly what it was.

**Findings.** The comparison is turned into plain sentences, each with a level — *problem*, *watch* or *info* — and listed worst first:

- the loop leaving its 65–90 °F band, by how much and for how long;
- the loop reaching a trip temperature (45 °F / 105 °F), where heat pumps can no longer heat from it or cool into it: how many kBtu/h go unmet, when, which structures are affected, and an **estimate** of how their rooms would drift — at first (shortfall ÷ heat stored indoors per °F) and where they would settle if it lasted (shortfall ÷ heat lost per °F);
- boilers the loads call for against boilers in service — short, no spare (no N+1 margin) or spare — and the same for heat rejection;
- peak electric demand against the baseline, per structure, and against an assumed service capacity;
- gas and electricity over the period, with a rough cost difference;
- and when nothing bad happens, that: *"The plant rides through this: …"*.

With the current assumptions (eight boilers of 1,500 kBtu/h input at 84 %), a 20 °F night calls for six boilers: with two out the plant holds but has no spare; with three or more out the loop falls to 45 °F within a couple of hours and heating goes unmet. A 95 °F afternoon puts more heat into the loop than the 700 tons of heat rejection assumed can remove even with all of it in service — that capacity is an inferred figure sized for a normal Seattle summer.

**The dependency graph.** `dependentsOf(building, nodeId)` reads the twin's drawing — `systems[].nodes` and `pipes` of the building configuration, each pipe taken as "from feeds to" — and returns everything downstream of a piece of equipment: nodes, the floors and structures they sit on, and the monitored points of that system there. A dependent is a **hard dependency** when the drawing shows no way to feed it once the equipment is out, and has **another feed** otherwise. Boilers, heat rejection and the EV chargers are also mapped to the model, so "what if the Arte roof boilers fail" lists the dependents *and* runs the model with two boilers fewer (the model has all eight on one loop, so the other six carry the load as far as they can). Every answer is labelled *per the twin's drawing*, because that is all it is: a demo-level sketch, not the block's single-line or piping diagrams. It does not know which floors a riser serves beyond the nodes drawn, does not connect the systems with each other (losing gas or power is not followed through to boilers or pumps), and "another feed" only means another line is drawn — not that it is the same service or large enough.

**What is real and what is not.** The baseline's outdoor temperature is real where the National Weather Service publishes it (green plug) and generated beyond the forecast or when the source is down — the response says which. Changed weather is generated. Every output, every scenario figure, every finding, the drawing's dependents, the tariffs and the other assumptions carry the violet flask: *modelled — what-if scenario, not a measurement*. The assumptions a run adds to the model's own table are in `src/lib/whatif/assumptions.ts` (design days, heat stored indoors, service capacity, energy prices) and are listed with every result.

**A calculation and nothing else.** A what-if run reads the building configuration and the cached public weather. It writes nothing: no alert, no early warning, no database row, no cookie, no simulator state — `/api/alerts` and `/api/predictions` answer the same before and after.

```
POST /api/whatif                    { buildingId, changes?, hours? }
     → { baseline, scenario, comparison, findings, inputs (with origins), dependencies, assumptionsUsed, … }
     400 for a malformed body or a change the building cannot take, 404 for a building without a model
GET  /api/whatif/dependencies?buildingId={id}                 equipment that can be asked about
GET  /api/whatif/dependencies?buildingId={id}&nodeId={id}     what depends on it, per the twin's drawing
```

## API

```
GET  /api/buildings                 GET/PUT/DELETE /api/buildings/{id}
GET  /api/telemetry?sensorId={id}&from={ISO}&to={ISO}&interval={minutes}
GET  /api/alerts?buildingId={id}
GET  /api/portfolio                 GET /api/portfolio/locate?sensor={id}|alert={id}|incident={id}|node={id}
GET  /api/predictions?buildingId={id}
GET  /api/predictions/expected?buildingId={id}&sensorId={id}&from={ISO}&to={ISO}&interval={minutes}
POST /api/alerts/actions            { buildingId, alertId, action, actor, note? }
POST /api/whatif                    { buildingId, changes?, hours? }
GET  /api/whatif/dependencies?buildingId={id}&nodeId={id}
POST /api/ingest                    { api_key, readings: [...] }
```

## Getting Started

```bash
npm install
npm run db:up        # local Postgres (TimescaleDB) + Neon protocol proxy in Docker
cat >> .env.local <<'EOF'
DATABASE_URL=postgres://postgres:postgres@db.localtest.me:5439/main
NEON_LOCAL_PROXY=db.localtest.me:4444
INGEST_API_KEY=dev-key
EOF
npm run db:seed      # tables (the demo buildings are bundled; seeding stores an editable copy of each)
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Against Neon, set `DATABASE_URL` only.
New columns and the `alert_actions` table are added automatically on first use.

## Tests

```bash
npm test             # unit tests: detection rules, scenarios, latency, healthy baseline (fixed clock)
npm run test:e2e     # Playwright: all ten scenarios end to end (needs the local database)
```

## Deploy

```bash
npx vercel --prod
```

## Platform layer and parallel development

The app is growing into a multi-user system. The shared layer — roles and the
permission matrix, sessions, tenants, the audit trail, and the contracts for
incidents, work orders, integrations, freshness and money — is in
`src/lib/platform/`, with an admin shell at `/admin`. See
[docs/PLATFORM.md](docs/PLATFORM.md) (contracts, permissions, database, hosting
constraints, who owns which files) and
[docs/PARALLEL_DEV.md](docs/PARALLEL_DEV.md) (one worktree, database and port
per team). `npm run db:migrate` applies the platform schema (idempotent,
additive only); `npm run db:seed` includes it.

## Dollars: tariffs, cost assumptions and estimates

Every dollar figure in the app is an **estimate**: a quantity × a rate, shown as
a **range** (low – high, with the expected value), with the breakdown and the
assumptions one click away. Each input says where it comes from — a real
reading or published rate (green plug), a value an administrator configured (no
mark), or a demo estimate (violet flask). One demo input is enough to mark the
whole figure "includes demo estimates". Code: `src/lib/costing/` (pure core),
`src/components/costing/`, `src/app/admin/costs/`, `src/app/api/costs/`.

**The cost book.** Utility tariffs (electricity energy and demand, gas, water,
sewer, a carbon price) and about fifty cost assumptions (labour, equipment
replacement, downtime by space use, spoilage, water damage, emissions factors,
the chance a warning ends in a failure), each with low / expected / high, a
unit, an origin and notes. Built-in defaults live in
`src/lib/costing/defaults.ts`; the demo tenant's rows are seeded into the
platform `tariffs` and `cost_assumptions` tables on first use (insert-only);
other tenants, and a database that is unavailable, get the built-in defaults.
**None of the defaults is verified**: the utilities' rate pages refused
automated requests when the table was written, so every tariff is a demo
estimate that names the page where the published rate can be checked.
Administrators replace them in **Admin → Costs & tariffs** (`costs.edit`); a
changed value becomes *configured*, or *real* when its published source is given.

**What is estimated**

| | Figure | How |
|---|---|---|
| Alert | Cost so far, and what the next hour and day add | Energy and water wasted (reading over expected × duration × tariff), business impact (downtime, spoilage, water damage × the floor area the point watches and how that space is used), and the call-out. Parts are not counted. |
| Early warning | Expected saving from acting now | (chance of failure × what the failure would cost) − (planned call-out + planned parts). The low end can be negative. |
| Simulation | Scenario minus baseline | Energy, billed demand and gas at the cost book's tariffs, plus the impact of unmet heating or cooling. The what-if module's own rough `costUsd` is unchanged. |
| Dashboard "Money" | Cost of faults, avoided cost, reported minus modelled energy | See below. |

Insurance credits, environmental credits and a carbon price are listed as
**possible upside — not included in any total**.

**Savings method and its limits** (`src/lib/costing/baseline.ts`). Expected
energy for a period = the behaviour model's typical year, scaled to the floor
area the city's record covers, × days / 365. Actual = the latest year the block
reported to the city × days / 365. Both are priced at the cost book's flat
tariffs; the difference is priced once, on the difference in energy. Limits: a
yearly total pro rata does not know which days the energy was used, so it is not
a measurement of the period; the model runs a typical year on a generated
climate while the report is one actual year; the report may not cover every
meter. It shows the model is plausible — **it is not metered savings**, which
need interval meter data. "Avoided cost" is likewise an estimate: what a fault
that has cleared or been resolved would have added had it run on unnoticed for
the assumed time (`avoided.undetected.hours`).

**Who sees money.** Roles with `financials.view` (administrator, property
manager, operator, owner). For a technician or viewer the dollar blocks are not
rendered, the cost book is not requested, and every `/api/costs/*` endpoint
answers 403.

**API** (tenant-scoped; writes are audited)

| Endpoint | Permission | |
|---|---|---|
| `GET /api/costs/tariffs`, `GET /api/costs/assumptions` | `financials.view` | Every rate with range, unit, origin, source, what it feeds |
| `PUT` on either | `costs.edit` | `{ key, value, low, high, origin?, reference?, notes?, effectiveFrom? }` |
| `POST` on either | `costs.edit` | `{ action: "reset", key }` — back to the demo default |
| `GET /api/costs/book?buildingId=` | `financials.view` | The effective book in one answer (the browser computes from it) |
| `POST /api/costs/estimate` | `financials.view` | `{ kind: "alert" \| "prediction" \| "whatif" \| "incident", … }` → `{ estimate }` |
| `GET /api/costs/summary?buildingId=&days=` | `financials.view` | The dashboard's money view |

For incidents: `estimateIncidentCost(incident, { book, building, alerts, now })`
from `@/lib/costing` returns a `CostEstimate`; its `money` is the `Money` to
store in `Incident.costEstimate`.

## Integrations and data freshness

Admin → Integrations lists every data source with its health (status, last
received with age, expected cadence, messages in the last hour and day, mapped
and unmapped points) and lets an administrator add a LoRaWAN or edge-gateway
integration, rotate its inbound token (shown once), enable or disable it, send
a test message, and map incoming points to twin sensors with a unit
conversion. The six public feeds appear as built-in integrations.

- Inbound endpoints: `POST /api/ingest/lorawan/{integrationId}` (The Things
  Stack v3 uplink JSON) and `POST /api/ingest/gateway/{integrationId}` (batches
  of points), authenticated with the integration's token. The original
  `POST /api/ingest` is unchanged.
- "Simulate device traffic" (violet, demo only) sends generated uplinks through
  the real endpoint; their readings are labelled test data, never real.
- Every displayed value says how old it is: quiet "updated 3 min ago" when
  fresh, an amber clock when late, a prominent "STALE" label when the source
  has stopped.

Formats, authentication, mapping and how freshness is computed:
[docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). Optional environment variable:
`INTEGRATIONS_SECRET_KEY` (encrypts outbound credentials; without it only
`env:NAME` references are accepted).

## Incidents and work-order handoff

Related alarms are grouped into one **incident**; a property manager sends a **work order** to the maintenance system; the technician works it; the twin shows the progress and checks the readings when the job is done. Alarms themselves are untouched: incidents only read them.

- **Where**: Alerts page → *Incidents* (list and detail, `/alerts?incident=<id>`); Dashboard → *Open incidents*; technicians → *My work* (`/tech`, phone-first); the stand-in maintenance system's own screen → `/tech/demo-maintenance`.
- **Grouping** (`src/lib/incidents/grouping.ts`, pure and deterministic): same point or same piece of equipment; same structure and system within 30 minutes; cause → effect from the twin's drawing (a power loss on a panel and what hangs off it, a plant fault and the air handlers it feeds). The probable cause is named with its reason. The drawing is demo-level, so every such reason says "per the twin's drawing".
- **Lifecycle** (`reconcile.ts`): open → investigating → dispatched → in progress → resolved → closed. While a work order is under way the incident follows it. With no active work order an incident resolves when all its alarms have cleared, and reopens if the fault returns within a day. After a completed work order it shows *Fixed — verifying*, then *verified by readings at HH:MM*, or *Still out of limits after the fix* after 15 minutes — and the job then goes back to its technician as *Needs another look* (below).
- **Lazy**: nothing runs in the background. Incidents are brought up to date when they are asked for; a mirrored work order older than 30 s is refreshed from the maintenance system when read. With the database unavailable the list is a computed, read-only grouping.
- **Scope**: real and simulated alarms never share an incident. The simulated faults of one visitor are grouped with each other and only that visitor sees their incidents.
- **Maintenance systems** (`src/lib/maintenance/`): the twin talks to one through a `MaintenanceConnector` (`src/lib/platform/workOrders.ts`). *Demo Maintenance* (`mock/`) is a built-in stand-in with its own table and API (`/api/maintenance/mock/*`) — **test data**, marked with the violet flask. It reports changes through the same path a real system would: `POST /api/workorders/webhook/<system>`, authenticated by the connector (`x-maintenance-token`; set `MOCK_MAINTENANCE_WEBHOOK_TOKEN`, otherwise a server-side value is derived). `genericRest.ts` is a documented, disabled example for a real system with a REST API: adding one is that file plus one entry in `registry.ts` and one line in `service.ts`.
- **Photos**: only the name, type and size are recorded — the demo hosting has no file storage, and the screens say so.
- **Who may do what**: everyone signed in reads; `incidents.manage` edits; `workorders.dispatch` sends work orders; `workorders.update` works them — a technician only their own (checked on the server). Dollar estimates (`Incident.costEstimate`) are shown only with `financials.view`.

| API | |
|---|---|
| `GET /api/incidents?buildingId=` | the building's incidents (`IncidentsResponse`, `src/lib/incidents/types.ts`) |
| `GET /api/incidents/[id]` · `PATCH` | one incident with alarms, equipment, timeline, work order · status / title / summary / note |
| `POST /api/incidents` | a proactive incident from an early warning |
| `POST /api/incidents/[id]/dispatch` | send a work order |
| `GET /api/workorders?assignee=me` · `GET /api/workorders/assignees` | work orders · who can be assigned |
| `GET /api/workorders/[id]` · `POST` | the job as the technician needs it · accept, start, hold, complete, reopen, eta, note, hours, parts, photo |
| `POST /api/workorders/webhook/[system]` | a maintenance system reporting a change (token, no session) |

Tests: `tests/incidents-*.test.ts`, `tests/maintenance-connector.test.ts`, `e2e/incidents.spec.ts`; the rules below in `tests/walkthrough-workorders.test.ts`, `tests/walkthrough-tenant.test.ts`, `e2e/walkthrough-tech.spec.ts`.

### Work-order status: who may change it, and how it is recorded

- **Validated in the twin.** A technician's status change is checked against `canTransitionWorkOrder` (`src/lib/platform/workOrders.ts`) before anything is sent to the maintenance system (which checks again by its own rules): `409` otherwise. `completed` and `cancelled` are final.
- **A job is completed only by an explicit complete action** — the technician's button, or the maintenance system reporting it. No rule completes a job: not alarms clearing, not an incident being resolved or closed, not a simulation being reset.
- **Reports from the maintenance system are not taken at their word** (`applyUpdate`): a report older than the mirror (a webhook delivered late, a poll that read the system before a change the mirror already has) only contributes its notes; a status is applied only when it follows from the mirror's by the transition rules (in one step or several — a polled system can move twice between reads) or is the reopening of a completed job. Anything else is refused and audited (`workorder.sync_rejected`). A sync merges into the mirror as it is at that moment, not into the copy the request read earlier.
- **Attributable.** The incident timeline names who made each change (the maintenance system reports it as `WorkOrderUpdate.changedBy`; before, every change made from the twin read "Demo Maintenance"). The audit trail has `workorder.<action>` with the user, their session id, and `from` → `to`; `workorder.sync` for what the maintenance system reported (by webhook or by poll); `mock_maintenance.<action>` for changes made inside Demo Maintenance. The demo personas are shared accounts, and work orders are per organisation, not per visitor: **every visitor signed in as the demo Technician sees and can work the same jobs** — the session id in the audit trail is what tells them apart.
- **Another visitor never changes your simulated incident.** Incidents are brought in line with the alarms only for the requester's own view: a requester who cannot see an incident's simulation does not list it, reconcile it, or touch its work order.
- **The technician's buttons** (`/tech/[id]`): *Complete* has a row of its own — it never appears where *Start* or *Resume* was a moment before — and all buttons pause for a moment after each change, so a second tap cannot land on a button that has just moved under the finger.

### Needs another look

When a job has been completed for longer than the verification period (15 min, `VERIFY_GRACE_MS`) and an alarm of its incident is still present, the twin marks the mirrored work order (`WorkOrder.followUp`, column `work_orders.follow_up`): **Needs another look — readings still out of limits**, with the reading as it was then. The job itself stays completed. It is listed first in the technician's *My work*, and the job page offers **Take another look — reopen this job**: that reopens the same work order through the maintenance connector (`MaintenanceConnector.reopenWorkOrder`, completed → in progress — the only way out of `completed`, `WORK_ORDER_REOPEN_TRANSITIONS`); for a system that cannot reopen a finished job a linked follow-up work order is created instead. If the readings return inside limits before anyone reopens it, the mark is withdrawn and the first fix stands as *verified by readings*. The check runs when incidents are read and also from the technician's own screens (`/api/workorders`), always limited to incidents the requester can see. Timeline and audit record it as the twin's rule (`workorder.needs_another_look`, `…_cleared`, `workorder.reopen`).

### Clearing test data

Only ever simulated incidents (`scope ≠ ''`) and the work orders raised for them in a **test** maintenance system (Demo Maintenance); each statement in the store repeats both conditions, so nothing from real alarms can match. A simulated incident whose work order is in a real system is left alone.

- **Simulator → Reset all** (`DELETE /api/simulator`, `simulator.run`): the simulated incidents of the runs in that browser's simulator cookies, with their timeline, their test work orders and the rows in Demo Maintenance.
- **Retention**: simulated incidents not changed for `SIMULATED_RETENTION_MS` (7 days, the same as simulated alarms) are removed lazily, at most once an hour per server instance, when incidents are read.
- **Demo Maintenance → Clear completed test jobs** (`DELETE /api/maintenance/mock/workorders?finished=1`, administrators — `integrations.manage`): the completed and cancelled jobs of simulated incidents, in the mirror and in Demo Maintenance. Open jobs stay.

Each is audited (`simulator.test_data_clear`, `simulator.test_data_purge`, `workorder.test_clear`).

## Sign-in, roles and the audit trail

Every page and API needs a signed-in user (the request gate is `src/proxy.ts`);
`POST /api/ingest` stays machine-to-machine with its API key. Sign-in is our
own — email + password (scrypt), an opaque session token in an HttpOnly cookie
with only its hash stored — and the public demo also offers three one-click
demo personas on `/login`: **Admin**, **Property manager** and **Technician**,
each seeing only what its role allows. Admin → Users manages people and roles;
Admin → Audit log shows who did what. Details, endpoints, the persona table and
how tests sign in: [docs/IDENTITY.md](docs/IDENTITY.md).

`npm run db:seed` creates the demo personas (`npm run db:migrate:auth` alone
re-applies the identity schema; the app also applies it on first use).

## 3D fault view

A fault is one click away from the 3D view showing **that problem and only that
problem**: the building turns to an x-ray shell, the systems that have nothing
to do with it are hidden, and what is relevant is drawn by the part it plays.

| Mark | Role | How we know |
|---|---|---|
| ◆ pulsing, in the severity's colour | **Cause** — where the fault is, or the equipment that most probably causes it | the point: measured; the equipment: inferred |
| ■ in the status colour | **Affected** — in alarm, or named on the incident | measured / named |
| ● sky, dashed link | **Fed by** (upstream: what supplies it) | the twin's drawing |
| ○ white, solid link | **Feeds** (downstream: what it supplies) | the twin's drawing |
| ▫ grey outline | **Evidence** — a point worth reading beside the fault | related by floor and kind |
| dotted grey line | a point tied to equipment | **inferred**, never drawn |

Links carry arrows in the direction of flow. Only the cause pulses. The scene
labels the few most important items, placed so that nothing overlaps; the panel
lists all of them. **Show everything** brings the rest back, faintly.

Ways in: **View fault in 3D** on an alert, the cube on an alert row and on an
early-warning card, an alert in the list over the 3D view, and these addresses:

```
/?alert=<alertId>                           an alert
/?warning=<sensorId>                        an early warning
/?incident=<incidentId>                     an incident (with its work order)
/?node=<nodeId>&focus=1[&trace=feeds|fedby] equipment: what it feeds / what feeds it — no fault needed
/?sensor=<sensorId>&focus=1                 one point and what it hangs off
```

`?sensor=`, `?structure=` and `?floor=` without `focus=1` mean what they always did.

The **fault focus panel** (a bottom sheet on a phone) says what is wrong, lists
what is affected by role, shows the live values with how old they are, the
trend of the main point with its expected band, the work order (status,
technician, ETA, latest note) and a cost estimate when the reader may see
money, and offers the next actions for the reader's role: acknowledge, open the
alert or incident, send a work order, "what if this stays failed?", and for
a technician "open my work order". Every mark, label and list row has a
**context menu** (click, long-press, right-click, or the ⋯ button): focus on
this · show what it feeds · show what feeds it · show related points · open
trend · what if this fails. `,` and `.` step along the chain; `Esc` goes back
one level and then out to where you were.

**What it can and cannot say.** The relevant set is computed in
`src/lib/faultFocus` from three sources that are never mixed up: readings
(*measured*), the pipes and feeders of the twin's drawing (*per the twin's
drawing*), and rules that tie a point to equipment by name, floor and system
(*inferred* — the drawing does not connect points to equipment). The drawing is
a demo-level sketch and does not connect the systems with each other, so a
power loss is not followed through to the pumps and fans that need it. The
panel states this under "How we know".

```
GET /api/fault-focus/context?buildingId={id}&alertId={id} | &incidentId={id}
    → { incident, incidentsAvailable, cost }   the incident / work order and cost estimate beside a problem;
      asks /api/incidents and /api/costs/estimate on the server and answers null for what is not there
```

The words for the parts a thing plays — Cause, Affected, Fed by (upstream), Feeds (downstream), Evidence — are defined once, in `src/lib/faultFocus/text.ts`, and used by the key, the panel, the list, the context menu and the tooltips.

## App shell

The shell (`src/app/layout.tsx`, `.app-shell` in `globals.css`) is exactly the visible viewport (`100dvh`, which follows a phone's address bar) and the document never scrolls: the top bar keeps its 56 px and `<main>` takes the rest. A page scrolls inside `<main>` (or inside its own `h-full overflow-y-auto` container). Do not size a page with `100vh` / `h-screen`. `<main>` is `position: relative`, so that an absolutely positioned element inside a page (a visually hidden input, a popover) stays within it instead of making the whole document scroll.

## Handouts

`docs/handouts/` holds two printable documents built from screenshots of the demo site:

- `marketing-one-pager.pdf` — a one-page overview for prospects.
- `technician-guide.pdf` — a 12-page getting-started guide for a building technician, with step-by-step screenshots.

The `.html` files and `img/` are their sources. Everything shown in the screenshots is generated test data.
