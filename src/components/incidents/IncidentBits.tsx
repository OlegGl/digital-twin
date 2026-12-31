'use client';

import type { MouseEvent, ReactNode } from 'react';
import Link from 'next/link';
import { OriginIcon } from '@/components/DataOrigin';
import { SeverityIcon } from '@/components/monitoring/AlertBits';
import { SEVERITY_META, formatAgo, formatClock, formatDateTime } from '@/components/monitoring/format';
import { incidentHref } from '@/lib/incidents/client';
import { ORDER_STATUS_LABEL, STATUS_LABEL } from '@/lib/incidents/text';
import type { IncidentVerification, IncidentView, WorkOrderSummary } from '@/lib/incidents/types';
import { formatMoney, type IncidentStatus, type WorkOrderStatus } from '@/lib/platform';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The violet flask: this comes from a simulated fault or from the stand-in maintenance system. */
export function TestMark({ detail, className = '' }: { detail: string; className?: string }) {
  return <OriginIcon origin="test" detail={detail} className={className} />;
}

type Tone = 'attention' | 'working' | 'done' | 'quiet' | 'bad';
const TONE: Record<Tone, string> = {
  attention: 'bg-amber-500/15 text-amber-200',
  working: 'bg-blue-500/15 text-blue-200',
  done: 'bg-green-500/15 text-green-300',
  quiet: 'bg-white/5 text-gray-400',
  bad: 'bg-red-500/15 text-red-300',
};

function Glyph({ tone }: { tone: Tone }) {
  const common = { className: 'h-3 w-3 flex-none', viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (tone === 'done') return <svg {...common}><path d="M2 6.5 4.8 9 10 3" /></svg>;
  if (tone === 'working') return <svg {...common}><path d="M6 1.5v2.2M6 8.3v2.2M1.5 6h2.2M8.3 6h2.2" /><circle cx="6" cy="6" r="1.4" /></svg>;
  if (tone === 'quiet') return <svg {...common}><path d="M3 6h6" /></svg>;
  if (tone === 'bad') return <svg {...common}><path d="M3 3l6 6M9 3l-6 6" /></svg>;
  return <svg {...common}><path d="M6 2.2v4.3M6 9.1v.2" /></svg>;
}

function Chip({ tone, children, ...rest }: { tone: Tone; children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return (
    <span {...rest} className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium ${TONE[tone]}`}>
      <Glyph tone={tone} />
      {children}
    </span>
  );
}

const INCIDENT_TONE: Record<IncidentStatus, Tone> = { open: 'attention', investigating: 'working', dispatched: 'working', in_progress: 'working', resolved: 'done', closed: 'quiet' };
const ORDER_TONE: Record<WorkOrderStatus, Tone> = { requested: 'attention', assigned: 'working', in_progress: 'working', on_hold: 'attention', completed: 'done', cancelled: 'quiet' };

export function IncidentStatusChip({ status }: { status: IncidentStatus }) {
  return <Chip tone={INCIDENT_TONE[status]} data-testid="incident-status" data-status={status}>{STATUS_LABEL[status]}</Chip>;
}

export function OrderStatusChip({ status, large = false }: { status: WorkOrderStatus; large?: boolean }) {
  return (
    <span data-testid="workorder-status" data-status={status} className={large ? 'text-base [&>span]:px-2.5 [&>span]:py-1 [&>span]:text-sm' : ''}>
      <Chip tone={ORDER_TONE[status]}>{ORDER_STATUS_LABEL[status]}</Chip>
    </span>
  );
}

const VERIFY_TONE: Record<IncidentVerification['state'], Tone> = { verifying: 'working', 'still-out-of-limits': 'bad', verified: 'done', 'readings-normal': 'done' };

/** "Fixed — verifying" / "Still out of limits after the fix" / "Fixed — verified by readings at 3:42 PM". */
export function VerificationLine({ verification, block = false }: { verification: IncidentVerification; block?: boolean }) {
  const text = verification.state === 'verified' ? `${verification.text} at ${formatClock(verification.at)}` : verification.text;
  if (!block) return <Chip tone={VERIFY_TONE[verification.state]} data-testid="incident-verification" data-state={verification.state}>{text}</Chip>;
  const tone = VERIFY_TONE[verification.state];
  const box = tone === 'bad' ? 'border-red-500/50 bg-red-500/10 text-red-200' : tone === 'done' ? 'border-green-500/40 bg-green-500/10 text-green-200' : 'border-blue-500/40 bg-blue-500/10 text-blue-100';
  return (
    <p data-testid="incident-verification" data-state={verification.state} role="status" className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium ${box}`}>
      <Glyph tone={tone} />
      {text}
    </p>
  );
}

/** "Demo technician · due 3:45 PM" with the flask when the maintenance system is the stand-in. */
export function WorkOrderLine({ order }: { order: WorkOrderSummary }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-300">
      <OrderStatusChip status={order.status} />
      {order.assignee && <span data-testid="incident-assignee">{order.assignee.name}</span>}
      {order.eta && order.status !== 'completed' && (
        <span data-testid="incident-eta" title={new Date(order.eta).toLocaleString()} className="text-gray-400">
          fix expected {formatDateTime(order.eta)}
        </span>
      )}
      {order.test && <TestMark detail={`work order in ${order.systemLabel}, the stand-in maintenance system`} />}
    </span>
  );
}

