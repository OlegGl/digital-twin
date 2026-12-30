'use client';

import { Html } from '@react-three/drei';
import type { GroupState } from '@/components/monitoring/HealthOverview';
import { TONE_HEX, healthTone, type SceneStructure } from './sceneNav';

/**
 * A structure's world marker: its name, its health at a glance, and the way
 * into it. Clicking focuses the structure; clicking the focused one steps back
 * out to the site.
 */
export default function StructureMarker({
  entry,
  health,
  focused,
  dimmed,
  shortcut,
  onSelect,
}: {
  entry: SceneStructure;
  health: GroupState;
  focused: boolean;
  /** Another structure is focused: stay reachable, but step back visually. */
  dimmed: boolean;
  /** Number key that focuses this structure. */
  shortcut?: number;
  onSelect: (structureId: string) => void;
}) {
  const tone = healthTone(health);
  const hex = TONE_HEX[tone];
  const urgent = tone === 'critical' || tone === 'warning';
  const count = health.active + health.silenced || health.open;
  const state =
    tone === 'unknown'
      ? 'status unknown'
      : tone === 'ok'
        ? 'normal'
        : health.label.toLowerCase();

  return (
    <Html position={entry.marker} center zIndexRange={[12, 0]}>
      <button
        type="button"
        data-testid="structure-marker"
        data-structure-id={entry.structure.id}
        data-status={health.status}
        data-focused={focused ? 'true' : 'false'}
        aria-pressed={focused}
        aria-label={`${entry.structure.name}: ${state}. ${focused ? 'Back to the whole site' : 'Focus this structure'}`}
        title={`${entry.structure.name} — ${state}${shortcut ? ` · key ${shortcut}` : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(entry.structure.id);
        }}
        className={`group flex items-center gap-1.5 whitespace-nowrap rounded-full border py-0.5 pl-1.5 pr-2 text-[10px] font-medium shadow-lg backdrop-blur-sm transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
          focused
            ? 'border-blue-400 bg-blue-600/30 text-white'
            : urgent
              ? 'border-gray-500 bg-[#111118]/95 text-white hover:border-gray-300'
              : 'border-gray-700 bg-[#111118]/85 text-gray-100 hover:border-gray-400 hover:bg-[#1a1a28]'
        } ${dimmed && !urgent ? 'opacity-55 hover:opacity-100' : ''}`}
      >
        <span className="relative flex h-2.5 w-2.5 flex-shrink-0 items-center justify-center" aria-hidden="true">
          {tone === 'critical' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ backgroundColor: hex }} />}
          <span className={`relative inline-flex h-2 w-2 ${tone === 'critical' ? 'rotate-45 rounded-[1px]' : tone === 'warning' ? 'rounded-[1px]' : 'rounded-full'}`} style={{ backgroundColor: hex }} />
        </span>
        <span>{entry.shortName}</span>
        {count > 0 && (
          <span
            className="rounded-full px-1 text-[9px] font-bold leading-[14px] tabular-nums text-[#0a0a0f]"
            style={{ backgroundColor: hex }}
            aria-hidden="true"
          >
            {count}
          </span>
        )}
        {focused && <span className="text-[11px] leading-none text-blue-200" aria-hidden="true">×</span>}
      </button>
    </Html>
  );
}
