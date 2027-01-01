/**
 * Exercises the Postgres store of saved simulations against a LOCAL database:
 * tables, starters (also two requests at once), create / edit / copy / delete,
 * tenant isolation, a real run, the 20-run cap — and that a run changes no
 * table but `saved_simulation_runs`. It removes what it created.
 *
 * It refuses any database that is not the local Docker one. Never point it at
 * production.
 *
 * Run (in a team worktree, see docs/PARALLEL_DEV.md): npx tsx scripts/check-simulation-store.ts
 */
import { isDeepStrictEqual } from 'node:util';
import { config } from 'dotenv';

config({ path: '.env.local', quiet: true });

const BUILDING_ID = '2200-westlake';
const OTHER_TENANT = 'check-sim-tenant-b';
const CHECK_BUILDING = 'check-sim-building';

/** Equal in content: JSONB does not keep the order of an object's keys, so the text may differ. */
const same = (a: unknown, b: unknown) => isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '  ok ' : ' FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed++;
}

async function main() {
  const url = process.env.DATABASE_URL ?? '';
  if (!/@(db\.localtest\.me|localhost|127\.0\.0\.1):\d+\//.test(url) || !process.env.NEON_LOCAL_PROXY) {
    throw new Error('This check runs against the local Docker database only (DATABASE_URL on db.localtest.me with NEON_LOCAL_PROXY set).');
  }
  const { sql } = await import('@/lib/db');
  const { getBundledBuilding } = await import('@/lib/bundledBuildings');
  const { DEMO_TENANT_ID } = await import('@/lib/platform');
  const { pgSimulationStore: store } = await import('@/lib/simulations/pgStore');
  const { ensureSimulationTables } = await import('@/lib/simulations/schema');
  const { createSimulationService } = await import('@/lib/simulations/service');
  const { MAX_RUNS_KEPT } = await import('@/lib/simulations/types');

  const building = getBundledBuilding(BUILDING_ID)!;
  let clock = Date.UTC(2026, 11, 30, 12);
  const service = createSimulationService({
    store,
    getBuilding: (_tenant, id) => (id === BUILDING_ID || id === CHECK_BUILDING ? { ...building, id } : null),
    getWeather: async () => null,
    now: () => clock,
  });
  const demo = { tenantId: DEMO_TENANT_ID, name: 'Store check' };
  const other = { tenantId: OTHER_TENANT, name: 'Other tenant' };

  const cleanUp = async () => {
    await sql`DELETE FROM saved_simulations WHERE building_id = ${CHECK_BUILDING} OR tenant_id = ${OTHER_TENANT}`;
    await sql`DELETE FROM saved_simulation_starters WHERE building_id = ${CHECK_BUILDING} OR tenant_id = ${OTHER_TENANT}`;
    await sql`DELETE FROM tenants WHERE id = ${OTHER_TENANT}`;
  };

  await ensureSimulationTables();
  await ensureSimulationTables();
  const tables = await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'saved_simulation%' ORDER BY 1`;
  check('the three tables exist (the DDL is applied once and again without harm)', tables.map((t) => t.table_name).join(',') === 'saved_simulation_runs,saved_simulation_starters,saved_simulations', tables.map((t) => t.table_name).join(', '));

  await cleanUp();
  await sql`INSERT INTO tenants (id, name, slug) VALUES (${OTHER_TENANT}, 'Store check tenant', ${OTHER_TENANT}) ON CONFLICT DO NOTHING`;

  // ── starters: five lists at once add them once ──
  const lists = await Promise.all(Array.from({ length: 5 }, () => service.list(demo, CHECK_BUILDING)));
  check('five lists arriving together each see six starters', lists.every((l) => l.length === 6), lists.map((l) => l.length).join(', '));
  const rows = await sql`SELECT count(*)::int AS n FROM saved_simulations WHERE building_id = ${CHECK_BUILDING} AND tenant_id = ${DEMO_TENANT_ID}`;
  check('…and six rows are stored, not thirty', rows[0].n === 6, `${rows[0].n} rows`);
  const list = lists[0];
  check('in the presets’ order', list.map((s) => s.starterKey).join(',') === 'cold-snap-2-boilers,cold-snap-4-boilers,heat-wave-half-rejection,six-more-chargers,sold-out-weekend,lose-boiler-tonight');
  check('a starter reads back whole (window, items, no last run)', list[5].items[0].when?.kind === 'tonight' && list[5].window.length.value === 48 && list[5].lastRun === null);

  await service.remove(demo, list[1].id);
  check('a deleted starter stays deleted on the next list', (await service.list(demo, CHECK_BUILDING)).length === 5);
  const restores = await Promise.all([service.restoreStarters(demo, CHECK_BUILDING), service.restoreStarters(demo, CHECK_BUILDING)]);
  const restoredKeys = restores.flatMap((r) => r.restored);
  check('two restores at once re-add the missing one exactly once', restoredKeys.length === 1 && restoredKeys[0] === 'cold-snap-4-boilers', JSON.stringify(restores.map((r) => r.restored)));
  check('…and there are six again', (await service.list(demo, CHECK_BUILDING)).length === 6);

  // ── create, edit, copy ──
  const created = await service.create(demo, {
    buildingId: CHECK_BUILDING, name: 'Store check: winter with a gas cut', description: 'Made by scripts/check-simulation-store.ts',
    window: { start: { kind: 'date', date: '2026-01-01' }, length: { value: 3, unit: 'months' } },
    items: [
      { id: 'aria', type: 'equipment', nodeId: 'w22-hvac-blr', when: { kind: 'range', startHours: 240, durationHours: 120 } },
      { id: 'gas', type: 'utility', utility: 'gas', when: { kind: 'range', startHours: 720, durationHours: 12 } },
      { id: 'freezer', type: 'sensor', sensorId: 'w22-wfm-f1-hvac-9', reading: { kind: 'value', value: 15 }, when: { kind: 'range', startHours: 720, durationHours: 12 } },
    ],
  });
  const read = await service.get(demo, created.id);
  check('a created simulation reads back as it was saved', same(read, created));
  clock += 3_600_000;
  const edited = await service.update(demo, created.id, { name: 'Store check: renamed', description: 'edited', window: created.window, items: created.items.slice(0, 2) });
  const reread = await service.get(demo, created.id);
  check('an edit is stored and moves updatedAt only', reread?.name === 'Store check: renamed' && reread.items.length === 2 && reread.createdAt === created.createdAt && reread.updatedAt !== created.updatedAt && same(reread, edited));
  const copy = await service.duplicate(demo, created.id);
  check('a copy is a new row, not a starter', !!copy && copy.id !== created.id && copy.name === 'Store check: renamed (copy)' && copy.starterKey === null);

  // ── tenants ──
  const theirs = await service.list(other, CHECK_BUILDING);
  check('another tenant gets its own six starters and none of ours', theirs.length === 6 && theirs.every((s) => s.tenantId === OTHER_TENANT));
  check('…and cannot read, edit, copy, run or delete ours', (await service.get(other, created.id)) === null
    && (await service.update(other, created.id, { name: 'taken', window: created.window, items: [] })) === null
    && (await service.duplicate(other, created.id)) === null && (await service.run(other, created.id)) === null
    && (await service.runs(other, created.id)) === null && (await service.remove(other, created.id)) === false);
  check('ours is untouched', (await service.get(demo, created.id))?.name === 'Store check: renamed');

  // ── a run changes nothing but saved_simulation_runs ──
  const others = await sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('saved_simulation_runs', 'sensor_readings')
    ORDER BY 1`;
  const snapshot = async () => {
    const out: Record<string, string> = {};
    for (const { table_name } of others) {
      const r = await sql.query(`SELECT count(*)::text || ':' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS sig FROM "${table_name}" t`);
      out[String(table_name)] = String(r[0].sig);
    }
    return out;
  };
  const before = await snapshot();
  const started = Date.now();
  const run = await service.run(demo, created.id);
  const took = Date.now() - started;
  const after = await snapshot();
  const changed = Object.keys(before).filter((t) => before[t] !== after[t]);
  check(`a run (3 months, stored hourly) is computed and stored in ${took} ms`, !!run && run.header.resolution === 'hour' && took < 5000);
  check(`a run changes none of the other ${others.length} tables (rows and content compared)`, changed.length === 0, changed.join(', ') || others.map((t) => t.table_name).join(', '));
  const stored = await service.getRun(demo, created.id, run!.header.id);
  check('the stored run reads back equal to what the run returned', same(stored, run));
  const size = await sql`SELECT pg_column_size(result) AS bytes, length(result::text) AS chars FROM saved_simulation_runs WHERE id = ${run!.header.id}`;
  check('its result is stored as JSONB', Number(size[0].chars) > 100_000, `${Math.round(Number(size[0].chars) / 1024)} kB as text, ${Math.round(Number(size[0].bytes) / 1024)} kB on disk`);
  check('the simulation carries its last run in the list and by id', (await service.get(demo, created.id))?.lastRun?.id === run!.header.id
    && (await service.list(demo, CHECK_BUILDING)).find((s) => s.id === created.id)?.lastRun?.id === run!.header.id);
  check('another tenant cannot read the run', (await service.getRun(other, created.id, run!.header.id)) === null);

  // ── the cap ──
  const short = await service.create(demo, { buildingId: CHECK_BUILDING, name: 'Store check: short', window: { start: { kind: 'now' }, length: { value: 2, unit: 'hours' } }, items: [] });
  const ids: string[] = [];
  for (let i = 0; i < MAX_RUNS_KEPT + 3; i++) {
    clock += 60_000;
    ids.push((await service.run(demo, short.id))!.header.id);
  }
  const kept = (await service.runs(demo, short.id))!;
  check(`after ${MAX_RUNS_KEPT + 3} runs the newest ${MAX_RUNS_KEPT} are kept, newest first`, kept.length === MAX_RUNS_KEPT && kept.map((h) => h.id).join() === ids.slice(3).reverse().join());
  check('…and the other simulation’s run is still there', (await service.runs(demo, created.id))!.length === 1);

  // ── delete cascades ──
  await service.remove(demo, created.id);
  const orphans = await sql`SELECT count(*)::int AS n FROM saved_simulation_runs WHERE simulation_id = ${created.id}`;
  check('deleting a simulation deletes its runs', orphans[0].n === 0 && (await service.get(demo, created.id)) === null);

  await cleanUp();
  const left = await sql`SELECT (SELECT count(*) FROM saved_simulations WHERE building_id = ${CHECK_BUILDING} OR tenant_id = ${OTHER_TENANT})::int AS sims,
                                (SELECT count(*) FROM saved_simulation_runs WHERE building_id = ${CHECK_BUILDING} OR tenant_id = ${OTHER_TENANT})::int AS runs`;
  check('cleaned up after itself', left[0].sims === 0 && left[0].runs === 0);

  console.log(failed === 0 ? '\nAll checks passed.' : `\n${failed} check(s) FAILED.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
