'use client';

import { useState, type FormEvent } from 'react';
import { dispatchIncident, useTechnicians } from '@/lib/incidents/client';
import { PRIORITY_LABEL } from '@/lib/incidents/text';
import type { IncidentDetailView } from '@/lib/incidents/types';
import { connectorInfo, DEFAULT_MAINTENANCE_SYSTEM } from '@/lib/maintenance/registry';
import { WORK_ORDER_PRIORITIES, type WorkOrderPriority } from '@/lib/platform';
import { TestMark } from './IncidentBits';

const field = 'w-full rounded-md border border-gray-700 bg-[#0a0a0f] px-3 py-2 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-500 focus:outline-none';

/** Sends the incident to the maintenance system as a work order. Prefilled from the incident; everything can be edited. */
export default function DispatchForm({ incident, onDone }: { incident: IncidentDetailView; onDone: () => Promise<void> | void }) {
  const system = connectorInfo(DEFAULT_MAINTENANCE_SYSTEM);
  const people = useTechnicians(true);
  const technicians = people.data?.technicians ?? [];
  const draft = incident.dispatchDraft;
  const [title, setTitle] = useState(draft.title);
  const [description, setDescription] = useState(draft.description);
  const [priority, setPriority] = useState<WorkOrderPriority>(draft.priority);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const assignee = picked || technicians[0]?.id || '';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!assignee || !title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await dispatchIncident(incident.id, { title: title.trim(), description, priority, assigneeUserId: assignee });
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The work order was not sent');
      setBusy(false);
    }
  };

  return (
    <form data-testid="incident-dispatch" onSubmit={submit} className="space-y-3 rounded-lg border border-gray-800 bg-[#111118] p-4">
      <div>
        <h3 className="text-sm font-semibold text-white">Dispatch a work order</h3>
        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
          Goes to {system.label}
          {system.test && (
            <>
              <TestMark detail={`${system.label} stands in for your real maintenance system`} />
              <span>— a stand-in for your real maintenance system (test data).</span>
            </>
          )}
        </p>
      </div>
      <label className="block text-xs font-medium text-gray-400">
        Title
        <input data-testid="dispatch-title" className={`${field} mt-1`} value={title} maxLength={200} required onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="block text-xs font-medium text-gray-400">
        What the technician needs to know
        <textarea data-testid="dispatch-description" className={`${field} mt-1 min-h-[9rem] font-mono text-xs leading-relaxed`} value={description} maxLength={6000} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-xs font-medium text-gray-400">
          Priority <span className="font-normal text-gray-600">(from the severity)</span>
          <select data-testid="dispatch-priority" className={`${field} mt-1`} value={priority} onChange={(e) => setPriority(e.target.value as WorkOrderPriority)}>
            {WORK_ORDER_PRIORITIES.map((p) => (
              <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>
            ))}
          </select>
        </label>
        <label className="block text-xs font-medium text-gray-400">
          Technician
          <select data-testid="dispatch-assignee" className={`${field} mt-1`} value={assignee} onChange={(e) => setPicked(e.target.value)} disabled={technicians.length === 0}>
            {technicians.length === 0 && <option value="">{people.loading ? 'Loading…' : 'No technicians in this organisation'}</option>}
            {technicians.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </label>
      </div>
      {draft.location && <p className="text-xs text-gray-500">Where: {draft.location}</p>}
      {(error || people.error) && <p role="alert" className="text-sm text-red-300">{error ?? people.error}</p>}
      <button
        type="submit"
        data-testid="dispatch-submit"
        disabled={busy || !assignee || !title.trim()}
        className="inline-flex min-h-[40px] items-center rounded-md bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
      >
        {busy ? 'Sending…' : 'Send work order'}
      </button>
    </form>
  );
}
