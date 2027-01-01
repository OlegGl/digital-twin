/**
 * The simulation: an energy balance for each structure, heat pumps that move
 * that heat to or from the shared condenser loop, and a loop whose temperature
 * is held between two setpoints by gas boilers and heat rejection.
 *
 * Each step, for every used space of area A (sq ft):
 *
 *   in-space electricity  P    = A · plug · (always + (1 − always) · use)                [kW]
 *   gains                 G    = 3.412 · P + A · people · use + A · sun · solar          [kBtu/h]
 *   heating load          Qh   = max(0, A · UA · (T_heat − T_out) − G)
 *   cooling load          Qc   = max(0, G − A · UA · (T_cool − T_out))
 *
 * Heat pumps (delivering only what the loop can carry once it reaches a trip temperature):
 *
 *   electricity           (Qh / COP_h + Qc / COP_c) / 3.412                             [kW]
 *   heat taken from loop  Qh · (1 − 1 / COP_h)
 *   heat put into loop    Qc · (1 + 1 / COP_c)
 *
 * Loop, with thermal mass C (kBtu/°F) and temperature T:
 *
 *   boilers   add just enough heat to end the step at the low setpoint, in whole boilers,
 *             up to the boilers in service;
 *   rejection removes just enough to end the step at the high setpoint, up to its capacity;
 *   C · (T_next − T) = (into loop + boilers − from loop − rejected) · Δt
 *
 * Equipment in service is the same for the whole run unless `options.equipmentAt`
 * gives other values for single steps (an outage window). The same hook can take
 * a supply away for single steps (gas, electricity) or move a setpoint.
 *
 * Pure and deterministic: the same plant, inputs and options give the same run.
 */
import { overrideInputs } from './inputs';
import type { ModelInputs, ModelRun, ModelStep, PlantParams, SimulateOptions, StructureStep, UseKind } from './types';

const KBTU_H_PER_KW = 3.412;
const KBTU_PER_THERM = 100;
const KBTU_H_PER_TON = 12;
/** 500 Btu/h per gal/min per °F for water. */
const KBTU_H_PER_GPM_F = 0.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface UseCoefficients {
  ua: number;
  plug: number;
  solar: number;
  hotWater: number;
}

function coefficients(plant: PlantParams): Record<UseKind, UseCoefficients> {
  const v = plant.values;
  return {
    hotel: { ua: v.uaHotel, plug: v.plugHotel, solar: v.solarHotel, hotWater: v.hotWaterHotel },
    residential: { ua: v.uaResidential, plug: v.plugResidential, solar: v.solarResidential, hotWater: v.hotWaterResidential },
    grocery: { ua: v.uaGrocery, plug: v.plugGrocery, solar: v.solarGrocery, hotWater: 0 },
    retail: { ua: v.uaRetail, plug: v.plugRetail, solar: v.solarRetail, hotWater: 0 },
    garage: { ua: 0, plug: v.plugGarage, solar: 0, hotWater: 0 },
  };
}

