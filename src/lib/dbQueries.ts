/**
 * DB query helpers — reconstruct BuildingConfig JSON from normalized tables.
 */
import { sql } from './db';
import { currentTenantScope, ownsBundledBuildings } from './auth/tenantContext';
import { ensurePlatformSchema } from './platform/db';
import { TenantMismatchError } from './platform/tenant';
import type { BuildingConfig, BuildingIndexEntry } from './buildingSchema';
import { findBundledSensor, findBundledSensorType, getBundledBuilding, isRetiredBuilding, listBundledBuildings } from './bundledBuildings';

// ─── Additive schema upgrades (idempotent, run once per server instance) ─────
// Multi-structure sites add optional columns; older databases get them on the
// first write so no manual migration step is needed.
let schemaReady: Promise<void> | null = null;
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await sql`ALTER TABLE buildings ADD COLUMN IF NOT EXISTS structures JSONB`;
      await sql`ALTER TABLE buildings ADD COLUMN IF NOT EXISTS site JSONB`;
      await sql`ALTER TABLE floors ADD COLUMN IF NOT EXISTS structure_id TEXT`;
      await sql`ALTER TABLE floors ADD COLUMN IF NOT EXISTS elevation REAL`;
      await sql`ALTER TABLE sensors ADD COLUMN IF NOT EXISTS role TEXT`;
      await sql`ALTER TABLE sensors ADD COLUMN IF NOT EXISTS alarm JSONB`;
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

/**
 * Tenant scoping. Every function below takes the tenant from its last argument,
 * which defaults to the scope of the request being served (`guarded` sets it;
 * outside of a request it is the demo tenant). A building of another tenant is
 * reported exactly like one that does not exist. The bundled demo buildings
 * belong to the demo tenant and to nobody else.
 */
type Scope = { tenantId: string };

/** The buildings table gets its `tenant_id` column from the platform schema (applied once per instance). */
const ensureTenantColumn = () => ensurePlatformSchema();

// ─── List all buildings (index) ──────────────────────────────────────────────
export async function listBuildings(scope: Scope = currentTenantScope()): Promise<BuildingIndexEntry[]> {
  const bundledVisible = ownsBundledBuildings(scope);
  let rows: BuildingIndexEntry[];
  try {
    await ensureTenantColumn();
    rows = (await sql`SELECT id, name, address, type FROM buildings WHERE tenant_id = ${scope.tenantId} ORDER BY name`) as BuildingIndexEntry[];
  } catch (err) {
    // The bundled demos keep working while the database is unreachable.
    const bundled = bundledVisible ? listBundledBuildings() : [];
    if (bundled.length === 0) throw err;
    console.error('listBuildings: database unavailable, serving bundled buildings only:', err);
    rows = [];
  }
  rows = rows.filter((r) => !isRetiredBuilding(r.id));
  const inDb = new Set(rows.map((r) => r.id));
  const bundled = bundledVisible ? listBundledBuildings().filter((b) => !inDb.has(b.id)) : [];
  return [...rows, ...bundled].sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Get full building config by ID ──────────────────────────────────────────
export async function getBuildingById(id: string, scope: Scope = currentTenantScope()): Promise<BuildingConfig | null> {
  if (isRetiredBuilding(id)) return null;
  const bundledFor = (buildingId: string) => (ownsBundledBuildings(scope) ? getBundledBuilding(buildingId) : null);
  let buildings, floors, sensors, nodes, pipes;
  try {
    await ensureTenantColumn();
    buildings = await sql`SELECT * FROM buildings WHERE id = ${id} AND tenant_id = ${scope.tenantId}`;
    if (buildings.length === 0) return bundledFor(id);
    floors = await sql`SELECT * FROM floors WHERE building_id = ${id} ORDER BY sort_order`;
    sensors = await sql`SELECT * FROM sensors WHERE building_id = ${id}`;
    nodes = await sql`SELECT * FROM system_nodes WHERE building_id = ${id}`;
    pipes = await sql`SELECT * FROM system_pipes WHERE building_id = ${id}`;
  } catch (err) {
    // A bundled demo keeps working while the database is unreachable.
    const bundled = bundledFor(id);
    if (!bundled) throw err;
    console.error(`getBuildingById(${id}): database unavailable, serving the bundled copy:`, err);
    return bundled;
  }
  const b = buildings[0];

  // Group sensors by floor
  const sensorsByFloor = new Map<string, typeof sensors>();
  for (const s of sensors) {
    if (!sensorsByFloor.has(s.floor_id)) sensorsByFloor.set(s.floor_id, []);
    sensorsByFloor.get(s.floor_id)!.push(s);
  }

  // Group nodes and pipes by system_type
  const systemTypes = new Set<string>();
  for (const n of nodes) systemTypes.add(n.system_type);
  for (const p of pipes) systemTypes.add(p.system_type);

  const systems = Array.from(systemTypes).map((st) => ({
    type: st,
    nodes: nodes
      .filter((n: Record<string, unknown>) => n.system_type === st)
      .map((n: Record<string, unknown>) => ({
        id: n.id,
        name: n.name,
        systemType: n.system_type,
        nodeType: n.node_type,
        position: n.position,
        floor: n.floor,
        description: n.description,
        specs: n.specs,
        status: n.status,
      })),
    pipes: pipes
      .filter((p: Record<string, unknown>) => p.system_type === st)
      .map((p: Record<string, unknown>) => ({
        id: p.id,
        systemType: p.system_type,
        fromNode: p.from_node,
        toNode: p.to_node,
        waypoints: p.waypoints,
        diameter: p.diameter,
        ...(p.label ? { label: p.label } : {}),
      })),
  }));

  return {
    id: b.id,
    name: b.name,
    address: b.address,
    type: b.type,
    createdAt: b.created_at instanceof Date ? b.created_at.toISOString() : String(b.created_at),
    updatedAt: b.updated_at instanceof Date ? b.updated_at.toISOString() : String(b.updated_at),
    defaultView: b.default_view as BuildingConfig['defaultView'],
    floors: floors.map((f: Record<string, unknown>) => ({
      id: f.id,
      number: f.number,
      name: f.name,
      type: f.type,
      height: f.height,
      outline: f.outline,
      sqft: f.sqft,
      ...(f.structure_id ? { structureId: f.structure_id } : {}),
      ...(f.elevation !== null && f.elevation !== undefined ? { elevation: f.elevation } : {}),
      sensors: (sensorsByFloor.get(f.id as string) || []).map((s: Record<string, unknown>) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        position: s.position,
        unit: s.unit,
        min: s.min_val,
        max: s.max_val,
        status: s.status,
        ...(s.role ? { role: s.role } : {}),
        ...(s.alarm ? { alarm: s.alarm } : {}),
      })),
    })),
    systems,
    ...(b.structures ? { structures: b.structures } : {}),
    ...(b.site ? { site: b.site } : {}),
  } as BuildingConfig;
}

