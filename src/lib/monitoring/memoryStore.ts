/**
 * In-memory `MonitoringStore` — the reference behaviour of the registry, used
 * by the service tests (and usable as a stand-in where no database exists).
 */
import type { StoredAction } from './assemble';
import { HISTORY_LIMIT, type AlertRecord, type MonitoringStore, type NewAction, type StoreState } from './store';

export class MemoryStore implements MonitoringStore {
  records = new Map<string, AlertRecord>();
  actions: StoredAction[] = [];
  /** Counters for tests: how often the store was read / written. */
  reads = 0;
  writes = 0;
  /** Of the writes: record saves and purges. */
  saves = 0;
  purges = 0;
  /** When set, every call fails — simulates the database being unavailable. */
  failing = false;
  private seq = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  private key(buildingId: string, scope: string, id: string) {
    return `${buildingId}|${scope}|${id}`;
  }

  private check() {
    if (this.failing) throw new Error('store unavailable');
  }

  async load(buildingId: string, scopes: string[]): Promise<StoreState> {
    this.check();
    this.reads++;
    const visible = [...this.records.values()].filter((r) => r.buildingId === buildingId && scopes.includes(r.scope));
    const open = visible.filter((r) => r.workflow !== 'resolved');
    const resolved = visible
      .filter((r) => r.workflow === 'resolved')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, HISTORY_LIMIT);
    const records = [...open, ...resolved].map((r) => structuredClone(r));
    const keys = new Set(records.map((r) => `${r.scope}|${r.id}`));
    const actions = this.actions
      .filter((a) => a.alertId && keys.has(`${a.scope}|${a.alertId}`) && this.actionBuilding.get(a.id) === buildingId)
      .map((a) => ({ ...a }));
    return { records, actions };
  }

  private actionBuilding = new Map<string, string>();

  async saveRecords(records: AlertRecord[]): Promise<void> {
    this.check();
    this.writes++;
    this.saves++;
    for (const r of records) {
      const key = this.key(r.buildingId, r.scope, r.id);
      const existing = this.records.get(key);
      // Workflow belongs to the action path; a concurrent save must not undo it.
      this.records.set(key, structuredClone({
        ...r,
        workflow: existing?.workflow ?? r.workflow,
        firstSeen: existing?.firstSeen ?? r.firstSeen,
        ...(existing?.baseline ? { baseline: existing.baseline } : {}),
        ...(existing?.peak !== undefined && (r.peak === undefined || existing.peak > r.peak) ? { peak: existing.peak } : {}),
        ...(existing?.trough !== undefined && (r.trough === undefined || existing.trough < r.trough) ? { trough: existing.trough } : {}),
      }));
    }
  }

  async addAction(input: NewAction): Promise<StoredAction> {
    this.check();
    this.writes++;
    const createdAt = new Date(this.clock()).toISOString();
    const stored: StoredAction = {
      id: `a${++this.seq}`,
      alertId: input.alertId,
      action: input.action,
      actor: input.actor,
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      ...(input.note ? { note: input.note } : {}),
      createdAt,
      scope: input.scope,
      simulated: input.scope !== '',
    };
    this.actions.push(stored);
    this.actionBuilding.set(stored.id, input.buildingId);
    const record = this.records.get(this.key(input.buildingId, input.scope, input.alertId));
    if (record) {
      record.workflow = input.workflow;
      record.updatedAt = createdAt;
    }
    return { ...stored };
  }

  async addActionUnlessActedSince(input: NewAction, since: string): Promise<StoredAction | null> {
    this.check();
    const later = this.actions.some(
      (a) => a.alertId === input.alertId && a.scope === input.scope
        && this.actionBuilding.get(a.id) === input.buildingId && a.createdAt > since,
    );
    return later ? null : this.addAction(input);
  }

  async purgeSimulated(before: Date): Promise<void> {
    this.check();
    this.writes++;
    this.purges++;
    const cutoff = before.toISOString();
    for (const [key, r] of this.records) {
      if (r.scope !== '' && r.updatedAt < cutoff) this.records.delete(key);
    }
    this.actions = this.actions.filter((a) => a.scope === '' || a.createdAt >= cutoff);
  }
}
