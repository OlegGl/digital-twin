/**
 * Which buildings have a behaviour model of their plant.
 *
 * The model (`simulate.ts`) describes one kind of plant: water-source heat
 * pumps on a shared condenser loop with gas boilers and heat rejection, with
 * the assumptions of `assumptions.ts`. That is 2200 Westlake. A building with
 * another plant — Newmark Tower's homes heat themselves with electricity, its
 * store has rooftop units — must not be run through it: the result would look
 * like a model and describe a plant the building does not have.
 *
 * Having real-world data (`realworld/site.ts`) is a different thing and does
 * not imply a model.
 */
const PLANT_MODEL_BUILDING_IDS: ReadonlySet<string> = new Set(['2200-westlake']);

export function hasPlantModel(buildingId: string): boolean {
  return PLANT_MODEL_BUILDING_IDS.has(buildingId);
}
