'use client';

/**
 * "View in 3D": the one-click way from a fault, anywhere in the app, into the
 * 3D view focused on it. `corner` is a small icon link that sits over the
 * corner of a card which is itself a link (a link cannot be nested in a link).
 */
import Link from 'next/link';
import { focusHref, type FocusSubject } from '@/lib/faultFocus';

function Cube({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 7.5l-9-5.25L3 7.5m18 0l-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9" />
    </svg>
  );
}

interface Props {
  subject: FocusSubject;
  variant?: 'button' | 'corner' | 'text';
  label?: string;
  className?: string;
  testId?: string;
}

export default function FaultFocusLink({ subject, variant = 'button', label, className = '', testId = 'view-fault-3d' }: Props) {
  const text = label ?? (subject.kind === 'warning' ? 'View warning in 3D' : 'View fault in 3D');
  const hint = 'Open the 3D view focused on this problem: only what is relevant to it is shown';
  if (variant === 'corner') {
    return (
      <Link
        href={focusHref(subject)}
        data-testid={testId}
        aria-label={text}
        title={hint}
        className={`absolute bottom-1.5 right-1.5 z-[1] flex h-8 w-8 items-center justify-center rounded-md border border-gray-700 bg-[#0d0d14] text-blue-300 hover:border-blue-500/60 hover:bg-blue-500/10 hover:text-blue-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${className}`}
      >
        <Cube className="h-4 w-4" />
      </Link>
    );
  }
  if (variant === 'text') {
    return (
      <Link href={focusHref(subject)} data-testid={testId} title={hint} className={`text-xs text-blue-400 hover:text-blue-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${className}`}>
        {text} →
      </Link>
    );
  }
  return (
    <Link
      href={focusHref(subject)}
      data-testid={testId}
      title={hint}
      className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-md border border-blue-500/60 bg-blue-500/10 px-3.5 text-sm font-medium text-blue-100 transition-colors hover:bg-blue-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${className}`}
    >
      <Cube className="h-4 w-4" />
      {text}
    </Link>
  );
}
