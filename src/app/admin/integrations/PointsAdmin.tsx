'use client';

/**
 * Point mapping of one integration: every device / point name it has
 * delivered, its newest value and time, and which twin sensor it feeds.
 * Unmapped points are listed first and counted — nothing is dropped silently.
 */
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { OriginIcon } from '@/components/DataOrigin';
import { Freshness } from '@/components/Freshness';
import type { BuildingConfig } from '@/lib/buildingSchema';
import { formatCadence } from '@/lib/integrations/connectors';
import { CONVERSIONS, CUSTOM_CONVERSION, convertValue, describeConversion, resolveConversion } from '@/lib/integrations/conversions';
import type { SimulationResult, TestResult } from '@/lib/integrations/registry';
import type { PointRecord } from '@/lib/integrations/store';
import { SENSOR_LABELS, type SensorType } from '@/types';
import {
  NoticeLine, StatusPill, api, buttonClass, inputClass, primaryButtonClass, testButtonClass, usePolled,
  type IntegrationView, type Notice,
} from './shared';

interface PointsResponse {
  generatedAt: string;
  integration: IntegrationView;
  points: PointRecord[];
}

interface SensorEntry {
  id: string;
  name: string;
  unit: string;
  system: string;
  place: string;
  /** Lower-case text the search runs over: structure, floor, system, name, id. */
  haystack: string;
}

function sensorIndex(building: BuildingConfig | null): SensorEntry[] {
  if (!building) return [];
  const structures = new Map((building.structures ?? []).map((s) => [s.id, s.name]));
  return building.floors.flatMap((floor) => {
    const structure = floor.structureId ? structures.get(floor.structureId) ?? '' : '';
    const place = [structure, floor.name].filter(Boolean).join(' · ');
    return floor.sensors.map((s) => {
      const system = SENSOR_LABELS[s.type as SensorType] ?? String(s.type);
      return { id: s.id, name: s.name, unit: s.unit, system, place, haystack: `${structure} ${floor.name} ${system} ${s.type} ${s.name} ${s.id}`.toLowerCase() };
    });
  });
}

/** Every word of the query must appear somewhere in the sensor's structure, floor, system, name or id. */
export function searchSensors(index: SensorEntry[], query: string, limit = 8): SensorEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const out: SensorEntry[] = [];
  for (const s of index) {
    if (words.every((w) => s.haystack.includes(w))) {
      out.push(s);
      if (out.length >= limit) break;
    }
  }
  return out;
}

const number = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000));

