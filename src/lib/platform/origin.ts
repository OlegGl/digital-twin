/**
 * Where a value comes from. Wider than the on-screen mark in
 * `src/components/DataOrigin.tsx` (which is 'real' | 'test'):
 *  - real:       read or published by a real-world source (a meter, a utility's tariff sheet);
 *  - configured: typed in by an administrator of this tenant;
 *  - generated:  made up for the demo — shown with the violet flask.
 */
import { z } from 'zod';

export const VALUE_ORIGINS = ['real', 'configured', 'generated'] as const;
export const ValueOriginSchema = z.enum(VALUE_ORIGINS);
export type ValueOrigin = z.infer<typeof ValueOriginSchema>;

/**
 * The on-screen mark for an origin: green plug ('real'), violet flask ('test'),
 * or none for a value an administrator configured.
 */
export function originMark(origin: ValueOrigin): 'real' | 'test' | null {
  if (origin === 'real') return 'real';
  if (origin === 'generated') return 'test';
  return null;
}
