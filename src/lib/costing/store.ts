/**
 * Where a tenant's tariffs and cost assumptions are kept. The interface, and
 * an in-memory implementation for tests and for running without a database.
 * The Postgres implementation is in ./pgStore.ts (server only).
 *
 * Every method takes the tenant: a store never returns or changes another
 * tenant's rows.
 */
import type { CostAssumption, Tariff } from '@/lib/platform';

export interface CostStore {
  listTariffs(tenantId: string): Promise<Tariff[]>;
  listAssumptions(tenantId: string): Promise<CostAssumption[]>;
  /** Inserts the row, or replaces the row with the same id — only within `row.tenantId`. */
  upsertTariff(row: Tariff): Promise<Tariff>;
  upsertAssumption(row: CostAssumption): Promise<CostAssumption>;
}

export class MemoryCostStore implements CostStore {
  private tariffs = new Map<string, Tariff>();
  private assumptions = new Map<string, CostAssumption>();

  constructor(seed: { tariffs?: readonly Tariff[]; assumptions?: readonly CostAssumption[] } = {}) {
    for (const t of seed.tariffs ?? []) this.tariffs.set(t.id, { ...t });
    for (const a of seed.assumptions ?? []) this.assumptions.set(a.id, { ...a });
  }

  async listTariffs(tenantId: string): Promise<Tariff[]> {
    return [...this.tariffs.values()].filter((t) => t.tenantId === tenantId).map((t) => ({ ...t }));
  }

  async listAssumptions(tenantId: string): Promise<CostAssumption[]> {
    return [...this.assumptions.values()].filter((a) => a.tenantId === tenantId).map((a) => ({ ...a }));
  }

  async upsertTariff(row: Tariff): Promise<Tariff> {
    const existing = this.tariffs.get(row.id);
    if (existing && existing.tenantId !== row.tenantId) throw new Error('Tariff id belongs to another tenant');
    this.tariffs.set(row.id, { ...row });
    return { ...row };
  }

  async upsertAssumption(row: CostAssumption): Promise<CostAssumption> {
    const existing = this.assumptions.get(row.id);
    if (existing && existing.tenantId !== row.tenantId) throw new Error('Assumption id belongs to another tenant');
    this.assumptions.set(row.id, { ...row });
    return { ...row };
  }
}
