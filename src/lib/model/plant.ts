/**
 * The block as the model sees it: floor area and use of each structure, read
 * from the building configuration, plus the resolved assumptions.
 */
import type { BuildingConfig } from '@/lib/buildingSchema';
import { assumptionValues, type AssumptionValues } from './assumptions';
import type { PlantParams, StructureParams, StructureUse, UseKind } from './types';

/** Water: 8.34 lb per gallon, 1 Btu per lb·°F. */
const KBTU_PER_GALLON_F = 8.34 / 1000;
const KBTU_H_PER_TON = 12;

type Floor = BuildingConfig['floors'][number];
type Structure = NonNullable<BuildingConfig['structures']>[number];

/** How a floor is used, from its type and what is known about its structure. Null: not a used space (plant rooms). */
export function floorUse(floor: Pick<Floor, 'type'>, structure: Pick<Structure, 'facts' | 'kind'> | undefined): UseKind | null {
  const facts = structure?.facts ?? {};
  switch (floor.type) {
    case 'parking':
      return 'garage';
    case 'mechanical':
      return null;
    case 'residential':
      return 'residential';
    case 'retail':
      return 'refrigeration' in facts ? 'grocery' : 'retail';
    default:
      // Lobby, commercial and office floors: hotel floors where the structure has hotel rooms.
      return 'hotelKeys' in facts ? 'hotel' : 'retail';
  }
}

/** Plant parameters for a building, with optional changes to the assumptions. */
export function buildPlant(building: BuildingConfig, overrides: Partial<AssumptionValues> = {}): PlantParams {
  const values = assumptionValues(overrides);
  const declared = building.structures ?? [];
  const byId = new Map(declared.map((s) => [s.id, s]));
  const order: string[] = declared.map((s) => s.id);
  const uses = new Map<string, Map<UseKind, StructureUse>>();
  for (const floor of building.floors) {
    const id = floor.structureId ?? 'building';
    if (!uses.has(id)) {
      uses.set(id, new Map());
      if (!order.includes(id)) order.push(id);
    }
    const kind = floorUse(floor, byId.get(id));
    if (!kind) continue;
    const mine = uses.get(id)!;
    const use = mine.get(kind) ?? { kind, areaSqFt: 0, floors: 0 };
    use.areaSqFt += floor.sqft;
    use.floors += 1;
    mine.set(kind, use);
  }
  const structures: StructureParams[] = order.flatMap((id) => {
    const list = [...(uses.get(id)?.values() ?? [])];
    if (list.length === 0) return [];
    return [{
      id,
      name: byId.get(id)?.name ?? building.name,
      uses: list,
      areaSqFt: list.reduce((sum, u) => sum + u.areaSqFt, 0),
      floors: list.reduce((sum, u) => sum + u.floors, 0),
    }];
  });
  const conditionedSqFt = structures.reduce(
    (sum, s) => sum + s.uses.filter((u) => u.kind !== 'garage').reduce((x, u) => x + u.areaSqFt, 0), 0,
  );
  return {
    buildingId: building.id,
    structures,
    conditionedSqFt,
    values,
    loopThermalMassKbtuPerF: values.loopGallons * KBTU_PER_GALLON_F,
    boilerOutputKbtuH: values.boilerInputMbh * values.boilerEfficiency,
    heatRejectionKbtuH: values.heatRejectionTons * KBTU_H_PER_TON,
  };
}