export function simulate(plant: PlantParams, rawInputs: ModelInputs, options: SimulateOptions = {}): ModelRun {
  const inputs = overrideInputs(rawInputs, options);
  const v = plant.values;
  const coef = coefficients(plant);
  const dtH = inputs.stepMinutes / 60;
  const mass = plant.loopThermalMassKbtuPerF;
  const boilersOf = (count: number | undefined) => Math.round(clamp(count ?? v.boilerCount, 0, v.boilerCount));
  const rejectionOf = (share: number | undefined) => plant.heatRejectionKbtuH * clamp(share ?? 1, 0, 1);
  const chargersOf = (count: number | undefined) => Math.max(0, count ?? v.evChargerCount);
  // Run-wide equipment; `equipmentAt` may replace any of it for single steps.
  const runBoilers = boilersOf(options.boilersAvailable);
  const runRejection = rejectionOf(options.heatRejectionAvailable);
  const runChargers = chargersOf(options.evChargers);

  let loopF = options.initialLoopF ?? NaN;
  const steps: ModelStep[] = [];

  for (let index = 0; index < inputs.points.length; index++) {
    const point = inputs.points[index];
    const at = options.equipmentAt?.(point, index);
    // A lost supply (see `StepEquipment`): without gas nothing burns it; without electricity nothing electric runs.
    const gas = at?.gasAvailable !== false;
    const powered = at?.electricityAvailable !== false;
    const boilersAvailable = !gas || !powered ? 0 : at?.boilersAvailable === undefined ? runBoilers : boilersOf(at.boilersAvailable);
    const boilerCapacity = boilersAvailable * plant.boilerOutputKbtuH;
    const rejectionCapacity = !powered ? 0 : at?.heatRejectionAvailable === undefined ? runRejection : rejectionOf(at.heatRejectionAvailable);
    const evChargers = !powered ? 0 : at?.evChargers === undefined ? runChargers : chargersOf(at.evChargers);
    const loopLowF = at?.loopLowF ?? v.loopLowF;
    const loopHighF = at?.loopHighF ?? v.loopHighF;
    const heatingSetpointF = at?.heatingSetpointF ?? v.heatingSetpointF;
    const coolingSetpointF = at?.coolingSetpointF ?? v.coolingSetpointF;
    const tout = point.outdoorF;
    const structures: Record<string, StructureStep> = {};
    let heating = 0;
    let cooling = 0;
    let hotWaterKbtuH = 0;
    // Loads first: they do not depend on the loop.
    const loads: Array<{ id: string; heating: number; cooling: number; otherKw: number }> = [];
    for (const s of plant.structures) {
      let qh = 0;
      let qc = 0;
      let kw = 0;
      for (const use of s.uses) {
        const c = coef[use.kind];
        const occ = point.occupancy[use.kind];
        const level = v.alwaysOnShare + (1 - v.alwaysOnShare) * occ;
        const plugKw = powered ? (use.areaSqFt * c.plug * level) / 1000 : 0;
        kw += plugKw;
        if (use.kind === 'garage') {
          kw += evChargers * v.evChargerKw * v.evBusyShare * occ;
          continue;
        }
        if (use.kind === 'grocery' && powered) {
          kw += v.groceryRefrigerationKw * Math.max(0.6, 1 + v.groceryRefrigerationPerF * (tout - 55));
        }
        const gains =
          plugKw * KBTU_H_PER_KW + (use.areaSqFt * v.peopleGain * occ) / 1000 + (use.areaSqFt * c.solar * point.solar) / 1000;
        const uaTotal = (use.areaSqFt * c.ua) / 1000;
        qh += Math.max(0, uaTotal * (heatingSetpointF - tout) - gains);
        qc += Math.max(0, gains - uaTotal * (coolingSetpointF - tout));
        if (gas) hotWaterKbtuH += (use.areaSqFt * c.hotWater * (v.hotWaterAlwaysShare + (1 - v.hotWaterAlwaysShare) * occ)) / 1000;
      }
      loads.push({ id: s.id, heating: qh, cooling: qc, otherKw: kw });
      heating += qh;
      cooling += qc;
    }

    if (Number.isNaN(loopF)) {
      // No history: start at the setpoint this hour pulls the loop towards.
      const pull = cooling * (1 + 1 / v.copCooling) - heating * (1 - 1 / v.copHeating);
      loopF = pull < 0 ? loopLowF : pull > 0 ? loopHighF : (loopLowF + loopHighF) / 2;
    }

    // Heat pumps cannot pull the loop below its low trip temperature or push it above the high one:
    // when the plant cannot keep up, they deliver only the share of the load the loop can carry.
    const fromDemand = heating * (1 - 1 / v.copHeating);
    const toDemand = cooling * (1 + 1 / v.copCooling);
    const canHeat = !powered ? 0 : fromDemand > 0
      ? clamp((toDemand + boilerCapacity + ((loopF - v.loopTripLowF) * mass) / dtH) / fromDemand, 0, 1)
      : 1;
    const canCool = !powered ? 0 : toDemand > 0
      ? clamp((fromDemand * canHeat + rejectionCapacity + ((v.loopTripHighF - loopF) * mass) / dtH) / toDemand, 0, 1)
      : 1;
    let structuresKw = 0;
    for (const l of loads) {
      const hpKw = ((l.heating * canHeat) / v.copHeating + (l.cooling * canCool) / v.copCooling) / KBTU_H_PER_KW;
      const electricKw = l.otherKw + hpKw;
      structures[l.id] = { heatingKbtuH: l.heating, coolingKbtuH: l.cooling, electricKw };
      structuresKw += electricKw;
    }
    const heatFromLoop = fromDemand * canHeat;
    const heatToLoop = toDemand * canCool;
    const net = heatToLoop - heatFromLoop;

    // Boilers: just enough to end the step at the low setpoint.
    const boilerHeat = clamp(((loopLowF - loopF) * mass) / dtH - net, 0, boilerCapacity);
    const boilersFiring = boilerHeat > 1e-9 ? Math.min(boilersAvailable, Math.ceil(boilerHeat / plant.boilerOutputKbtuH - 1e-9)) : 0;
    // Heat rejection: just enough to end the step at the high setpoint.
    const rejected = clamp(((loopF - loopHighF) * mass) / dtH + net + boilerHeat, 0, rejectionCapacity);

    const boilerGas = boilerHeat / v.boilerEfficiency / KBTU_PER_THERM;
    const hotWaterGas = hotWaterKbtuH / KBTU_PER_THERM;
    const plantKw = powered ? v.loopPumpKw + (rejected / KBTU_H_PER_TON) * v.heatRejectionKwPerTon : 0;

    steps.push({
      t: point.t,
      outdoorF: tout,
      loopSupplyF: loopF,
      loopReturnF: loopF + net / (KBTU_H_PER_GPM_F * v.loopFlowGpm),
      heatingKbtuH: heating,
      coolingKbtuH: cooling,
      unmetHeatingKbtuH: heating * (1 - canHeat),
      unmetCoolingKbtuH: cooling * (1 - canCool),
      heatFromLoopKbtuH: heatFromLoop,
      heatToLoopKbtuH: heatToLoop,
      boilersFiring,
      boilerHeatKbtuH: boilerHeat,
      heatRejectedKbtuH: rejected,
      boilerGasThermsH: boilerGas,
      hotWaterGasThermsH: hotWaterGas,
      gasThermsH: boilerGas + hotWaterGas,
      plantKw,
      electricKw: structuresKw + plantKw,
      structures,
    });

    loopF += ((net + boilerHeat - rejected) * dtH) / mass;
  }

  return {
    stepMinutes: inputs.stepMinutes,
    steps,
    finalLoopF: Number.isNaN(loopF) ? (v.loopLowF + v.loopHighF) / 2 : loopF,
    loopThermalMassKbtuPerF: mass,
    boilersAvailable: runBoilers,
  };
}