// ─── Save full building config (replace building and all children atomically) ─
export async function saveBuildingConfig(config: BuildingConfig, scope: Scope = currentTenantScope()): Promise<void> {
  await ensureSchema();
  await ensureTenantColumn();
  // The id of a bundled demo building is the demo tenant's.
  if (!ownsBundledBuildings(scope) && getBundledBuilding(config.id)) throw new TenantMismatchError('Building');
  // Ids are unique across tenants (they are the key the readings hang off). One that another
  // tenant already uses is refused here, before anything is deleted.
  const taken = await sql`SELECT 1 FROM buildings WHERE id = ${config.id} AND tenant_id <> ${scope.tenantId} LIMIT 1`;
  if (taken.length > 0) throw new TenantMismatchError('Building');

  const floorRows = config.floors.map((f, i) => ({
    id: f.id, number: f.number, name: f.name, type: f.type, height: f.height,
    outline: f.outline, sqft: f.sqft, sort_order: i,
    structure_id: f.structureId ?? null, elevation: f.elevation ?? null,
  }));
  const sensorRows = config.floors.flatMap((f) =>
    f.sensors.map((s) => ({
      id: s.id, floor_id: f.id, name: s.name, type: s.type, position: s.position,
      unit: s.unit, min_val: s.min, max_val: s.max, status: s.status,
      role: s.role ?? null, alarm: s.alarm ?? null,
    })),
  );
  const systems = config.systems || [];
  const nodeRows = systems.flatMap((sys) =>
    sys.nodes.map((n) => ({
      id: n.id, system_type: n.systemType, node_type: n.nodeType, name: n.name, position: n.position,
      floor: n.floor, description: n.description, specs: n.specs, status: n.status,
    })),
  );
  const pipeRows = systems.flatMap((sys) =>
    sys.pipes.map((p) => ({
      id: p.id, system_type: p.systemType, from_node: p.fromNode, to_node: p.toNode,
      waypoints: p.waypoints, diameter: p.diameter, label: p.label ?? null,
    })),
  );

  // One statement per table (rows travel as a JSON array) inside a single
  // transaction: a failed save can no longer leave the building half-written,
  // and large buildings no longer need hundreds of round trips.
  await sql.transaction([
    sql`DELETE FROM buildings WHERE id = ${config.id} AND tenant_id = ${scope.tenantId}`,
    sql`
      INSERT INTO buildings (id, name, address, type, default_view, created_at, updated_at, structures, site, tenant_id)
      VALUES (${config.id}, ${config.name}, ${config.address}, ${config.type},
              ${JSON.stringify(config.defaultView)}, ${config.createdAt}, ${config.updatedAt},
              ${config.structures ? JSON.stringify(config.structures) : null}::jsonb,
              ${config.site ? JSON.stringify(config.site) : null}::jsonb, ${scope.tenantId})
    `,
    sql`
      INSERT INTO floors (id, building_id, number, name, type, height, outline, sqft, sort_order, structure_id, elevation)
      SELECT r.id, ${config.id}, r.number, r.name, r.type, r.height, r.outline, r.sqft, r.sort_order, r.structure_id, r.elevation
      FROM jsonb_to_recordset(${JSON.stringify(floorRows)}::jsonb)
        AS r(id text, number int, name text, type text, height real, outline jsonb, sqft real, sort_order int, structure_id text, elevation real)
    `,
    sql`
      INSERT INTO sensors (id, floor_id, building_id, name, type, position, unit, min_val, max_val, status, role, alarm)
      SELECT r.id, r.floor_id, ${config.id}, r.name, r.type, r.position, r.unit, r.min_val, r.max_val, r.status, r.role, r.alarm
      FROM jsonb_to_recordset(${JSON.stringify(sensorRows)}::jsonb)
        AS r(id text, floor_id text, name text, type text, position jsonb, unit text, min_val real, max_val real, status text, role text, alarm jsonb)
    `,
    sql`
      INSERT INTO system_nodes (id, building_id, system_type, node_type, name, position, floor, description, specs, status)
      SELECT r.id, ${config.id}, r.system_type, r.node_type, r.name, r.position, r.floor, r.description, r.specs, r.status
      FROM jsonb_to_recordset(${JSON.stringify(nodeRows)}::jsonb)
        AS r(id text, system_type text, node_type text, name text, position jsonb, floor int, description text, specs jsonb, status text)
    `,
    sql`
      INSERT INTO system_pipes (id, building_id, system_type, from_node, to_node, waypoints, diameter, label)
      SELECT r.id, ${config.id}, r.system_type, r.from_node, r.to_node, r.waypoints, r.diameter, r.label
      FROM jsonb_to_recordset(${JSON.stringify(pipeRows)}::jsonb)
        AS r(id text, system_type text, from_node text, to_node text, waypoints jsonb, diameter real, label text)
    `,
  ]);
}

