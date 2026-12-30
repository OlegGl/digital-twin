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

## API

```
GET  /api/buildings                 GET/PUT/DELETE /api/buildings/{id}
GET  /api/telemetry?sensorId={id}&from={ISO}&to={ISO}&interval={minutes}
GET  /api/alerts?buildingId={id}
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
