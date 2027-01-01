# Monitoring & Remediation — Scenarios and Acceptance Criteria

This is the specification the monitoring features are built and tested against.
**The scenarios and acceptance criteria here are fixed.** If a test fails, the
application is changed — never the scenario, threshold or expectation.

The shared types live in `src/lib/monitoring/types.ts`.

## 1. Who uses this and how

**Daily monitoring (operations engineer, start of shift and through the day)**

1. Open the Dashboard. In five seconds answer: *is anything wrong right now, where, and how bad?*
2. See open alerts ordered by severity, each with location (structure → floor → point), how long it has been going on, and the current value against its limit.
3. See which structures are healthy and how many sensors are reporting.
4. Glance at the 3D view: points in alarm stand out from normal ones.

**When there is a problem (triage → diagnose → act → verify → record)**

1. **Triage** — an alert appears (nav badge count goes up). Severity, location and a one-sentence summary are visible without opening anything.
2. **Diagnose** — open the alert: a chart of the point with the alarm limit drawn on it and the fault start marked; the evidence the engine used; the impact; related points and upstream equipment.
3. **Act** — a first-response runbook (ordered steps that can be ticked off); acknowledge the alert so the team knows it is owned; add notes.
4. **Locate** — jump to the 3D view with the point selected and highlighted.
5. **Verify** — when the fault is repaired the alert shows that the condition has cleared ("returned to normal") with the time.
6. **Record** — resolve with a resolution note; the alert moves to history with its full timeline.

## 2. Alert model

- An alert is one fault episode on one sensor: `id = faultType:sensorId:startedAt`.
- `condition`: `active` while the fault is present in telemetry, `cleared` once values are back to normal.
- `workflow`: `new` → `acknowledged` → `resolved` (and `reopen` back to `new`).
  An alert stays *open* until an operator resolves it, even after the condition clears
  (ISA-18.2 style: a returned-to-normal alarm still needs to be seen).
- Severity: `critical` (life safety, product loss, loss of service), `warning` (act within the shift), `info`.
- Operator actions (acknowledge, note, resolve, reopen) are stored in Postgres (`alert_actions`) with actor and time.
- Detection is evaluated on a **5-minute grid** over a **48-hour window** ending now: the last 24 h are scanned for faults, the 24 h before that provide the baseline.
- Real readings from `sensor_readings` are used when a sensor has any in the window; otherwise synthetic telemetry is used. Faults in real data are detected by the same rules.

### Alert registry (durability)

Detection alone only sees the last 48 hours, so every alert is **recorded when it is first detected**
(table `alerts`: id, building, scope, sensor, fault type, snapshot, first/last seen, condition) and the
record — not the sliding window — is the source of truth for identity and retention:

- **Identity is continuous.** While a fault stays present, later evaluations attach to the recorded alert
  for that sensor and fault type; its `id`, `startedAt` and `detectedAt` never change, however long it lasts
  (a week-long outage is one alert, acknowledged once).
- **Faults do not become their own baseline.** Samples that belong to a recorded episode are never used as
  baseline. While an episode is open, and for the 24 h after it, the baseline is the daily pattern
  (one value per 5-minute slot) recorded from the day before the episode started. A leak that runs for three days is still a leak; the day after an outage
  is not compared against the outage.
- **Open alerts never expire.** An alert stays listed until an operator resolves it, even when the fault
  cleared days ago and its samples have left the window.
- **Offline is sticky.** A sensor with no samples anywhere in the window is offline; a sensor that has ever
  delivered real readings stays offline (it does not fall back to synthetic data) until readings resume.
- **Real readings at any cadence.** A reading is carried forward for up to 10 minutes, so sensors that
  report every 10 minutes are evaluated normally; the offline gap is measured from the timestamp of the
  last reading. A sensor that reports less often than every 15 minutes is offline after missing two of
  its own intervals. Within a 5-minute bucket FIRE points use the maximum reading (a 30-second alarm is an alarm).
- **Simulated faults stay private.** An alert on a sensor targeted by a scenario run in the requester's
  simulation is always scoped to that run; operator actions on simulated alerts can never reach the shared scope.
- Storage is bounded: one snapshot per alert, at most 200 actions per alert, simulated records are deleted
  after 7 days. If the registry is unavailable the API still returns live detection (without history).

### Operator safety nets