// ─── Delete building ─────────────────────────────────────────────────────────
export async function deleteBuilding(id: string, scope: Scope = currentTenantScope()): Promise<void> {
  await ensureTenantColumn();
  await sql`DELETE FROM buildings WHERE id = ${id} AND tenant_id = ${scope.tenantId}`;
}

// ─── Find sensor type by ID ──────────────────────────────────────────────────
export async function findSensorTypeById(sensorId: string, scope: Scope = currentTenantScope()): Promise<string | null> {
  await ensureTenantColumn();
  // A sensor belongs to its building's tenant.
  const rows = await sql`
    SELECT s.type FROM sensors s JOIN buildings b ON b.id = s.building_id
    WHERE s.id = ${sensorId} AND b.tenant_id = ${scope.tenantId} LIMIT 1`;
  if (rows.length > 0) return rows[0].type as string;
  return ownsBundledBuildings(scope) ? findBundledSensorType(sensorId) : null;
}

// ─── Find a sensor's telemetry-relevant configuration by ID ──────────────────
export interface SensorTelemetryMeta {
  type: string;
  name?: string;
  min?: number;
  max?: number;
  role?: 'zone-temp' | 'cold-storage' | 'chilled-water' | 'process-temp';
  alarm?: { low?: number; high?: number };
}

export async function findSensorMetaById(sensorId: string, scope: Scope = currentTenantScope()): Promise<SensorTelemetryMeta | null> {
  await ensureTenantColumn();
  // SELECT s.* so databases that predate the optional role / alarm columns still answer.
  // A sensor belongs to its building's tenant.
  const rows = await sql`
    SELECT s.* FROM sensors s JOIN buildings b ON b.id = s.building_id
    WHERE s.id = ${sensorId} AND b.tenant_id = ${scope.tenantId} LIMIT 1`;
  if (rows.length > 0) {
    const r = rows[0];
    return {
      type: r.type as string,
      ...(typeof r.name === 'string' ? { name: r.name } : {}),
      ...(typeof r.min_val === 'number' ? { min: r.min_val } : {}),
      ...(typeof r.max_val === 'number' ? { max: r.max_val } : {}),
      ...(r.role ? { role: r.role as SensorTelemetryMeta['role'] } : {}),
      ...(r.alarm ? { alarm: r.alarm as SensorTelemetryMeta['alarm'] } : {}),
    };
  }
  const bundled = ownsBundledBuildings(scope) ? findBundledSensor(sensorId) : undefined;
  if (!bundled) return null;
  return {
    type: bundled.type,
    name: bundled.name,
    min: bundled.min,
    max: bundled.max,
    ...(bundled.role ? { role: bundled.role } : {}),
    ...(bundled.alarm ? { alarm: bundled.alarm } : {}),
  };
}
