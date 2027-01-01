/**
 * A configuration checked against the building it is for: the equipment and
 * sensors exist, no node is asked for more units than it has, every control is
 * inside its range, every item starts inside the window. Done when a
 * simulation is saved AND when it is run (the building may have changed in
 * between). Each problem is a sentence the screen can show next to the item.
 * Pure.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { buildPlant } from '@/lib/model/plant';
import { buildDependencyGraph, modelEquipment } from '@/lib/whatif/dependencies';
import { WHOLE_NUMBER_CONTROLS, controlDefs } from './controls';
import { SimulationInputError, type SimulationConfig, type SimulationIssue } from './types';
import { WindowError, lengthInWords, resolveWindow } from './window';

export function simulationIssues(building: BuildingConfig, config: SimulationConfig, nowMs: number): SimulationIssue[] {
  const issues: SimulationIssue[] = [];
  const add = (itemId: string | null, field: string | null, message: string) => issues.push({ itemId, field, message });

  let hours: number | null = null;
  try {
    hours = resolveWindow(config.window, nowMs).hours;
  } catch (err) {
    if (!(err instanceof WindowError)) throw err;
    add(null, 'window', err.message);
  }

  const graph = buildDependencyGraph(building);
  const sensorIds = new Set(building.floors.flatMap((f) => f.sensors.map((s) => s.id)));
  const controls = new Map(controlDefs(buildPlant(building).values).map((c) => [c.key, c]));
  const seen = new Set<string>();

  for (const item of config.items) {
    if (seen.has(item.id)) add(item.id, 'id', `Two items share the id "${item.id}": every item needs its own.`);
    seen.add(item.id);

    if (item.when?.kind === 'range' && hours !== null && item.when.startHours >= hours) {
      add(item.id, 'when', `This starts ${lengthInWords(item.when.startHours)} in, but the simulation is only ${lengthInWords(hours)} long.`);
    }

    switch (item.type) {
      case 'weather':
        if (!item.design && !item.offsetF) add(item.id, 'design', 'Choose a design condition or a temperature shift: as it is, this changes nothing.');
        break;
      case 'equipment': {
        const node = graph.nodes.get(item.nodeId);
        if (!node) {
          add(item.id, 'nodeId', `This building has no equipment with the id "${item.nodeId}".`);
          break;
        }
        const units = modelEquipment(node)?.units ?? null;
        if (item.units !== undefined && !units) {
          add(item.id, 'units', `${node.name} is a single item in the twin: leave the number of units empty.`);
        } else if (item.units !== undefined && units && item.units > units.count) {
          add(item.id, 'units', `${node.name} has ${units.count} ${units.unitName}${units.count === 1 ? '' : 's'}, not ${item.units}.`);
        }
        break;
      }
      case 'utility':
        break;
      case 'sensor':
        if (!sensorIds.has(item.sensorId)) add(item.id, 'sensorId', `This building has no sensor with the id "${item.sensorId}".`);
        break;
      case 'control': {
        const def = controls.get(item.control)!;
        if (item.value < def.min || item.value > def.max) {
          add(item.id, 'value', `${def.label} must be from ${def.min} to ${def.max} ${def.unit}.`);
        } else if (WHOLE_NUMBER_CONTROLS.has(item.control) && !Number.isInteger(item.value)) {
          add(item.id, 'value', `${def.label} must be a whole number.`);
        }
        break;
      }
    }
  }
  return issues;
}

/** @throws SimulationInputError when the building cannot take the configuration. */
export function assertValidSimulation(building: BuildingConfig, config: SimulationConfig, nowMs: number): void {
  const issues = simulationIssues(building, config, nowMs);
  if (issues.length > 0) throw new SimulationInputError(issues);
}