- **A live fault cannot be silenced for long.** An operator may resolve an alert whose fault is still
  present (the UI warns clearly), but if the fault is still present 15 minutes after that resolve the
  alert is re-raised automatically: workflow back to `new`, with a timeline entry by `system`
  ("Re-raised — fault still present"). Until then the alert carries `reraiseAt`.
- **"Act now" and "sign off" are different.** Counts distinguish open alerts whose fault is present
  (`activeCritical`, `activeWarning`) from those that returned to normal and only await a resolve
  (`awaitingResolve`). A sensor is "in alarm" exactly while its fault is present.
- **Simulation history.** Resolved alerts of earlier simulation runs in the same browser stay in
  *Resolved* after a scenario is restarted or the simulator is reset (`dt_sim_hist` cookie);
  unresolved ones are dropped with their run.
- **Times** are shown in the viewer's local time everywhere; generated text carries durations, not clock times.

## 3. The ten faults

- "Sustained N min" means N / 5 consecutive 5-minute samples meet the condition (30 min = 6 samples).
- "Baseline" for a sample is the **median** of the same sensor's samples from 24 h earlier ± 30 min.
- "Rating" is the sensor's `max`.
- One alert per sensor, fault type and episode. An episode starts at the first sample that meets the
  lowest stage of the rule and ends at the first sample that meets none; a warning that escalates to
  critical is the **same alert** (same id) with a higher severity. `startedAt` is the first sample of the
  episode, `detectedAt` the sample at which the rule first fired.

| # | Fault type | Applies to | Rule | Severity |
|---|---|---|---|---|
| 1 | `hvac-zone-temp` | HVAC sensors with role `zone-temp` (or no role) | Above `alarm.high` (default 80 °F) or below `alarm.low` (default 62 °F) sustained 30 min | warning; **critical** when ≥ 5 °F beyond the limit sustained 30 min |
| 2 | `refrigeration-loss` | HVAC sensors with role `cold-storage` | Above `alarm.high` sustained 15 min → critical. Predictive: the value is ≥ 2 °F above baseline and the least-squares trend over the last 30 min projects crossing `alarm.high` within 2 h → warning with `prediction` | warning (predicted) → **critical** |
| 3 | `chiller-degradation` | HVAC sensors with role `chilled-water` | Predictive: the value is ≥ 1 °F above baseline, the least-squares trend over the last 6 h is ≥ 0.2 °F/h and it projects crossing `alarm.high` within 24 h → warning with `prediction`. Above `alarm.high` sustained 30 min → critical | **warning** (predicted) → critical |
| 4 | `water-leak` | WATER | Flow ≥ baseline + 3 GPM sustained 60 min → warning. Flow ≥ 90 % of rating sustained 10 min → critical (burst) | **warning** → critical |
| 5 | `electrical-overload` | ELECTRICAL | Load ≥ 80 % of rating sustained 30 min → warning. ≥ 95 % sustained 10 min → critical | **warning** → critical |
| 6 | `power-loss` | ELECTRICAL | Load ≤ 2 % of rating sustained 10 min while baseline ≥ 10 % of rating | **critical** |
| 7 | `sensor-offline` | all | No sample for ≥ 15 min up to now → warning. ≥ 60 min on a FIRE sensor → critical | **warning** → critical (life safety) |
| 8 | `fire-alarm` | FIRE | Any sample ≥ 1 (no delay) | **critical** |
| 9 | `elevator-fault` | ELEVATOR | Car load frozen at the same non-zero value sustained 30 min (car stopped with load — possible entrapment) → critical. Load 0 sustained 20 min while baseline ≥ 15 % → warning (out of service) | **critical** / warning |
| 10 | `gas-leak` | GAS | Flow ≥ 95 % of rating sustained 10 min → critical. Flow ≥ baseline + 2 therms sustained 30 min → warning | **critical** / warning |

A sensor that is offline raises only `sensor-offline` (no other rule fires on missing data).
`clearedAt` is the time of the first sample after the episode.

### Healthy baseline — no false alarms

With no scenario running, synthetic telemetry for **every sensor of every bundled building**
must produce **zero alerts**, evaluated at any time of day, across 7 consecutive days.
Synthetic profiles must therefore stay inside the limits above:

- ELECTRICAL load is a fraction of the panel's rating: it peaks at or below 75 % and never idles below 11 %.
- FIRE sensors read 0.
- `cold-storage`, `chilled-water` and `process-temp` points are controlled: they hold within ± 6 % of
  their range around its centre (a freezer ranged −12…2 °F sits at −5 °F ± 0.84 °F).
