/**
 * What an alert says: title, one-sentence summary, evidence, impact, limit,
 * prediction and the first-response runbook for each fault type. Pure.
 *
 * Runbooks are written as first response for a building-operations engineer:
 * make it safe, confirm, isolate, call the right trade, tell the people
 * affected. Fire and gas put life safety before anything else.
 */
import { SensorType } from '@/types';
import type { DetectionContext } from './engine';
import { RULES, projectBreach, trendPerHour } from './rules';
import type { AlertPrediction, AlertThreshold, FaultType, RunbookStep } from './types';

export interface AlertText {
  title: string;
  summary: string;
  evidence: string[];
  impact: string;
  runbook: RunbookStep[];
  threshold?: AlertThreshold;
  prediction?: AlertPrediction;
}

// ─── Formatting ──────────────────────────────────────────────────────────────

function num(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function withUnit(value: number, unit: string): string {
  return unit && unit !== 'status' ? `${num(value)} ${unit}` : num(value);
}

/** "25 min", "1 h 15 min", "2 d 3 h" */
export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

function clock(ts: number): string {
  return `${new Date(ts).toISOString().slice(11, 16)} UTC`;
}

function steps(faultType: FaultType, texts: string[]): RunbookStep[] {
  return texts.map((text, i) => ({ id: `${faultType}-${i + 1}`, text }));
}

// ─── Description ─────────────────────────────────────────────────────────────

export function describeAlert(ctx: DetectionContext): AlertText {
  const { location, values, episode, series, timeOf, baseline, currentValue } = ctx;
  const { sensor, floor, structure } = location;
  const unit = sensor.unit;
  const name = sensor.name;
  const where = structure ? `${structure.name}, ${floor.name}` : floor.name;
  const active = episode.clearIdx === null;
  const lastIdx = series.count - 1;
  const endIdx = episode.clearIdx ?? lastIdx;
  const duration = formatDuration(timeOf(endIdx) - timeOf(episode.startIdx));
  const u = (v: number) => withUnit(v, unit);
  const now = currentValue === null ? 'no reading' : u(currentValue);

  // Extremes over the episode's own samples.
  let peak = -Infinity;
  let trough = Infinity;
  let samples = 0;
  for (let i = episode.startIdx; i <= episode.lastIdx; i++) {
    const v = values[i];
    if (Number.isNaN(v)) continue;
    samples++;
    if (v > peak) peak = v;
    if (v < trough) trough = v;
  }
  const lastValue = Number.isNaN(values[episode.lastIdx]) ? peak : values[episode.lastIdx];
  const critical = episode.severity === 'critical';
  const since = clock(timeOf(episode.startIdx));
  const max = sensor.max;

  switch (ctx.faultType) {
    // ── 1. Zone temperature ────────────────────────────────────────────────
    case 'hvac-zone-temp': {
      const high = sensor.alarm?.high ?? RULES.zoneTemp.defaultHigh;
      const low = sensor.alarm?.low ?? RULES.zoneTemp.defaultLow;
      const hot = values[episode.detectIdx] > high;
      const limit = hot ? high : low;
      const extreme = hot ? peak : trough;
      const side = hot ? 'above' : 'below';
      const rate = trendPerHour(values, episode.lastIdx, 6, series.step);
      const evidence = [
        `${samples} consecutive 5-minute samples ${side} the ${u(limit)} ${hot ? 'high' : 'low'} limit since ${since} (rule: sustained 30 min).`,
        `${hot ? 'Peak' : 'Lowest'} ${u(extreme)} — ${u(Math.abs(extreme - limit))} beyond the limit. Latest reading ${now}.`,
      ];
      if (active && Number.isFinite(rate) && Math.abs(rate) >= 0.5) {
        evidence.push(`Trend over the last 30 min: ${rate > 0 ? '+' : '−'}${num(Math.abs(rate))} ${unit}/h.`);
      }
      if (episode.fired.critical !== undefined) {
        evidence.push(`At least ${RULES.zoneTemp.criticalBeyond} ${unit} beyond the limit for 30 min — escalated to critical at ${clock(timeOf(episode.fired.critical))}.`);
      }
      return {
        title: `${name} ${hot ? 'overheating' : 'too cold'} — zone temperature ${side} limit`,
        summary: active
          ? `Zone temperature is ${now}, ${side} the ${u(limit)} ${hot ? 'high' : 'low'} limit for ${duration}${critical ? ' and more than 5 °F out of range' : ''}.`
          : `Zone temperature was ${side} the ${u(limit)} limit for ${duration} (${hot ? 'peak' : 'lowest'} ${u(extreme)}) and has returned to normal at ${now}.`,
        evidence,
        impact: critical
          ? `${name} (${where}) is not usable in this state: occupants are well outside the comfort range, and ${hot ? 'heat-sensitive equipment, food and AV gear are at risk' : 'pipes near the envelope are at risk of freezing'}. Events or bookings in the space may need to move.`
          : `Occupants of ${name} (${where}) are outside the comfort range; expect complaints and, if it continues, a space that cannot be used.`,
        threshold: { value: limit, direction: hot ? 'above' : 'below', label: `${hot ? 'High' : 'Low'} limit ${u(limit)}` },
        runbook: steps('hvac-zone-temp', hot
          ? [
            `On the BMS, open the air handler / fan-coil serving ${name}: confirm the supply fan is running and check supply-air temperature, cooling-valve and damper position.`,
            'Check upstream: chilled-water supply temperature and pump status, and whether neighbouring zones are also rising (see related points) — one zone means a local unit, several mean the plant.',
            'If the unit has tripped (fan overload, freeze-stat, smoke-detector interlock, VFD fault) reset it once. If it trips again leave it off and call the mechanical contractor\'s emergency line.',
            `Relieve the space while the repair is under way: open transfer doors, bring in spot coolers, cut internal heat (lighting scenes, AV, catering equipment), and tell the front desk / tenant contact for ${floor.name} what is happening and when to expect an update.`,
            'When the temperature is back inside the limits, note the cause and any set-point overrides you left in place, then resolve the alert.',
          ]
          : [
            `On the BMS, open the unit serving ${name}: confirm the fan is running and check heating-valve position, supply-air temperature and that the outside-air damper is not stuck open.`,
            'Check upstream: heating hot-water supply temperature, boiler and pump status, and whether neighbouring zones are also falling (see related points).',
            'Walk the space: look for open doors, windows or dock doors and a failed-open economiser. Protect any exposed water piping — below 40 °F start freeze protection.',
            `Bring in temporary heat if needed and tell the front desk / tenant contact for ${floor.name}; call the mechanical contractor if the unit will not hold temperature.`,
            'When the temperature is back inside the limits, note the cause and resolve the alert.',
          ]),
      };
    }

    // ── 2. Refrigeration loss ──────────────────────────────────────────────
    case 'refrigeration-loss': {
      const high = sensor.alarm?.high ?? max;
      const breached = episode.fired.critical !== undefined;
      const rate = trendPerHour(values, episode.lastIdx, RULES.refrigeration.trendSamples, series.step);
      const base = baseline(episode.detectIdx);
      const evidence: string[] = [];
      if (episode.fired.predicted !== undefined && Number.isFinite(base)) {
        evidence.push(`Warming detected at ${clock(timeOf(episode.fired.predicted))}: ${u(values[episode.fired.predicted])} against a normal ${u(base)} at this time of day (rule: ≥ 2 ${unit} above baseline and trending to the limit within 2 h).`);
      }
      if (breached) {
        evidence.push(`Above the ${u(high)} high limit for 15 min — critical since ${clock(timeOf(episode.fired.critical))}. Peak ${u(peak)}.`);
      }
      if (active && Number.isFinite(rate) && rate > 0) evidence.push(`Rising ${num(rate)} ${unit} per hour over the last 30 min. Latest reading ${now}.`);
      else evidence.push(`Peak ${u(peak)}; latest reading ${now}.`);

      let prediction: AlertPrediction | undefined;
      if (active && !breached && lastValue <= high) {
        const projection = projectBreach(values, episode.lastIdx, RULES.refrigeration.trendSamples, series.step, 3, high);
        const slope = projection?.slopePerHour ?? rate;
        if (slope > 0) {
          const aheadMs = projection?.aheadMs ?? Math.max(0, ((high - lastValue) / slope) * 3_600_000);
          prediction = {
            breachAt: new Date(timeOf(episode.lastIdx) + aheadMs).toISOString(),
            threshold: high,
            label: `Projected to exceed ${u(high)} in ${formatDuration(aheadMs)}`,
          };
        }
      }
      return {
        title: `${name} warming — refrigeration loss`,
        summary: !active
          ? `${name} warmed to ${u(peak)} over ${duration} and is back to normal at ${now}; check product temperatures before releasing stock.`
          : breached
            ? `${name} is at ${now}, above its ${u(high)} limit — product is at risk now.`
            : `${name} is warming${Number.isFinite(rate) && rate > 0 ? ` at ${num(rate)} ${unit}/h` : ''} and ${prediction ? `is ${prediction.label.replace('Projected', 'projected')}` : `heading for its ${u(high)} limit`}.`,
        evidence,
        impact: breached
          ? `Product in ${name} (${where}) is above its safe storage temperature. Every further hour increases the amount that has to be discarded; food-safety records are required for anything kept.`
          : `Product in ${name} (${where}) will exceed its safe storage temperature unless cooling is restored. Acting before the limit is reached avoids product loss.`,
        threshold: { value: high, direction: 'above', label: `High limit ${u(high)}` },
        ...(prediction ? { prediction } : {}),
        runbook: steps('refrigeration-loss', [
          `Keep the door of ${name} shut and post "do not open". Call the store / kitchen manager on duty for ${floor.name} so nobody loads or picks from it.`,
          'At the compressor rack or condensing unit: look for a tripped breaker, a high-pressure / oil-failure / phase-loss safety, or a controller alarm. Reset once only — a second trip means a real fault.',
          'At the evaporator: fans running, coil not iced over, defrost not stuck on (check the defrost clock and termination), door heater and gasket intact.',
          'Call the refrigeration contractor\'s 24-hour line. Give them the box temperature, the rate of rise and the time left to the limit shown on this alert.',
          `If the limit will be reached before the repair: move product to backup cold storage or a refrigerated trailer, coldest-critical first, and log product core temperatures. Product held above its limit (41 °F chilled, or thawed frozen goods) goes on hold for the food-safety lead to assess.`,
        ]),
      };
    }

    // ── 3. Chiller degradation ─────────────────────────────────────────────
    case 'chiller-degradation': {
      const high = sensor.alarm?.high ?? max;
      const breached = episode.fired.critical !== undefined;
      const window = RULES.chiller.trendSamples;
      const trend = trendPerHour(values, episode.lastIdx, window, series.step);
      const base = baseline(episode.lastIdx);
      const evidence: string[] = [];
      if (Number.isFinite(base)) {
        evidence.push(`Supply temperature ${u(lastValue)} against ${u(base)} at this time yesterday — ${u(lastValue - base)} higher (rule: ≥ 1 ${unit} above baseline).`);
      }
      if (Number.isFinite(trend)) {
        evidence.push(`Least-squares trend over the last 6 h: ${trend >= 0 ? '+' : '−'}${Math.abs(trend).toFixed(2)} ${unit}/h (rule: ≥ ${RULES.chiller.minSlopePerHour} ${unit}/h and reaching the limit within 24 h).`);
      }
      evidence.push(`Drift first flagged at ${clock(timeOf(episode.detectIdx))}; the temperature has risen ${u(Math.max(0, peak - trough))} during this episode.`);
      if (breached) evidence.push(`Above the ${u(high)} high limit for 30 min — critical since ${clock(timeOf(episode.fired.critical))}.`);

      let prediction: AlertPrediction | undefined;
      if (active && !breached && lastValue <= high) {
        const projection = projectBreach(values, episode.lastIdx, window, series.step, 12, high);
        const slope = projection?.slopePerHour ?? trend;
        if (slope > 0) {
          const aheadMs = projection?.aheadMs ?? Math.max(0, ((high - lastValue) / slope) * 3_600_000);
          prediction = {
            breachAt: new Date(timeOf(episode.lastIdx) + aheadMs).toISOString(),
            threshold: high,
            label: `Projected to exceed ${u(high)} in ${formatDuration(aheadMs)}`,
          };
          evidence.push(`Rate since the drift began, daily pattern removed: +${slope.toFixed(2)} ${unit}/h, which reaches ${u(high)} at about ${clock(timeOf(episode.lastIdx) + aheadMs)}.`);
        }
      }
      return {
        title: `${name} drifting up — chiller degradation`,
        summary: !active
          ? `${name} drifted up to ${u(peak)} over ${duration} and is back to normal at ${now}.`
          : breached
            ? `${name} is at ${now}, above its ${u(high)} limit — the plant can no longer hold cooling load.`
            : `${name} is drifting up${Number.isFinite(trend) ? ` (${trend.toFixed(2)} ${unit}/h)` : ''} and ${prediction ? `is ${prediction.label.replace('Projected', 'projected')}` : `heading for its ${u(high)} limit`} — plan the repair before it does.`,
        evidence,
        impact: breached
          ? `Chilled water from ${where} is too warm to hold space temperatures: expect zones across the building served by this plant to rise, starting with the highest-load spaces.`
          : `Cooling capacity from the plant at ${where} is falling. Nothing is out of range yet, but air handlers will lose capacity and zone temperatures will follow once the supply passes ${u(high)}.`,
        threshold: { value: high, direction: 'above', label: `High limit ${u(high)}` },
        ...(prediction ? { prediction } : {}),
        runbook: steps('chiller-degradation', [
          'At the chiller panel compare leaving-chilled-water set-point with actual, and record condenser approach temperature, head pressure and % load. A rising approach at the same load points to fouled condenser tubes.',
          'Check the condenser-water side: cooling-tower fans and VFDs, basin level and make-up, condenser-water supply temperature, strainer differential pressure.',
          'Check the chilled-water side: pumps running and flow normal, no isolation valve part-closed, and nobody has changed the set-point or reset schedule.',
          'If a second chiller is available, stage it on or rotate the lead machine to hold supply temperature while the degraded one is investigated.',
          'Open a work order with the chiller service contractor (tube brushing / water-treatment check) to be done before the projected breach time, and tell building engineering that cooling capacity is reduced.',
        ]),
      };
    }

    // ── 4. Water leak ──────────────────────────────────────────────────────
    case 'water-leak': {
      const burst = episode.fired.critical !== undefined;
      const burstLimit = RULES.waterLeak.burstFraction * max;
      const refIdx = episode.fired.warning ?? episode.detectIdx;
      const base = baseline(active ? episode.lastIdx : refIdx);
      const baseAtDetect = baseline(refIdx);
      const evidence: string[] = [];
      if (episode.fired.warning !== undefined && Number.isFinite(baseAtDetect)) {
        evidence.push(`Flow has been at least ${RULES.waterLeak.aboveBaseline} ${unit} above the same time yesterday for ${samples} consecutive samples since ${since} (rule: sustained 60 min).`);
      }
      if (Number.isFinite(base)) {
        evidence.push(`Latest ${u(lastValue)} against a baseline of ${u(base)} — ${u(Math.max(0, lastValue - base))} of unexplained flow, about ${num(Math.max(0, lastValue - base) * 60)} gallons per hour.`);
      }
      if (burst) evidence.push(`Flow at or above ${u(burstLimit)} (90 % of the ${u(max)} rating) for 10 min — burst, critical since ${clock(timeOf(episode.fired.critical))}.`);
      evidence.push(`Peak ${u(peak)} during the episode.`);
      const threshold: AlertThreshold = burst || !Number.isFinite(base)
        ? { value: burstLimit, direction: 'above', label: `Burst limit ${u(burstLimit)} (90 % of rating)` }
        : { value: Math.round((base + RULES.waterLeak.aboveBaseline) * 10) / 10, direction: 'above', label: `Baseline + ${RULES.waterLeak.aboveBaseline} ${unit} (${u(base + RULES.waterLeak.aboveBaseline)})` };
      return {
        title: burst ? `${name} — pipe burst suspected` : `${name} — continuous extra flow, leak suspected`,
        summary: !active
          ? `Flow on ${name} ran above normal for ${duration} (peak ${u(peak)}) and is back to normal at ${now}; confirm the leak was found and repaired.`
          : burst
            ? `Flow on ${name} is ${now}, at the top of the meter's range — treat as a burst pipe and isolate now.`
            : `Flow on ${name} has run ${Number.isFinite(base) ? `${u(Math.max(0, lastValue - base))} above` : 'well above'} normal for ${duration} — a leak or a fixture left running.`,
        evidence,
        impact: burst
          ? `Uncontrolled water on ${where}. Expect flooding of the level and the levels below within minutes, with risk to electrical rooms and elevator shafts.`
          : `Water is being lost on ${where}. If it is a leak inside a wall or ceiling, the levels below take the damage: finishes, electrical rooms and elevator pits are at risk, and the water bill grows by the hour.`,
        threshold,
        runbook: steps('water-leak', [
          burst
            ? `Isolate first: close the floor isolation valve for ${floor.name} at the riser; if flow does not stop, close the riser / zone valve upstream (see related equipment).`
            : `Send someone to ${floor.name} now: walk the corridor, units, riser closets and mechanical spaces — and the ceilings of the level below — looking and listening for running water.`,
          'Rule out legitimate demand with the concierge / resident manager: move-in cleaning, a tub or hose left running, irrigation, a tank being filled.',
          burst
            ? 'Keep people out of flooded areas until power to them is confirmed off; send the elevators serving the level to an upper floor and take them out of service if water is near the shafts.'
            : `If the source is found, or the flow cannot be explained: close the floor isolation valve at the riser; if that does not stop the meter, close the riser / zone valve upstream (see related equipment).`,
          'Protect the building: switch off power to any wet electrical room from upstream, start water extraction, and warn the residents / tenants on the affected level and the level below.',
          'Call the on-call plumber. Record meter readings and take photos before clean-up for the insurance file; resolve the alert once flow is back to baseline.',
        ]),
      };
    }

    // ── 5. Electrical overload ─────────────────────────────────────────────
    case 'electrical-overload': {
      const warnLimit = RULES.overload.warnFraction * max;
      const critLimit = RULES.overload.criticalFraction * max;
      const pct = (v: number) => `${num((v / max) * 100)} %`;
      const evidence = [
        `Load at or above ${u(warnLimit)} (80 % of the ${u(max)} rating) for ${samples} consecutive samples since ${since} (rule: sustained 30 min).`,
        `Latest ${u(lastValue)} = ${pct(lastValue)} of rating; peak ${u(peak)} (${pct(peak)}).`,
      ];
      const base = baseline(episode.lastIdx);
      if (Number.isFinite(base)) evidence.push(`Same time yesterday the panel carried ${u(base)} (${pct(base)}).`);
      if (critical) evidence.push(`At or above ${u(critLimit)} (95 % of rating) for 10 min — critical since ${clock(timeOf(episode.fired.critical))}; a trip is imminent.`);
      return {
        title: `${name} overloaded — ${pct(active ? lastValue : peak)} of rating`,
        summary: !active
          ? `${name} ran above 80 % of its rating for ${duration} (peak ${u(peak)}) and is back to ${now}.`
          : critical
            ? `${name} is at ${now} (${pct(lastValue)} of its ${u(max)} rating) — the main breaker is about to trip; shed load now.`
            : `${name} has carried ${pct(lastValue)} of its ${u(max)} rating for ${duration}; continuous load above 80 % overheats the breaker and conductors.`,
        evidence,
        impact: critical
          ? `Everything fed from ${name} (${where}) is about to lose power when the breaker trips, and the panel is running hot enough to damage terminations.`
          : `${name} (${where}) is above its continuous rating. Left alone it will nuisance-trip — taking down every circuit it feeds — and it ages the breaker and insulation.`,
        threshold: critical
          ? { value: critLimit, direction: 'above', label: `Trip risk ${u(critLimit)} (95 % of rating)` }
          : { value: warnLimit, direction: 'above', label: `Overload limit ${u(warnLimit)} (80 % of rating)` },
        runbook: steps('electrical-overload', [
          `Do not reset anything and do not add load. Read amps per phase at the meter on ${name} and compare with this alert — a single high phase means imbalance, all three mean too much connected load.`,
          'Shed discretionary load on the panel: stagger HVAC units and EV chargers, switch off signage, display lighting and non-essential kitchen or process equipment; ask the tenants it feeds to do the same.',
          'Have a qualified electrician scan the main breaker, lugs and bus with an infrared camera (PPE per the arc-flash label). Discolouration, a hot connection or a burning smell: de-energise the downstream load and call the electrical contractor\'s emergency line.',
          'Find what changed: new tenant equipment, a temporary event feed, a motor drawing high current before it fails, or a load moved from another panel.',
          'If the higher load is permanent, raise it for a load study — rebalance circuits or upsize the feeder — and resolve the alert once the panel is back under 80 %.',
        ]),
      };
    }

    // ── 6. Power loss ──────────────────────────────────────────────────────
    case 'power-loss': {
      const base = baseline(episode.startIdx);
      const dead = RULES.powerLoss.deadFraction * max;
      return {
        title: `${name} — power lost`,
        summary: active
          ? `${name} is reading ${now}${Number.isFinite(base) ? ` where it normally carries about ${u(base)}` : ''}; it has been dead for ${duration}.`
          : `${name} was without power for ${duration} and is back at ${now}; check that everything it feeds restarted.`,
        evidence: [
          `Load at or below ${u(dead)} (2 % of the ${u(max)} rating) since ${since} (rule: sustained 10 min).`,
          Number.isFinite(base)
            ? `Normal load at this time of day is ${u(base)} (${num((base / max) * 100)} % of rating), so this is not an idle panel.`
            : 'The panel normally carries load at this time of day.',
          `Latest reading ${now}.`,
        ],
        impact: `Every circuit fed from ${name} (${where}) is off: lighting, door access, pumps and any tenant equipment on it. Life-safety loads on the panel are running on battery or generator, if at all.`,
        threshold: { value: Math.round(dead * 10) / 10, direction: 'below', label: `Dead-panel limit ${u(dead)} (2 % of rating)` },
        runbook: steps('power-loss', [
          `Confirm on site that ${name} is really dead (panel meter dark, lights on its circuits out) and not just a failed meter or CT. Check the upstream and neighbouring panels (see related points) to see how far the outage reaches.`,
          'Check life safety first: emergency and stair lighting on battery, fire-alarm panel on standby power, door access failed safe, and — if elevators are fed from here — that no car is stopped with passengers.',
          'Inspect the feeder breaker upstream in the switchgear. If it has tripped, do NOT reclose it until an electrician has checked the feeder and panel for a fault. If it is closed and the bus is dead, the problem is further upstream.',
          'If the whole service is down, call the utility outage line and confirm the generator has picked up the emergency loads.',
          'Tell the tenants / residents affected, and when power is back verify pumps, refrigeration, access control and BMS controllers have restarted before resolving the alert.',
        ]),
      };
    }

    // ── 7. Sensor offline ──────────────────────────────────────────────────
    case 'sensor-offline': {
      const lifeSafety = sensor.type === SensorType.FIRE;
      const lastGood = timeOf(episode.startIdx - 1);
      const gap = formatDuration(timeOf(endIdx) - lastGood);
      return {
        title: `${name} offline — no data`,
        summary: active
          ? `${name} has not reported for ${gap}${lifeSafety ? ' — this is a life-safety point, so the area it covers is unmonitored' : ''}.`
          : `${name} stopped reporting for ${gap} and is back online (${now}).`,
        evidence: [
          `Last sample received at ${clock(lastGood)}; ${episode.lastIdx - episode.startIdx + 1} consecutive 5-minute samples missing (rule: no data for 15 min).`,
          ...(episode.fired.critical !== undefined
            ? [`Fire / life-safety point silent for 60 min — escalated to critical at ${clock(timeOf(episode.fired.critical))}.`]
            : []),
          active ? 'No other rule can be evaluated for this point until data returns.' : `Reporting resumed at ${clock(timeOf(endIdx))}.`,
        ],
        impact: lifeSafety
          ? `${name} (${where}) is a fire / life-safety point. While it is silent an alarm condition there would not be seen here — treat it as a system impairment.`
          : `${name} (${where}) is not being monitored: faults on this point will go unnoticed until it reports again.`,
        runbook: steps('sensor-offline', lifeSafety
          ? [
            `Go to the fire alarm control panel and check for a trouble or supervisory signal on the loop / zone for ${name}. If the panel shows the device in alarm rather than in trouble, follow the fire procedure instead.`,
            'Check whether other points on the same floor or controller are silent too (see related points): several at once means a network, gateway or power problem rather than one device.',
            `If the device or loop really is out of service, treat it as an impairment: start a fire watch for ${floor.name}, notify the alarm-monitoring company, and follow the building's impairment procedure for notifying the fire department and insurer.`,
            'If this point controls ventilation (CO / NO₂ or gas detection), run the fans it controls in manual until detection is restored.',
            'Call the fire-alarm service contractor for same-day repair. Keep the fire watch until the point is reporting and has been tested, then resolve the alert.',
          ]
          : [
            'Check whether other points on the same floor or controller are silent too (see related points): several at once means a network, gateway or controller-power problem; one alone means the device.',
            `At the device or its controller for ${name}: check power and communication LEDs, loop wiring and terminations, and the gateway / BACnet router status. Power-cycle a frozen gateway.`,
            'Until it is back, cover the point manually — add it to operator rounds at an interval that fits what it protects.',
            'If the device has failed, raise a work order with the controls contractor; resolve the alert once data has been steady for 15 minutes.',
          ]),
      };
    }

    // ── 8. Fire alarm ──────────────────────────────────────────────────────
    case 'fire-alarm': {
      const sprinkler = /sprinkler|flow/i.test(name);
      return {
        title: `${name} in alarm — ${sprinkler ? 'sprinkler water flow' : 'fire alarm'}`,
        summary: active
          ? `${name} went into alarm at ${since} and is still in alarm — treat as a real fire on ${floor.name} until the fire department says otherwise.`
          : `${name} was in alarm for ${duration} and has returned to normal; the system must be inspected and reset by the fire-alarm contractor.`,
        evidence: [
          `Alarm state (value ≥ 1) first seen at ${since}; no delay is applied to fire points.`,
          `${samples} sample${samples === 1 ? '' : 's'} in alarm${active ? ' so far' : ''}. Latest reading ${now}.`,
          sprinkler
            ? 'A water-flow switch only operates when water is moving in the sprinkler pipe: an open head, a broken pipe or a drain valve left open.'
            : 'A latched alarm input from the fire alarm system for this zone.',
        ],
        impact: `Life safety: people on ${where} and the floors above may be in danger. ${sprinkler ? 'Water is discharging — expect water damage on this level and below even if the fire is out.' : 'Evacuation and fire-department response take priority over everything else.'}`,
        threshold: { value: RULES.fire.alarmValue, direction: 'above', label: 'Alarm state (≥ 1)' },
        runbook: steps('fire-alarm', [
          `Life safety first. Treat it as a real fire: confirm the building alarm is sounding and ${floor.name} is evacuating, and call 911 — give the building address and "${name}, ${where}". Do not silence or reset the panel.`,
          'Send a trained responder with a radio to the fire alarm panel / annunciator to confirm the device and zone. Investigate only if it is safe: use the stairs, never an elevator; feel doors before opening; back out at any sign of smoke or heat.',
          'Confirm the elevators have recalled, and meet the fire department at the fire command room with keys, floor plans and the name of the device in alarm. Account for anyone needing assistance on the affected floors.',
          sprinkler
            ? `Do not shut the sprinkler valve until the fire department confirms the fire is out. Then close the floor control valve for ${floor.name} to limit water damage and start water extraction.`
            : 'Do not let anyone re-enter until the fire department gives the all-clear.',
          'After the all-clear: have the fire-alarm / sprinkler contractor replace any operated heads and restore the system, keep a fire watch while any part is impaired, and record the event before resolving the alert.',
        ]),
      };
    }

    // ── 9. Elevator ────────────────────────────────────────────────────────
    case 'elevator-fault': {
      const frozen = episode.fired.frozen !== undefined;
      if (frozen) {
        const load = values[episode.fired.frozen];
        return {
          title: `${name.replace(/\s+Load$/i, '')} stopped with load — possible entrapment`,
          summary: active
            ? `The car has reported exactly ${u(load)} load for ${duration} — it is stopped with weight on board. Assume passengers are trapped until someone has spoken to the car.`
            : `The car was stopped with ${u(load)} load for ${duration} and is moving again (${now}).`,
          evidence: [
            `Load frozen at ${u(load)} for ${samples} consecutive samples since ${since} (rule: same non-zero value for 30 min). A car in service never repeats its load from one sample to the next.`,
            `${u(load)} of rated load is roughly ${Math.max(1, Math.round((load / 100) * 16))} people.`,
            `Latest reading ${now}.`,
          ],
          impact: `People may be trapped in the car (${where}). Entrapment is a life-safety event: risk of panic and medical emergencies rises with time, and the car is out of service for everyone else.`,
          threshold: { value: load, direction: 'above', label: `Stuck at ${u(load)} — no change for ≥ 30 min` },
          runbook: steps('elevator-fault', [
            'Life safety first. Call the car on its emergency phone / intercom now. Ask how many people are inside and whether anyone needs medical help; tell them help is coming and stay in contact every few minutes.',
            'Call the elevator contractor\'s emergency line and report an entrapment — give the car ID and where it is stopped. Call 911 at once if anyone is in medical distress, there is smoke, or the mechanic cannot be on site within 30 minutes.',
            'Do not try to open the doors or move the car yourself. Only an elevator mechanic or the fire department releases passengers.',
            'Take the car out of group service at the controller, post "out of service" at the lobby and direct people to the other cars.',
            'When passengers are out, check on them and record names and times. The car stays out of service until the mechanic has found the cause; then resolve the alert.',
          ]),
        };
      }
      const base = baseline(episode.startIdx);
      return {
        title: `${name.replace(/\s+Load$/i, '')} out of service — no load during a busy period`,
        summary: active
          ? `The car has carried no load for ${duration} at a time it normally runs at about ${Number.isFinite(base) ? u(base) : 'a steady load'} — it is not answering calls.`
          : `The car carried no load for ${duration} during a busy period and is back in service (${now}).`,
        evidence: [
          `Load 0 ${unit} for ${samples} consecutive samples since ${since} (rule: sustained 20 min).`,
          Number.isFinite(base) ? `Same time yesterday the car averaged ${u(base)} (rule: baseline ≥ ${RULES.elevator.zeroBaseline} ${unit}).` : 'The car is normally busy at this time of day.',
        ],
        impact: `One car fewer for ${where}: longer waits at peak time and no redundancy if a second car fails. Accessible routes may depend on this car.`,
        threshold: { value: 0, direction: 'below', label: `0 ${unit} for ≥ 20 min` },
        runbook: steps('elevator-fault', [
          'Check the elevator controller / lobby panel: is the car on independent service, fire recall or inspection, or showing a fault code? Confirm nobody is inside.',
          'If it was not taken out deliberately, call the elevator contractor and report the car and the fault code.',
          'Post "out of service" signage at the lobby and on the car\'s home floor, and tell the front desk; confirm an accessible route is still available.',
          'When the mechanic returns the car to service, ride it once, then resolve the alert.',
        ]),
      };
    }

    // ── 10. Gas leak ───────────────────────────────────────────────────────
    case 'gas-leak': {
      const limit = RULES.gas.criticalFraction * max;
      const base = baseline(active ? episode.lastIdx : episode.detectIdx);
      const evidence: string[] = [];
      if (critical) evidence.push(`Flow at or above ${u(limit)} (95 % of the ${u(max)} rating) since ${clock(timeOf(episode.startIdx))} (rule: sustained 10 min) — more than the connected appliances can burn.`);
      if (Number.isFinite(base)) evidence.push(`Latest ${u(lastValue)} against ${u(base)} at this time yesterday — ${u(Math.max(0, lastValue - base))} of unexplained flow.`);
      if (episode.fired.warning !== undefined) evidence.push(`At least ${RULES.gas.aboveBaseline} ${unit} above baseline for 30 min (since ${clock(timeOf(episode.fired.warning))}).`);
      evidence.push(`Peak ${u(peak)} during the episode.`);
      return {
        title: critical ? `${name} — gas leak suspected` : `${name} — gas use above normal`,
        summary: !active
          ? `Gas flow on ${name} ran above normal for ${duration} (peak ${u(peak)}) and is back to ${now}; the line must be leak-tested before it is used again.`
          : critical
            ? `Gas flow on ${name} is ${now}, at the top of the line's rating — assume gas is escaping on ${floor.name}; clear the area and shut the gas off.`
            : `Gas flow on ${name} has been ${Number.isFinite(base) ? `${u(Math.max(0, lastValue - base))} above` : 'above'} normal for ${duration} — an appliance left on, a failed pilot or a small leak.`,
        evidence,
        impact: critical
          ? `Life safety: escaping gas on ${where} can ignite or explode, and displaces air in enclosed kitchens and shafts. Everyone in and around the space is at risk.`
          : `Unburned or wasted gas on ${where}. A small leak can become a large one; until it is explained treat the area with care.`,
        threshold: critical || !Number.isFinite(base)
          ? { value: Math.round(limit * 100) / 100, direction: 'above', label: `Leak limit ${u(limit)} (95 % of rating)` }
          : { value: Math.round((base + RULES.gas.aboveBaseline) * 100) / 100, direction: 'above', label: `Baseline + ${RULES.gas.aboveBaseline} ${unit} (${u(base + RULES.gas.aboveBaseline)})` },
        runbook: steps('gas-leak', critical
          ? [
            `Life safety first. Get everyone out of the area served by ${name} and keep them out. No flames, no smoking, and do not operate switches, phones or elevators in the area.`,
            'From a safe place call 911 and the gas utility\'s emergency line. Tell them the building address, the space and that the meter shows continuous flow at the top of its range.',
            'If it can be reached without entering the gas: close the emergency gas shut-off for the kitchen / tenant space, or the meter valve for the line (see related equipment). Do not go looking for the leak.',
            'Leave running exhaust hoods running and open outside doors on the way out; do not switch any equipment on or off. Keep the area cordoned off until the fire department or utility declares it safe.',
            'Before the gas goes back on: a licensed gas fitter must find and repair the leak, pressure-test the line and relight the appliances. Record it, then resolve the alert.',
          ]
          : [
            `Safety first: if anyone smells gas near ${name}, clear the area, do not operate switches, and call 911 and the gas utility's emergency line from outside.`,
            'If there is no smell: check with the kitchen / tenant for appliances left on, a burner or pilot that has gone out, or new equipment that explains the extra use.',
            'If it is not explained, close the appliance isolation valves one at a time and watch the meter to find the branch that is flowing.',
            'Call a licensed gas fitter to leak-test the line; keep the suspect branch shut off until it has been tested, then resolve the alert.',
          ]),
      };
    }
  }
}
