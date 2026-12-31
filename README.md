# Digital Twin — Commercial Real Estate

Interactive 3D digital twin for mixed-use commercial buildings. Built with Next.js, Three.js (React Three Fiber), and Recharts.

**Live Demo:** [digital-twin-chi-seven.vercel.app](https://digital-twin-chi-seven.vercel.app)

## Features

### 3D View (`/`)
- Interactive 3D model with orbit controls; every building is drawn from its own data (floor outlines, elevations, structures)
- Colour-coded sensor cubes; sensors in alarm turn amber / red, pulse and are listed in an open-alerts overlay
- X-Ray mode shows the MEP systems (electrical, HVAC, water, gas)
- `/?sensor=<id>` opens a sensor directly and points the camera at it

### Dashboard (`/dashboard`)
- Health header: critical / warning counts, sensors online, per-structure status
- Active alerts, then system cards and charts with a time-range selector and per-sensor drill-down

### Alerts (`/alerts`)
- Open / acknowledged / resolved tabs; each alert shows severity, location, current value against its limit
- Detail: chart with the alarm limit and fault period, evidence, impact, first-response runbook, related points and equipment, timeline
- Operator workflow: acknowledge, add notes, resolve with a resolution note, reopen
- **Fault simulator** — injects ten synthetic faults (per browser) so every scenario can be exercised end to end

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

Real data about the 2200 Westlake block (`GET /api/realworld?buildingId=…`) is shown inside the views it bears on, not on a page of its own: a row of **Site conditions** tiles on the dashboard (each opens its full detail in place), a line of real context in every system drill-down, sensor panel and alert, and an "Around this structure" block in the 3D view's floating window. All of it comes from public sources that need no key and no access to the building; requests carry only the block's public addresses and coordinates.

Every figure carries one of two small marks (`src/components/DataOrigin.tsx`): a **green plug** for real data and a **violet flask** for test data — generated sensor readings and simulated faults. Violet is used for nothing else. A sensor turns green on its own once the building feeds it real readings through `POST /api/ingest`.

| What | Source |
|---|---|
| Outdoor temperature, humidity, wind, forecast, weather alerts | National Weather Service (`api.weather.gov`, station KBFI) |
| Fire alarms, elevator rescues, gas odors and fires dispatched to the block | Seattle Fire real-time 911 calls (`kzjm-xkqj`). Medical responses are never requested or shown. |
| Power outages within a mile | The feed behind Seattle City Light's outage map — undocumented, may change |
| Earthquakes within 150 km | U.S. Geological Survey |
| Electricity, gas, ENERGY STAR score per year, 2015 onward | Seattle Building Energy Benchmarking (`teqw-tu6e`, building 657 — one record for the whole block) |
| Elevator, boiler, refrigeration, mechanical, sprinkler and electrical work | Seattle SDCI permits (`c87v-5hwh`, `c4tj-daue`) |

Each source is cached in memory for a few minutes and fails on its own: one that does not answer is shown as unavailable, never replaced with invented values. The sources and addresses are configured in `src/lib/realworld/site.ts`.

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

## API

```
GET  /api/buildings                 GET/PUT/DELETE /api/buildings/{id}
GET  /api/telemetry?sensorId={id}&from={ISO}&to={ISO}&interval={minutes}
GET  /api/alerts?buildingId={id}
GET  /api/predictions?buildingId={id}
GET  /api/predictions/expected?buildingId={id}&sensorId={id}&from={ISO}&to={ISO}&interval={minutes}
POST /api/alerts/actions            { buildingId, alertId, action, actor, note? }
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
npm run db:seed      # tables (2200 Westlake is bundled; seeding stores an editable copy)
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
