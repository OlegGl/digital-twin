/**
 * Unit conversions applied when an incoming point is mapped to a twin sensor:
 * `sensor value = raw × scale + shift`. Pure.
 */

export interface Conversion {
  id: string;
  label: string;
  scale: number;
  shift: number;
}

export const CONVERSIONS: readonly Conversion[] = [
  { id: 'none', label: 'No conversion', scale: 1, shift: 0 },
  { id: 'c-to-f', label: '°C → °F', scale: 1.8, shift: 32 },
  { id: 'f-to-c', label: '°F → °C', scale: 5 / 9, shift: (-32 * 5) / 9 },
  { id: 'kpa-to-psi', label: 'kPa → psi', scale: 0.1450377, shift: 0 },
  { id: 'bar-to-psi', label: 'bar → psi', scale: 14.50377, shift: 0 },
  { id: 'lpm-to-gpm', label: 'L/min → GPM', scale: 0.2641721, shift: 0 },
  { id: 'm3h-to-gpm', label: 'm³/h → GPM', scale: 4.402868, shift: 0 },
  { id: 'w-to-kw', label: 'W → kW', scale: 0.001, shift: 0 },
  { id: 'fraction-to-percent', label: '0–1 → %', scale: 100, shift: 0 },
];

export const CUSTOM_CONVERSION = 'custom';

export function conversionById(id: string | null | undefined): Conversion | null {
  return CONVERSIONS.find((c) => c.id === id) ?? null;
}

/** The scale and shift to store for a chosen conversion (custom values pass through). */
export function resolveConversion(
  id: string | null | undefined,
  custom?: { scale?: number | null; shift?: number | null },
): { conversion: string; scale: number; shift: number } {
  const preset = conversionById(id);
  if (preset) return { conversion: preset.id, scale: preset.scale, shift: preset.shift };
  if (id === CUSTOM_CONVERSION) {
    const scale = Number.isFinite(custom?.scale) ? (custom!.scale as number) : 1;
    const shift = Number.isFinite(custom?.shift) ? (custom!.shift as number) : 0;
    return { conversion: CUSTOM_CONVERSION, scale, shift };
  }
  return { conversion: 'none', scale: 1, shift: 0 };
}

/** Applies a mapping's conversion; rounded to 6 decimals so 21.5 °C is 70.7 °F, not 70.70000000000002. */
export function convertValue(raw: number, scale: number, shift: number): number {
  return Math.round((raw * scale + shift) * 1e6) / 1e6;
}

export function describeConversion(conversion: string | null | undefined, scale: number, shift: number): string {
  const preset = conversionById(conversion);
  if (preset) return preset.label;
  const sign = shift < 0 ? '−' : '+';
  return `× ${scale}${shift ? ` ${sign} ${Math.abs(shift)}` : ''}`;
}