export default function PointsAdmin({ id }: { id: string }) {
  const path = `/api/integrations/${encodeURIComponent(id)}`;
  const { data, error, loading, reload } = usePolled<PointsResponse>(`${path}/points`, 10_000);
  const [building, setBuilding] = useState<BuildingConfig | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [onlyUnmapped, setOnlyUnmapped] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const integration = data?.integration ?? null;
  const buildingId = integration?.buildingId ?? null;
  useEffect(() => {
    if (!buildingId) return;
    let live = true;
    api<BuildingConfig>(`/api/buildings/${encodeURIComponent(buildingId)}`).then(
      (b) => live && setBuilding(b),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [buildingId]);

  const index = useMemo(() => sensorIndex(building), [building]);
  const byId = useMemo(() => new Map(index.map((s) => [s.id, s])), [index]);
  const points = data?.points ?? [];
  const unmapped = points.filter((p) => !p.sensorId).length;
  const shown = onlyUnmapped ? points.filter((p) => !p.sensorId) : points;

  async function run(what: string, work: () => Promise<Notice | null>) {
    setBusy(what);
    try {
      const result = await work();
      if (result) setNotice(result);
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      setBusy(null);
      await reload();
    }
  }

  const simulate = () =>
    run('simulate', async () => {
      const r = await api<SimulationResult>(`${path}/simulate`, { method: 'POST' });
      return {
        tone: 'test',
        text: `Test traffic sent: ${r.messages} generated message${r.messages === 1 ? '' : 's'} from ${r.devices.join(', ')} — ${r.written} reading${r.written === 1 ? '' : 's'} written, ${r.unmapped} value${r.unmapped === 1 ? '' : 's'} on points that are not mapped yet. These are test data, not real readings.`,
      };
    });
  const test = () =>
    run('test', async () => {
      const r = await api<TestResult>(`${path}/test`, { method: 'POST' });
      return { tone: r.ok ? 'ok' : 'error', text: r.detail };
    });
  const clear = () =>
    run('clear', async () => {
      const r = await api<{ points: number; releasedSensorIds: string[] }>(`${path}/simulate`, { method: 'DELETE' });
      return { tone: 'test', text: `Test data cleared: ${r.points} generated point${r.points === 1 ? '' : 's'} removed, ${r.releasedSensorIds.length} sensor${r.releasedSensorIds.length === 1 ? '' : 's'} returned to generated telemetry.` };
    });
  const unmap = (p: PointRecord) =>
    run(`unmap:${p.pointKey}`, async () => {
      await api(`${path}/points`, { method: 'PUT', body: { pointKey: p.pointKey, sensorId: null } });
      return { tone: 'ok', text: `${p.pointKey} is no longer mapped.` };
    });

  if (loading && !data) return <p className="text-sm text-gray-400">Loading…</p>;
  if (!integration) {
    return (
      <div data-testid="integration-points-missing">
        <p className="text-sm text-gray-300">{error ?? 'Integration not found.'}</p>
        <Link href="/admin/integrations" className="mt-2 inline-block text-sm text-blue-400 hover:text-blue-300">← All integrations</Link>
      </div>
    );
  }
  const generatedCount = points.filter((p) => p.generated).length;

  return (
    <div data-testid="integration-points" data-integration-id={integration.id}>
      <Link href="/admin/integrations" className="text-xs text-blue-400 hover:text-blue-300">← All integrations</Link>
      <div className="mt-2 mb-3 flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-base font-semibold text-gray-100">{integration.name}</h2>
          <p className="mt-0.5 text-xs text-gray-400">
            {integration.kindLabel}
            {building ? ` · ${building.name}` : ''} · expected {formatCadence(integration.expectedCadenceSeconds)} ·{' '}
            {integration.lastReceivedAt ? (
              <Freshness observedAt={integration.lastReceivedAt} expectedCadenceSeconds={integration.expectedCadenceSeconds} verb="last received" className="!text-xs align-bottom" />
            ) : (
              'nothing received yet'
            )}
          </p>
        </div>
        <StatusPill status={integration.status} />
      </div>

      <NoticeLine notice={notice} onClose={() => setNotice(null)} />
      {error && <p role="alert" className="mb-3 text-sm text-red-300">Could not refresh ({error}). Showing the last answer.</p>}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button type="button" data-testid="integration-test" disabled={busy !== null} onClick={test} className={buttonClass}>
          {busy === 'test' ? 'Testing…' : 'Send test message'}
        </button>
        <button
          type="button"
          data-testid="integration-simulate"
          disabled={busy !== null || integration.storedStatus === 'disabled'}
          onClick={simulate}
          title="Demo only: sends generated uplinks from made-up devices through the real endpoint. They are labelled test data."
          className={testButtonClass}
        >
          <OriginIcon origin="test" detail="demo only" />
          {busy === 'simulate' ? 'Sending…' : 'Simulate device traffic'}
        </button>
        {generatedCount > 0 && (
          <button type="button" data-testid="integration-clear-test" disabled={busy !== null} onClick={clear} className={testButtonClass}>
            Clear test data
          </button>
        )}
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">Points seen</h3>
        <span className="text-xs text-gray-400" data-testid="points-summary">
          {points.length} total · {points.length - unmapped} mapped ·{' '}
          <span className={unmapped > 0 ? 'font-semibold text-amber-200' : ''}>{unmapped} not mapped</span>
        </span>
        <label className="ml-auto flex min-h-[36px] items-center gap-1.5 text-xs text-gray-300">
          <input type="checkbox" checked={onlyUnmapped} onChange={(e) => setOnlyUnmapped(e.target.checked)} />
          Only not mapped
        </label>
      </div>

      {points.length === 0 ? (
        <p data-testid="points-empty" className="rounded-lg border border-dashed border-gray-700 p-6 text-center text-sm text-gray-400">
          Nothing has arrived yet. Point the {integration.kind === 'lorawan-webhook' ? 'network server’s webhook' : 'gateway'} at{' '}
          <span className="break-all font-mono text-gray-300">{integration.ingestPath}</span>, or use “Simulate device traffic” to see how it works.
        </p>
      ) : (
        <ul className="divide-y divide-gray-800 overflow-hidden rounded-lg border border-gray-800 bg-[#111118]">
          {shown.map((p) => {
            const sensor = p.sensorId ? byId.get(p.sensorId) : undefined;
            const open = editing === p.pointKey;
            return (
              <li key={p.pointKey} data-testid="integration-point" data-point-key={p.pointKey} data-mapped={p.sensorId ? 'true' : 'false'} data-generated={p.generated ? 'true' : 'false'} className="p-3">
                <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1 basis-56">
                    <div className="flex items-center gap-1.5 break-all font-mono text-xs text-gray-100">
                      {p.generated ? (
                        <OriginIcon origin="test" detail="this point has received generated device traffic" />
                      ) : (
                        p.lastTime && <OriginIcon origin="real" detail="delivered by the source" />
                      )}
                      {p.pointKey}
                    </div>
                    <div className="mt-0.5 text-[11px] text-gray-500">
                      {p.messageCount} value{p.messageCount === 1 ? '' : 's'} received
                      {p.generated ? ' · test traffic' : ''}
                    </div>
                  </div>
                  <div className="basis-32 text-sm">
                    <div className="font-semibold tabular-nums text-gray-100" data-testid="point-last-value">
                      {p.lastValue === null ? '—' : number(p.lastValue)}
                      {p.lastUnit ? <span className="ml-1 text-xs font-normal text-gray-400">{p.lastUnit}</span> : null}
                    </div>
                    {p.lastTime ? (
                      <Freshness observedAt={p.lastTime} expectedCadenceSeconds={integration.expectedCadenceSeconds} />
                    ) : (
                      <span className="text-[11px] text-gray-500">not seen yet</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 basis-56" data-testid="point-mapping">
                    {p.sensorId ? (
                      <>
                        <div className="break-words text-sm text-gray-100">→ {sensor?.name ?? p.sensorId}</div>
                        <div className="text-[11px] text-gray-500">
                          {sensor ? `${sensor.place} · ${sensor.system}` : p.sensorId} · {describeConversion(p.conversion, p.scale, p.shift)}
                          {p.lastValue !== null ? ` · reads ${number(convertValue(p.lastValue, p.scale, p.shift))} ${p.unit ?? ''}` : ''}
                        </div>
                      </>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-200">
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" className="h-3 w-3" aria-hidden="true">
                          <path d="M8 3.5v5.5M8 12v.01" />
                        </svg>
                        Not mapped — values are kept here, not written to a sensor
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button type="button" data-testid="point-map-button" onClick={() => setEditing(open ? null : p.pointKey)} className={buttonClass} aria-expanded={open}>
                      {open ? 'Close' : p.sensorId ? 'Change' : 'Map to a sensor'}
                    </button>
                    {p.sensorId && (
                      <button type="button" data-testid="point-unmap-button" disabled={busy !== null} onClick={() => unmap(p)} className={buttonClass}>
                        Unmap
                      </button>
                    )}
                  </div>
                </div>
                {open && (
                  <MapEditor
                    point={p}
                    index={index}
                    current={sensor}
                    onSaved={async (text) => {
                      setEditing(null);
                      setNotice({ tone: 'ok', text });
                      await reload();
                    }}
                    save={(body) => api(`${path}/points`, { method: 'PUT', body })}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function MapEditor({
  point, index, current, save, onSaved,
}: {
  point: PointRecord;
  index: SensorEntry[];
  current: SensorEntry | undefined;
  save: (body: unknown) => Promise<unknown>;
  onSaved: (text: string) => void | Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [picked, setChosen] = useState<SensorEntry | null>(null);
  // The current mapping until another sensor is picked (the building may still be loading when the editor opens).
  const chosen = picked ?? current ?? null;
  const [conversion, setConversion] = useState(point.conversion ?? 'none');
  const [scale, setScale] = useState(String(point.scale));
  const [shift, setShift] = useState(String(point.shift));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const results = useMemo(() => searchSensors(index, query), [index, query]);
  const resolved = resolveConversion(conversion, { scale: Number(scale), shift: Number(shift) });
  const preview = point.lastValue !== null ? convertValue(point.lastValue, resolved.scale, resolved.shift) : null;

  const submit = async () => {
    if (!chosen) return;
    setSaving(true);
    setError(null);
    try {
      await save({
        pointKey: point.pointKey,
        sensorId: chosen.id,
        conversion,
        ...(conversion === CUSTOM_CONVERSION ? { scale: Number(scale), shift: Number(shift) } : {}),
      });
      await onSaved(`${point.pointKey} now feeds ${chosen.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="point-map-editor" className="mt-3 rounded-md border border-gray-700 bg-[#0d0d14] p-3">
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">Twin sensor — search by structure, floor, system or name</span>
            <input
              data-testid="point-sensor-search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. aria l16 corridor, garage water, hvac lobby"
              className={inputClass}
            />
          </label>
          {query.trim() && (
            <ul className="mt-1 max-h-56 overflow-y-auto rounded border border-gray-800" data-testid="point-sensor-results">
              {results.length === 0 && <li className="px-2 py-2 text-xs text-gray-500">No sensor matches.</li>}
              {results.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    data-testid="point-sensor-option"
                    data-sensor-id={s.id}
                    aria-pressed={chosen?.id === s.id}
                    onClick={() => setChosen(s)}
                    className={`block min-h-[44px] w-full px-2 py-1.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${chosen?.id === s.id ? 'bg-blue-500/15' : 'hover:bg-white/5'}`}
                  >
                    <span className="block text-sm text-gray-100">{s.name}</span>
                    <span className="block text-[11px] text-gray-500">{s.place} · {s.system} · {s.unit}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-gray-300" data-testid="point-sensor-chosen">
            {chosen ? <>Feeds: <span className="font-medium text-white">{chosen.name}</span> <span className="text-gray-500">({chosen.place} · {chosen.unit})</span></> : 'No sensor chosen yet.'}
          </p>
        </div>
        <div>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">Unit conversion</span>
            <select data-testid="point-conversion" value={conversion} onChange={(e) => setConversion(e.target.value)} className={inputClass}>
              {CONVERSIONS.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
              <option value={CUSTOM_CONVERSION}>Custom: value × scale + shift</option>
            </select>
          </label>
          {conversion === CUSTOM_CONVERSION && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">Scale</span>
                <input type="number" step="any" value={scale} onChange={(e) => setScale(e.target.value)} className={inputClass} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">Shift</span>
                <input type="number" step="any" value={shift} onChange={(e) => setShift(e.target.value)} className={inputClass} />
              </label>
            </div>
          )}
          <p className="mt-2 text-xs text-gray-300" data-testid="point-conversion-preview">
            {point.lastValue === null || preview === null
              ? 'No value seen yet to preview.'
              : `Newest value ${number(point.lastValue)}${point.lastUnit ? ` ${point.lastUnit}` : ''} → ${number(preview)}${chosen ? ` ${chosen.unit}` : ''}`}
          </p>
          {point.lastValue !== null && <p className="mt-1 text-[11px] text-gray-500">The newest value is written to the sensor as soon as the point is mapped.</p>}
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">Could not map it: {error}</p>}
      <div className="mt-3">
        <button type="button" data-testid="point-map-save" disabled={!chosen || saving} onClick={submit} className={primaryButtonClass}>
          {saving ? 'Saving…' : 'Save mapping'}
        </button>
      </div>
    </div>
  );
}
