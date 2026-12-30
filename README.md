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

53 levels, 510 sensors, 74 MEP nodes. Footprints come from OpenStreetMap; the programme (storeys, unit and key
counts, tenants) from public sources. Sensors, equipment and ratings are plausible demo data, not as-built
records. Regenerate with `npm run generate:2200-westlake` (`scripts/generate-2200-westlake.ts`).

**Cascade Commons** — the original fictional 7-floor mixed-use building (114 sensors).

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
npm run db:seed      # tables + Cascade Commons (2200 Westlake is bundled and needs no seed)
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
