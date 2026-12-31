'use client';

/**
 * Admin → Integrations: one card per data source or connected system, with its
 * health, and the actions an administrator has on it.
 */
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import { Freshness } from '@/components/Freshness';
import { formatCadence, type ConnectorInfo } from '@/lib/integrations/connectors';
import type { SimulationResult, TestResult } from '@/lib/integrations/registry';
import {
  DIRECTION_LABEL, NoticeLine, StatusPill, TokenPanel, api, buttonClass, inputClass, primaryButtonClass, testButtonClass, usePolled,
  type IntegrationView, type Notice,
} from './shared';

interface ListResponse {
  generatedAt: string;
  integrations: IntegrationView[];
  connectors: ConnectorInfo[];
  canStoreCredentials: boolean;
}

interface BuildingEntry {
  id: string;
  name: string;
}

interface Revealed {
  name: string;
  token: string;
  ingestPath: string | null;
  kind: string;
}

const GROUPS: Array<{ key: string; title: string; hint: string; match: (i: IntegrationView) => boolean }> = [
  { key: 'building', title: 'Building data', hint: 'Sensors and building systems that post their readings to the twin.', match: (i) => i.transport === 'push' },
  { key: 'feeds', title: 'Public feeds', hint: 'Public sources the twin reads when a page needs them. Built in — nothing to configure.', match: (i) => i.builtIn },
  { key: 'other', title: 'Other systems', hint: 'Utility data and connected systems.', match: (i) => i.transport !== 'push' && !i.builtIn },
];

