'use client';

/** Bits shared by the Integrations list and the per-integration points screen. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { IntegrationStatus } from '@/lib/platform';
import type { IntegrationView } from '@/lib/integrations/registry';

export type { IntegrationView };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** One call to the integrations API; throws `ApiError` with the server's message. */
export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
    ...(init?.body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) } : {}),
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* no body */
  }
  if (!res.ok) {
    const message = (payload as { error?: string } | null)?.error ?? `The server answered ${res.status}`;
    throw new ApiError(message, res.status);
  }
  return payload as T;
}

/** Loads `path` now and every `everyMs` while the tab is visible. */
export function usePolled<T>(path: string | null, everyMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    try {
      const next = await api<T>(path);
      if (mine !== seq.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void reload();
    }, everyMs);
    return () => clearInterval(timer);
  }, [reload, everyMs]);

  return { data, error, loading, reload };
}

const STATUS: Record<IntegrationStatus, { label: string; tone: string; icon: 'check' | 'clock' | 'cross' | 'pause' | 'dots' }> = {
  ok: { label: 'Delivering', tone: 'border-green-500/40 bg-green-500/10 text-green-300', icon: 'check' },
  degraded: { label: 'Late', tone: 'border-amber-500/50 bg-amber-500/10 text-amber-200', icon: 'clock' },
  error: { label: 'Error', tone: 'border-red-500/50 bg-red-500/10 text-red-200', icon: 'cross' },
  disabled: { label: 'Disabled', tone: 'border-gray-600 bg-white/5 text-gray-300', icon: 'pause' },
  pending: { label: 'Waiting for first data', tone: 'border-gray-600 bg-white/5 text-gray-300', icon: 'dots' },
};

function StatusGlyph({ icon }: { icon: (typeof STATUS)[IntegrationStatus]['icon'] }) {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, className: 'h-3 w-3 flex-shrink-0', 'aria-hidden': true };
  if (icon === 'check') return <svg {...common}><path d="M3 8.5l3.2 3.2L13 4.8" /></svg>;
  if (icon === 'clock') return <svg {...common}><circle cx="8" cy="8" r="6" /><path d="M8 4.8V8l2.2 1.5" /></svg>;
  if (icon === 'cross') return <svg {...common}><path d="M4 4l8 8M12 4l-8 8" /></svg>;
  if (icon === 'pause') return <svg {...common}><path d="M5.5 3.5v9M10.5 3.5v9" /></svg>;
  return <svg {...common}><path d="M3.5 8h.01M8 8h.01M12.5 8h.01" /></svg>;
}

/** Icon + words; colour only reinforces. */
export function StatusPill({ status }: { status: IntegrationStatus }) {
  const s = STATUS[status];
  return (
    <span data-testid="integration-status" data-status={status} className={`inline-flex flex-shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${s.tone}`}>
      <StatusGlyph icon={s.icon} />
      {s.label}
    </span>
  );
}

export const DIRECTION_LABEL: Record<string, string> = {
  push: 'Receives data — the source posts to the twin',
  poll: 'Reads data — the twin asks the source',
  outbound: 'Sends data — the twin writes to this system',
  unknown: 'Managed elsewhere',
};

export const buttonClass =
  'inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-200 transition-colors hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50';
export const primaryButtonClass =
  'inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 disabled:cursor-not-allowed disabled:opacity-50';
/** Violet is reserved for generated test data — the demo traffic controls are the only buttons that use it. */
export const testButtonClass =
  'inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded border border-violet-500/60 bg-violet-500/10 px-2.5 py-1 text-xs text-violet-200 transition-colors hover:bg-violet-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 disabled:cursor-not-allowed disabled:opacity-50';
export const inputClass =
  'w-full rounded border border-gray-700 bg-[#0d0d14] px-2 py-1.5 text-sm text-gray-100 placeholder:text-gray-600 focus:border-blue-500 focus:outline-none';

export interface Notice {
  tone: 'ok' | 'error' | 'test';
  text: string;
}

export function NoticeLine({ notice, onClose }: { notice: Notice | null; onClose: () => void }) {
  if (!notice) return null;
  const tone =
    notice.tone === 'error'
      ? 'border-red-500/50 bg-red-500/10 text-red-100'
      : notice.tone === 'test'
        ? 'border-violet-500/50 bg-violet-500/10 text-violet-100'
        : 'border-gray-700 bg-white/5 text-gray-200';
  return (
    <div data-testid="integration-result" data-tone={notice.tone} role="status" className={`mb-3 flex items-start gap-2 rounded border px-3 py-2 text-sm ${tone}`}>
      <span className="min-w-0 flex-1 break-words">{notice.tone === 'error' ? `Could not do that: ${notice.text}` : notice.text}</span>
      <button type="button" onClick={onClose} aria-label="Dismiss" className="flex-shrink-0 rounded px-1 text-gray-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
        ✕
      </button>
    </div>
  );
}

/** The inbound token, shown once: after this panel is closed it cannot be seen again — only replaced. */
export function TokenPanel({
  name, token, ingestPath, kind, onDone,
}: {
  name: string;
  token: string;
  ingestPath: string | null;
  kind: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const url = ingestPath ? `${origin}${ingestPath}` : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div data-testid="integration-token" className="mb-4 rounded-lg border border-blue-500/50 bg-blue-500/10 p-4">
      <h3 className="text-sm font-semibold text-white">Inbound token for “{name}” — shown only once</h3>
      <p className="mt-1 text-xs text-gray-300">
        Copy it now and put it in the {kind === 'lorawan-webhook' ? 'network server’s webhook' : 'gateway’s'} settings. The twin keeps only a
        fingerprint of it, so it cannot be shown again; if it is lost, rotate the token.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code data-testid="integration-token-value" className="min-w-0 flex-1 break-all rounded bg-[#0d0d14] px-2 py-1.5 font-mono text-xs text-gray-100">{token}</code>
        <button type="button" onClick={copy} className={buttonClass}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      {url && (
        <dl className="mt-3 space-y-1 text-xs text-gray-300">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-gray-500">Post to</dt>
            <dd className="min-w-0 break-all font-mono text-gray-200">{url}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-gray-500">With the header</dt>
            <dd className="min-w-0 break-all font-mono text-gray-200">Authorization: Bearer &lt;token&gt;</dd>
          </div>
        </dl>
      )}
      <button type="button" data-testid="integration-token-dismiss" onClick={onDone} className={`${primaryButtonClass} mt-3`}>
        I have copied it
      </button>
    </div>
  );
}