- `zone-temp` points keep the existing day/night comfort profile (about 66–78 °F).
- GAS peaks below 90 % of rating; WATER peaks below 75 % of rating.

## 4. Synthetic fault scenarios

Scenarios inject a fault into the synthetic telemetry of one sensor of the **2200 Westlake** building.
(Newmark Tower has nine scenarios of its own — `nmk-…`, `NEWMARK_SCENARIOS` in `src/lib/monitoring/scenarios.ts`:
the same fault behaviours on its own points, without the chiller it does not have. They are additional and are
held to the criteria of this section by `tests/newmark-scenarios.test.ts`; the ten below are unchanged, and a
scenario only ever affects the building its point is in.)
State is carried in the `dt_sim` cookie (`SimulationState`), so the server stays stateless and every
API (`/api/telemetry`, `/api/alerts`) sees the same simulated world. Starting a scenario backdates
the fault onset so it is detectable immediately; stopping it sets `endedAt` (the telemetry returns to
normal from then on — the alert's condition becomes `cleared`); reset removes all runs.

| Scenario id | Sensor | Injected behaviour | Backdate | Alert right after start |
|---|---|---|---|---|
| `hvac-zone-overheat` | `w22-htl-f102-hvac-1` Rainier Ballroom | Supply air lost: zone temp = 76 °F + 3 °F per 10 min, capped at 90 °F | 90 min | `hvac-zone-temp`, **critical** |
| `refrigeration-loss` | `w22-wfm-f1-hvac-9` Walk-In Freezer | Compressor rack trip: temp rises 15 °F per hour from its normal value, capped at 40 °F | 80 min | `refrigeration-loss`, **critical** |
| `chiller-degradation` | `w22-htl-f119-hvac-1` Chilled Water Supply | Fouled condenser: supply temp drifts up 0.35 °F per hour | 480 min | `chiller-degradation`, **warning** with a `prediction` |
| `water-leak` | `w22-res-f309-water-1` Azur L9 Domestic Water | Continuous extra 6 GPM | 90 min | `water-leak`, **warning** |
| `electrical-overload` | `w22-rtl-f201-elec-1` Arte Retail Panel | Load held at 91 % of rating (± 1 %) | 45 min | `electrical-overload`, **warning** |
| `power-loss` | `w22-rtl-f301-elec-2` Azur House Panel | Load 0 kW | 20 min | `power-loss`, **critical** |
| `sensor-offline` | `w22-gar-p2-fire-3` P2 CO / NO₂ Detection Loop | No samples | 30 min | `sensor-offline`, **warning** |
| `fire-alarm` | `w22-res-f207-fire-2` Arte L7 Sprinkler Flow | Value 1 | 10 min | `fire-alarm`, **critical** |
| `elevator-entrapment` | `w22-htl-f101-elev-2` Hotel Elevator H2 Load | Load frozen at 42 % | 40 min | `elevator-fault`, **critical** |
| `gas-leak` | `w22-htl-f101-gas-1` La Loba Wood-Fire & Range Line | Continuous extra 8 therms | 20 min | `gas-leak`, **critical** |

Each scenario must produce **exactly one** open alert (the expected one on the expected sensor) and no others.

### Detection latency (unit-tested with a fixed clock; time from fault onset to first alert)

| Scenario | Must be detected within | Then |
|---|---|---|
| `fire-alarm` | 5 min | critical |
| `power-loss` | 15 min | critical |
| `sensor-offline` | 20 min | warning; critical at ≥ 60 min (FIRE sensor) |
| `gas-leak` | 15 min | critical |
| `refrigeration-loss` | 30 min (warning with prediction, breach projected ≤ 2 h ahead) | critical within 75 min |
| `elevator-entrapment` | 35 min | critical |
| `electrical-overload` | 35 min | warning |
| `hvac-zone-overheat` | 50 min (warning) | critical within 75 min |
| `water-leak` | 65 min | warning |
| `chiller-degradation` | 6 h | warning with prediction whose breach time is within ± 2 h of the true crossing |

Recovery: for every scenario, after `endedAt` the alert's `condition` becomes `cleared` within 10 minutes of
simulated time, `clearedAt` is set, and it stays open until resolved.

## 5. API

- `GET /api/alerts?buildingId=ID` → `AlertsResponse`.
- `POST /api/alerts/actions` with `AlertActionRequest` → `{ alert: Alert }` (the alert with its updated `actions` and `workflow`). `note` is required for `note` and `resolve`. Unknown alert → 404.
- `GET /api/telemetry?...` unchanged in shape; it applies the simulation overlay and uses each sensor's range/rating.

## 6. UI contract (`data-testid`)

End-to-end tests drive the app only through these hooks.

**Navigation (every page)**
- `nav-alerts-link` — link to `/alerts`.
- `nav-alert-count` — number of open alerts for the selected building; not rendered (or `0`) when there are none.

**Simulator (available from `/alerts`)**
- `simulator-toggle` opens `simulator-panel`.
- Per scenario: container `sim-scenario-<scenarioId>` with `data-running="true|false"`, buttons `sim-start-<scenarioId>` and `sim-stop-<scenarioId>` (stop = fault repaired).
- `sim-reset` clears every run.

**Alerts page `/alerts`** (`alerts-page`)
- Tabs `alerts-filter-open`, `alerts-filter-acknowledged`, `alerts-filter-resolved`, `alerts-filter-all`. *Open* lists every alert whose workflow is not `resolved`.
- Each alert is an `alert-row` with `data-alert-id`, `data-fault-type`, `data-severity`, `data-workflow`, `data-condition`, `data-sensor-id`, showing title, location and how long ago it started. `alerts-empty` when the list is empty.
- Selecting a row opens `alert-detail` (`data-alert-id`). `/alerts?alert=<id>` opens it directly.

**Alert detail** (`alert-detail`)
- `alert-severity`, `alert-title`, `alert-summary`, `alert-location` (structure · floor · sensor), `alert-condition` (text contains "Active" or "Returned to normal").
- `alert-current-value`; `alert-threshold` when the alert has a threshold; `alert-prediction` when it has a prediction.
- `alert-chart` — the sensor's recent telemetry with the limit line and the fault start marked.
- `alert-evidence` (≥ 1 item), `alert-impact`, `alert-runbook` with ≥ 3 `runbook-step` items, each tickable.
- `alert-related` — related sensors and upstream equipment.
- `alert-timeline` with one `timeline-entry` per event (detected, operator actions, cleared).
- `alert-actor-input` (operator name, remembered), `alert-ack-button`, `alert-note-input` + `alert-note-submit`,
  `alert-resolve-note` + `alert-resolve-confirm` (disabled until a note is typed), `alert-reopen-button` (resolved alerts only).
- `alert-view-3d` — link to `/?sensor=<sensorId>`.

**Dashboard `/dashboard`**
- `dashboard-health` containing `health-critical-count`, `health-warning-count`, `health-sensors-online` (e.g. `509 / 510`).
- `dashboard-active-alerts` — the open alerts as `alert-row` items (same attributes); clicking one goes to its detail.
- `structure-health-<structureId>` with `data-status="ok|warning|critical"` for buildings that have structures.

**3D view `/`**
- `scene-root` with `data-alert-sensor-count` (number of sensors currently in alarm) and `data-selected-sensor` (id or empty).
- `/?sensor=<id>` selects that sensor: `sensor-panel` is shown (`data-sensor-id`) and, when it has an open alert,
  contains `sensor-panel-alert` linking to the alert.
- Sensors in alarm are visually distinct in the scene (colour + pulse) — verified by screenshot review.

## 7. End-to-end acceptance (per scenario)

For each of the ten scenarios, starting from a reset simulation with zero open alerts:

1. Start the scenario → an `alert-row` with the expected `data-fault-type`, `data-severity` and `data-sensor-id` appears in *Open* without a manual page reload (within 15 s), `nav-alert-count` shows `1`, and it is the only open alert.
2. The dashboard shows the alert in `dashboard-active-alerts`, the right count in `dashboard-health`, and the affected structure is not `ok`.
3. Open the detail → all detail elements above are present; `alert-threshold` or `alert-prediction` is shown as the fault requires; the runbook has ≥ 3 steps.
4. Acknowledge → `data-workflow="acknowledged"`, a timeline entry names the actor, the alert is listed under *Acknowledged*.
5. Add a note → it appears in the timeline.
6. `alert-view-3d` → the 3D view opens with the sensor selected and `sensor-panel-alert` visible; `data-alert-sensor-count` is `1`.
7. Stop the scenario → the alert's `data-condition` becomes `cleared` and the detail says "Returned to normal" (within 15 s).
8. Resolve with a note → the alert leaves *Open*, appears under *Resolved* with the resolution in its timeline, and `nav-alert-count` is gone or `0`.

And once: with no scenario running there are no open alerts on any bundled building (`alerts-empty`, dashboard counts 0).