export default function IntegrationsAdmin() {
  const { data, error, loading, reload } = usePolled<ListResponse>('/api/integrations', 15_000);
  const [buildings, setBuildings] = useState<BuildingEntry[]>([]);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<BuildingEntry[]>('/api/buildings').then(
      (b) => live && setBuildings(Array.isArray(b) ? b : []),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const buildingName = useMemo(() => new Map(buildings.map((b) => [b.id, b.name])), [buildings]);
  const list = data?.integrations ?? [];
  const attention = list.filter((i) => i.status === 'error' || i.status === 'degraded').length;
  const delivering = list.filter((i) => i.status === 'ok').length;

  /** Runs one action on an integration, reports the outcome, and refreshes the list. */
  async function act(id: string, what: string, run: () => Promise<Notice | null>) {
    setBusy(`${id}:${what}`);
    try {
      const result = await run();
      if (result) setNotice(result);
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      setBusy(null);
      await reload();
    }
  }

  const actions = {
    test: (i: IntegrationView) =>
      act(i.id, 'test', async () => {
        const r = await api<TestResult>(`/api/integrations/${encodeURIComponent(i.id)}/test`, { method: 'POST' });
        return { tone: r.ok ? 'ok' : 'error', text: `${i.name}: ${r.detail}` };
      }),
    simulate: (i: IntegrationView) =>
      act(i.id, 'simulate', async () => {
        const r = await api<SimulationResult>(`/api/integrations/${encodeURIComponent(i.id)}/simulate`, { method: 'POST' });
        return {
          tone: 'test',
          text: `Test traffic sent to ${i.name}: ${r.messages} generated message${r.messages === 1 ? '' : 's'} from ${r.devices.join(', ')} — ${r.written} reading${r.written === 1 ? '' : 's'} written, ${r.unmapped} value${r.unmapped === 1 ? '' : 's'} on points that are not mapped yet. These are test data, not real readings.`,
        };
      }),
    clear: (i: IntegrationView) =>
      act(i.id, 'clear', async () => {
        const r = await api<{ points: number; releasedSensorIds: string[] }>(`/api/integrations/${encodeURIComponent(i.id)}/simulate`, { method: 'DELETE' });
        return { tone: 'test', text: `Test data cleared from ${i.name}: ${r.points} generated point${r.points === 1 ? '' : 's'} removed, ${r.releasedSensorIds.length} sensor${r.releasedSensorIds.length === 1 ? '' : 's'} returned to generated telemetry.` };
      }),
    toggle: (i: IntegrationView) =>
      act(i.id, 'toggle', async () => {
        const enabled = i.storedStatus === 'disabled';
        await api(`/api/integrations/${encodeURIComponent(i.id)}`, { method: 'PATCH', body: { enabled } });
        return { tone: 'ok', text: `${i.name} ${enabled ? 'enabled' : 'disabled — deliveries are refused until it is enabled again'}.` };
      }),
    rotate: (i: IntegrationView) => {
      if (!window.confirm(`Replace the inbound token of “${i.name}”? The current token stops working immediately.`)) return;
      void act(i.id, 'rotate', async () => {
        const r = await api<{ integration: IntegrationView; token: string }>(`/api/integrations/${encodeURIComponent(i.id)}/token`, { method: 'POST' });
        setRevealed({ name: r.integration.name, token: r.token, ingestPath: r.integration.ingestPath, kind: r.integration.kind });
        return null;
      });
    },
    remove: (i: IntegrationView) => {
      if (!window.confirm(`Delete “${i.name}”? Its point mapping is removed. Readings already stored are kept (test readings are removed).`)) return;
      void act(i.id, 'remove', async () => {
        await api(`/api/integrations/${encodeURIComponent(i.id)}`, { method: 'DELETE' });
        return { tone: 'ok', text: `${i.name} deleted.` };
      });
    },
  };

  return (
    <div data-testid="integrations-admin">
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-gray-100">Integrations</h2>
          <p className="mt-0.5 text-sm text-gray-400" data-testid="integrations-summary">
            {loading && !data
              ? 'Loading…'
              : `${list.length} source${list.length === 1 ? '' : 's'} · ${delivering} delivering${attention ? ` · ${attention} need${attention === 1 ? 's' : ''} attention` : ''}`}
          </p>
        </div>
        <button type="button" data-testid="integration-add" onClick={() => setAdding((v) => !v)} className={primaryButtonClass} aria-expanded={adding}>
          {adding ? 'Close' : 'Add integration'}
        </button>
      </div>

      {error && (
        <div role="alert" className="mb-3 rounded border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-100">
          The list could not be refreshed ({error}).{data ? ' Showing the last answer.' : ''}
        </div>
      )}
      <NoticeLine notice={notice} onClose={() => setNotice(null)} />
      {revealed && <TokenPanel {...revealed} onDone={() => setRevealed(null)} />}

      {adding && data && (
        <AddIntegration
          connectors={data.connectors.filter((c) => c.creatable)}
          buildings={buildings}
          canStoreCredentials={data.canStoreCredentials}
          onCancel={() => setAdding(false)}
          onCreated={async (created) => {
            setAdding(false);
            if (created.token) {
              setRevealed({ name: created.integration.name, token: created.token, ingestPath: created.integration.ingestPath, kind: created.integration.kind });
            }
            setNotice({ tone: 'ok', text: `${created.integration.name} added.` });
            await reload();
          }}
        />
      )}

      {GROUPS.map((group) => {
        const items = list.filter(group.match);
        if (items.length === 0) return null;
        return (
          <section key={group.key} className="mb-6" data-testid={`integrations-group-${group.key}`}>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">{group.title}</h3>
            <p className="mb-2 text-xs text-gray-500">{group.hint}</p>
            <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
              {items.map((i) => (
                <IntegrationCard key={i.id} integration={i} building={i.buildingId ? buildingName.get(i.buildingId) ?? i.buildingId : null} busy={busy} actions={actions} />
              ))}
            </div>
          </section>
        );
      })}
      {data && list.length === 0 && <p className="text-sm text-gray-400">No integrations yet.</p>}
    </div>
  );
}

type Actions = {
  test(i: IntegrationView): void;
  simulate(i: IntegrationView): void;
  clear(i: IntegrationView): void;
  toggle(i: IntegrationView): void;
  rotate(i: IntegrationView): void;
  remove(i: IntegrationView): void;
};

function Fact({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-gray-500">{label}</dt>
      <dd data-testid={testId} className="min-w-0 text-sm text-gray-100">{children}</dd>
    </div>
  );
}

function IntegrationCard({
  integration: i, building, busy, actions,
}: {
  integration: IntegrationView;
  building: string | null;
  busy: string | null;
  actions: Actions;
}) {
  const is = (what: string) => busy === `${i.id}:${what}`;
  const anyBusy = busy !== null && busy.startsWith(`${i.id}:`);
  const inbound = i.transport === 'push';
  const editable = !i.builtIn && !i.managedElsewhere;
  const disabled = i.storedStatus === 'disabled';
  const points = i.stats.mapped + i.stats.unmapped;

  return (
    <article
      data-testid="integration-card"
      data-integration-id={i.id}
      data-kind={i.kind}
      data-status={i.status}
      className="flex flex-col rounded-lg border border-gray-800 bg-[#111118] p-4"
    >
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h4 className="break-words text-sm font-semibold text-white" data-testid="integration-name">
            {i.builtIn && <OriginIcon origin="real" detail="a public source" className="mr-1.5" />}
            {i.name}
          </h4>
          <p className="mt-0.5 text-xs text-gray-400">
            {i.kindLabel}
            {building ? ` · ${building}` : ''}
          </p>
          <p className="text-[11px] text-gray-500" data-testid="integration-direction">{DIRECTION_LABEL[i.transport]}</p>
        </div>
        <StatusPill status={i.status} />
      </header>

      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
        <Fact label="Last received" testId="integration-last-received">
          {i.lastReceivedAt ? (
            <Freshness observedAt={i.lastReceivedAt} expectedCadenceSeconds={i.expectedCadenceSeconds} verb="received" className="!text-sm" />
          ) : (
            <span className="text-gray-400">Nothing yet</span>
          )}
        </Fact>
        <Fact label="Expected" testId="integration-cadence">{formatCadence(i.expectedCadenceSeconds)}</Fact>
        <Fact label="Messages" testId="integration-messages">
          <span className="tabular-nums">{i.stats.lastHour}</span> <span className="text-xs text-gray-500">last hour</span> ·{' '}
          <span className="tabular-nums">{i.stats.lastDay}</span> <span className="text-xs text-gray-500">last day</span>
        </Fact>
        {inbound && (
          <Fact label="Points" testId="integration-points">
            <span className="tabular-nums">{i.stats.mapped}</span> <span className="text-xs text-gray-500">mapped</span> ·{' '}
            <span className={`tabular-nums ${i.stats.unmapped > 0 ? 'font-semibold text-amber-200' : ''}`}>{i.stats.unmapped}</span>{' '}
            <span className={`text-xs ${i.stats.unmapped > 0 ? 'text-amber-200' : 'text-gray-500'}`}>not mapped</span>
          </Fact>
        )}
      </dl>

      {i.stats.generated > 0 && (
        <p data-testid="integration-test-traffic" className="mt-2 flex items-center gap-1.5 text-xs text-violet-200">
          <OriginIcon origin="test" detail="generated device traffic" />
          {i.stats.generated} point{i.stats.generated === 1 ? '' : 's'} carry generated test traffic — shown as test data in the twin, never as real.
        </p>
      )}

      {i.lastError && (
        <p data-testid="integration-error" className="mt-2 break-words rounded border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-xs text-red-100">
          <span className="font-semibold">Last error:</span> {i.lastError.message}
          {i.lastError.code ? ` (${i.lastError.code})` : ''} · <Freshness observedAt={i.lastError.at} expectedCadenceSeconds={null} verb="failed" className="!text-red-200" />
        </p>
      )}

      {i.ingestPath && (
        <p className="mt-2 break-all font-mono text-[11px] text-gray-500" data-testid="integration-endpoint">POST {i.ingestPath}</p>
      )}

      <div className="mt-3 flex flex-wrap gap-2 border-t border-gray-800 pt-3">
        {inbound && (
          <Link href={`/admin/integrations/${encodeURIComponent(i.id)}`} data-testid="integration-points-link" className={buttonClass}>
            Points &amp; mapping{points ? ` (${points})` : ''}
          </Link>
        )}
        {!i.managedElsewhere && (
          <button type="button" data-testid="integration-test" disabled={anyBusy} onClick={() => actions.test(i)} className={buttonClass}>
            {is('test') ? 'Testing…' : i.builtIn ? 'Read now' : 'Send test message'}
          </button>
        )}
        {inbound && editable && (
          <button type="button" data-testid="integration-rotate" disabled={anyBusy} onClick={() => actions.rotate(i)} className={buttonClass}>
            Rotate token
          </button>
        )}
        {editable && (
          <button type="button" data-testid="integration-toggle" disabled={anyBusy} onClick={() => actions.toggle(i)} className={buttonClass}>
            {disabled ? 'Enable' : 'Disable'}
          </button>
        )}
        {inbound && (
          <button
            type="button"
            data-testid="integration-simulate"
            disabled={anyBusy || disabled}
            onClick={() => actions.simulate(i)}
            title="Demo only: sends generated uplinks from made-up devices through the real endpoint. They are labelled test data."
            className={testButtonClass}
          >
            <OriginIcon origin="test" detail="demo only" />
            {is('simulate') ? 'Sending…' : 'Simulate device traffic'}
          </button>
        )}
        {inbound && i.stats.generated > 0 && (
          <button type="button" data-testid="integration-clear-test" disabled={anyBusy} onClick={() => actions.clear(i)} className={testButtonClass}>
            Clear test data
          </button>
        )}
        {editable && (
          <button type="button" data-testid="integration-delete" disabled={anyBusy} onClick={() => actions.remove(i)} className={`${buttonClass} sm:ml-auto`}>
            Delete
          </button>
        )}
        {i.managedElsewhere && <span className="text-xs text-gray-500">Managed from the screen that owns it.</span>}
      </div>
    </article>
  );
}

function AddIntegration({
  connectors, buildings, canStoreCredentials, onCancel, onCreated,
}: {
  connectors: ConnectorInfo[];
  buildings: BuildingEntry[];
  canStoreCredentials: boolean;
  onCancel: () => void;
  onCreated: (created: { integration: IntegrationView; token: string | null }) => void | Promise<void>;
}) {
  const [kind, setKind] = useState(connectors[0]?.kind ?? '');
  const def = connectors.find((c) => c.kind === kind) ?? connectors[0];
  const [name, setName] = useState('');
  const [buildingId, setBuildingId] = useState('');
  const [cadenceMinutes, setCadenceMinutes] = useState('');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!def) return null;
  const building = buildingId || buildings[0]?.id || '';
  const defaultMinutes = def.defaultCadenceSeconds ? Math.round(def.defaultCadenceSeconds / 60) : '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const minutes = Number(cadenceMinutes);
      const created = await api<{ integration: IntegrationView; token: string | null }>('/api/integrations', {
        method: 'POST',
        body: {
          kind: def.kind,
          name,
          buildingId: building || null,
          ...(cadenceMinutes.trim() && Number.isFinite(minutes) ? { expectedCadenceSeconds: Math.round(minutes * 60) } : {}),
          config: Object.fromEntries(Object.entries(config).filter(([k, v]) => v.trim() && def.fields.some((f) => f.key === k))),
          ...(def.secret === 'outbound-credential' && secret.trim() ? { secret } : {}),
        },
      });
      await onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setSaving(false);
    }
  };

  const label = 'mb-1 block text-xs text-gray-400';
  return (
    <form data-testid="integration-form" onSubmit={submit} className="mb-5 rounded-lg border border-gray-700 bg-[#111118] p-4">
      <h3 className="text-sm font-semibold text-white">Add integration</h3>
      <p className="mt-0.5 text-xs text-gray-400">{def.description}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={label}>Kind</span>
          <select data-testid="integration-form-kind" value={def.kind} onChange={(e) => { setKind(e.target.value as typeof kind); setConfig({}); }} className={inputClass}>
            {connectors.map((c) => (
              <option key={c.kind} value={c.kind}>{c.label}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={label}>Name</span>
          <input data-testid="integration-form-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Garage leak sensors" className={inputClass} />
        </label>
        <label className="block">
          <span className={label}>Building</span>
          <select data-testid="integration-form-building" value={building} onChange={(e) => setBuildingId(e.target.value)} className={inputClass}>
            {buildings.length === 0 && <option value="">No buildings</option>}
            {buildings.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={label}>Expected every (minutes)</span>
          <input
            data-testid="integration-form-cadence"
            type="number"
            min={1}
            max={527040}
            step="any"
            value={cadenceMinutes}
            onChange={(e) => setCadenceMinutes(e.target.value)}
            placeholder={String(defaultMinutes)}
            className={inputClass}
          />
          <span className="mt-1 block text-[11px] text-gray-500">Data older than 1.5 × this is shown as late, older than 3 × as stale.</span>
        </label>
        {def.fields.map((f) => (
          <label key={f.key} className="block">
            <span className={label}>{f.label}</span>
            {f.options ? (
              <select value={config[f.key] ?? f.options[0]} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))} className={inputClass}>
                {f.options.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            ) : (
              <input value={config[f.key] ?? ''} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))} placeholder={f.placeholder} maxLength={200} className={inputClass} />
            )}
            {f.help && <span className="mt-1 block text-[11px] text-gray-500">{f.help}</span>}
          </label>
        ))}
        {def.secret === 'outbound-credential' && (
          <label className="block sm:col-span-2">
            <span className={label}>Credential (optional)</span>
            <input
              type={/^env:/.test(secret) ? 'text' : 'password'}
              autoComplete="off"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={canStoreCredentials ? 'API key, or env:NAME' : 'env:UTILITY_API_KEY'}
              className={inputClass}
            />
            <span className="mt-1 block text-[11px] text-gray-500">
              {canStoreCredentials
                ? 'Stored encrypted; it is never shown again. Or name an environment variable of the server: env:NAME.'
                : 'This server has no key to encrypt credentials with: name an environment variable of the server (env:NAME) instead.'}
            </span>
          </label>
        )}
      </div>
      {def.secret === 'inbound-token' && (
        <p className="mt-3 text-xs text-gray-400">An inbound token is generated when you add it. It is shown once.</p>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-300">Could not add it: {error}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="submit" data-testid="integration-form-submit" disabled={saving || !name.trim()} className={primaryButtonClass}>
          {saving ? 'Adding…' : 'Add'}
        </button>
        <button type="button" onClick={onCancel} className={buttonClass}>Cancel</button>
      </div>
    </form>
  );
}
