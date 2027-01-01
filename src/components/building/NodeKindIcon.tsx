import type { ReactNode } from 'react';
import type { MEPNodeType } from '@/types';

/** What each kind of equipment is called in the scene key. */
export const NODE_KIND_LABELS: Record<MEPNodeType, string> = {
  source: 'Source',
  equipment: 'Equipment',
  panel: 'Panel',
  meter: 'Meter',
  valve: 'Valve',
  terminal: 'Terminal',
  junction: 'Junction',
  riser: 'Riser',
};

/**
 * The 2D counterpart of each equipment kind's 3D model (see nodeModels.ts), for
 * the scene key. Drawn in `currentColor` on a 16 × 16 grid.
 */
const GLYPHS: Record<MEPNodeType, ReactNode> = {
  // Tank on two saddles, outlet on top.
  source: (
    <>
      <rect x="0.8" y="4.6" width="14.4" height="7" rx="3.5" />
      <rect x="7.1" y="1.6" width="1.8" height="3.4" />
      <rect x="5.8" y="0.8" width="4.4" height="1.4" rx="0.4" />
      <rect x="3.4" y="11.2" width="1.8" height="3.6" />
      <rect x="10.8" y="11.2" width="1.8" height="3.6" />
    </>
  ),
  // Housing with a motor beside it, on a skid.
  equipment: (
    <>
      <rect x="1" y="3.4" width="7" height="8" rx="0.6" />
      <rect x="9" y="6" width="5.4" height="5" rx="1.2" />
      <rect x="0.6" y="12.4" width="14.8" height="1.8" rx="0.4" />
    </>
  ),
  // Cabinet with a door and a handle.
  panel: (
    <>
      <path fillRule="evenodd" d="M3 0.8h10v14.4H3zM4.6 2.4v11.2h6.8V2.4z" />
      <rect x="9.2" y="6.6" width="1.2" height="3.2" />
      <circle cx="6.4" cy="4.4" r="0.9" />
    </>
  ),
  // Dial with a needle, on a pipe.
  meter: (
    <>
      <circle cx="8" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7.4 6.4 10 3l0.9 0.7-2.5 3.4z" />
      <rect x="7.2" y="10.8" width="1.6" height="2" />
      <rect x="0.8" y="12.6" width="14.4" height="2.2" rx="0.5" />
    </>
  ),
  // Two triangles meeting at the seat, handwheel on a stem.
  valve: (
    <>
      <path d="M1.4 6.4 8 10.4 1.4 14.4zM14.6 6.4 8 10.4l6.6 4z" />
      <rect x="7.3" y="3.4" width="1.4" height="6.4" />
      <rect x="4" y="1.6" width="8" height="1.9" rx="0.9" />
    </>
  ),
  // Tee fitting.
  junction: (
    <>
      <rect x="0.8" y="8.4" width="14.4" height="4.4" rx="0.6" />
      <rect x="5.8" y="2" width="4.4" height="7" />
      <rect x="4.8" y="1.2" width="6.4" height="1.6" rx="0.4" />
    </>
  ),
  // Vertical pipe ending in an up arrow.
  riser: (
    <>
      <path d="M8 0.6 12 5.4H4z" />
      <rect x="6.6" y="5" width="2.8" height="10.2" />
      <rect x="5" y="8" width="6" height="1.4" />
      <rect x="5" y="12.4" width="6" height="1.4" />
    </>
  ),
  // Outlet stepping out from a stub.
  terminal: (
    <>
      <rect x="7" y="1" width="2" height="4.4" />
      <rect x="5" y="5" width="6" height="2.4" />
      <rect x="3" y="8" width="10" height="2.4" />
      <rect x="0.8" y="11" width="14.4" height="2.4" />
    </>
  ),
};

export default function NodeKindIcon({ kind, className }: { kind: MEPNodeType; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      {GLYPHS[kind]}
    </svg>
  );
}
