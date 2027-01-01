import type { ReactNode } from 'react';
import { SensorType } from '@/types';

/**
 * The 2D counterpart of each sensor type's 3D model (see sensorModels.ts), for
 * the scene key. Drawn in `currentColor` on a 16 × 16 grid.
 */
const GLYPHS: Record<SensorType, ReactNode> = {
  // Fan unit: housing ring, four blades, plinth.
  [SensorType.HVAC]: (
    <>
      <circle cx="8" cy="7" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M8 7 5.6 3.9h2.6zM8 7l3.1-2.4v2.6zM8 7l2.4 3.1H7.8zM8 7 4.9 9.4V6.8z" />
      <rect x="3" y="13.4" width="10" height="1.8" rx="0.4" />
    </>
  ),
  // Lightning bolt.
  [SensorType.ELECTRICAL]: <path d="M9.4 0.8 3.6 9h3.6L5.6 15.2 12.4 6.6H8.8l2.6-5.8z" />,
  // Ceiling smoke detector: base plate with a dome below.
  [SensorType.FIRE]: (
    <>
      <rect x="1.2" y="3.4" width="13.6" height="2.8" rx="0.8" />
      <path d="M3 7.4h10a5 4.6 0 0 1-10 0z" />
      <circle cx="8" cy="13.6" r="1" />
    </>
  ),
  // Drop.
  [SensorType.WATER]: <path d="M8 1C8 1 3.2 6.9 3.2 10.3a4.8 4.8 0 0 0 9.6 0C12.8 6.9 8 1 8 1z" />,
  // Car between guide rails, arrows above and below.
  [SensorType.ELEVATOR]: (
    <>
      <rect x="4.4" y="4.6" width="7.2" height="6.8" rx="0.6" />
      <path d="M8 0.6 10.4 3.6H5.6zM8 15.4 5.6 12.4h4.8z" />
      <rect x="1.4" y="0.8" width="1.2" height="14.4" />
      <rect x="13.4" y="0.8" width="1.2" height="14.4" />
    </>
  ),
  // Bullet camera on a bracket.
  [SensorType.SECURITY]: (
    <>
      <path d="M1.2 4.4 11 2.6l1 5-9.8 1.8z" />
      <path d="M12.2 3.6 15 3.1l0.6 3-2.8 0.5z" />
      <rect x="5" y="9" width="1.4" height="4" />
      <rect x="2.6" y="12.8" width="6.2" height="1.8" rx="0.4" />
    </>
  ),
  // Bulb: globe, neck, screw base.
  [SensorType.LIGHTING]: (
    <>
      <path d="M8 0.8a5 5 0 0 0-3 9v1.4h6V9.8a5 5 0 0 0-3-9z" />
      <rect x="5.6" y="12" width="4.8" height="1.3" rx="0.4" />
      <rect x="6.2" y="13.9" width="3.6" height="1.3" rx="0.4" />
    </>
  ),
  // Cylinder with a valve handwheel.
  [SensorType.GAS]: (
    <>
      <path d="M4 7.6a4 2.6 0 0 1 8 0v6.6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
      <rect x="7.2" y="2.4" width="1.6" height="3" />
      <rect x="4.6" y="1" width="6.8" height="1.6" rx="0.8" />
    </>
  ),
};

export default function SensorTypeIcon({ type, className }: { type: SensorType; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" data-sensor-icon={type} className={className}>
      {GLYPHS[type]}
    </svg>
  );
}