export function describeScope(incident: Pick<IncidentView, 'alertCount' | 'systemTypes' | 'affectedStructures' | 'kind'>): string {
  const where = incident.affectedStructures.map((s) => s.name).join(', ');
  if (incident.kind === 'proactive' && incident.alertCount === 0) return ['Early warning — no alarm yet', where].filter(Boolean).join(' · ');
  return [`${plural(incident.alertCount, 'alarm')} across ${plural(incident.systemTypes.length, 'system')}`, where].filter(Boolean).join(' · ');
}

interface CardProps {
  incident: IncidentView;
  now: number;
  selected?: boolean;
  onSelect?: (incident: IncidentView) => void;
  showMoney?: boolean;
}

/** One incident in a list — on the alerts page and on the dashboard. */
export function IncidentCard({ incident, now, selected = false, onSelect, showMoney = false }: CardProps) {
  const m = SEVERITY_META[incident.severity];
  const done = incident.status === 'resolved' || incident.status === 'closed';
  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onSelect || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onSelect(incident);
  };
  return (
    <Link
      href={incidentHref(incident.id)}
      onClick={handleClick}
      data-testid="incident"
      data-incident-id={incident.id}
      data-status={incident.status}
      data-severity={incident.severity}
      data-kind={incident.kind}
      aria-current={selected ? 'true' : undefined}
      className={`relative block rounded-lg border py-2.5 pl-4 pr-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
        selected ? 'border-blue-500/70 bg-blue-500/10' : 'border-gray-800 bg-[#111118] hover:border-gray-600 hover:bg-[#16161f]'
      } ${done ? 'opacity-75' : ''}`}
    >
      <span className={`absolute inset-y-0 left-0 w-1 rounded-l-lg ${done ? 'bg-gray-600' : m.bar}`} aria-hidden="true" />
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide ${m.text}`}>
          <SeverityIcon severity={incident.severity} className="h-3.5 w-3.5" />
          {m.label}
        </span>
        <IncidentStatusChip status={incident.status} />
        {incident.simulated && <TestMark detail="incident raised by a simulated fault" />}
      </span>
      <span className="mt-1 block text-sm font-medium leading-snug text-white">{incident.title}</span>
      {incident.probableCause && incident.alertCount > 1 && (
        <span className="mt-0.5 block truncate text-xs text-gray-300" title={incident.probableCause.reason}>
          Probable cause: {incident.probableCause.equipmentName ?? incident.probableCause.sensorName}
        </span>
      )}
      <span className="mt-0.5 block text-xs text-gray-400">{describeScope(incident)}</span>
      {incident.workOrder && <span className="mt-1.5 block"><WorkOrderLine order={incident.workOrder} /></span>}
      {incident.verification && <span className="mt-1.5 block"><VerificationLine verification={incident.verification} /></span>}
      <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-gray-500">
        <span title={new Date(incident.openedAt).toLocaleString()}>Opened {formatAgo(incident.openedAt, now) || formatClock(incident.openedAt)}</span>
        {showMoney && incident.costEstimate && <span data-testid="incident-cost" className="text-gray-300">Estimated cost {formatMoney(incident.costEstimate)}</span>}
      </span>
    </Link>
  );
}
