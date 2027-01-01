'use client';

import { useState, useEffect, type ReactNode } from 'react';
import { OriginLegend } from '@/components/DataOrigin';
import { SensorType, SENSOR_COLORS, SENSOR_LABELS } from '@/types';
import SensorTypeIcon from './SensorTypeIcon';
import NodeKindIcon, { NODE_KIND_LABELS } from './NodeKindIcon';
import { NODE_KINDS } from './nodeModels';

const allTypes = Object.values(SensorType);
const mepTypes: SensorType[] = [SensorType.ELECTRICAL, SensorType.HVAC, SensorType.WATER, SensorType.GAS];

interface Props {
  wireframeMode?: boolean;
  visibleSystems?: Set<SensorType>;
  onToggleSystem?: (type: SensorType) => void;
  /** Replaces the default one-line hint (e.g. when no ordinary points are drawn yet). */
  hint?: string;
  /** Real conditions at the site, shown under the systems. */
  site?: ReactNode;
}

export default function Legend({ wireframeMode, visibleSystems, onToggleSystem, hint, site }: Props) {
  const types = wireframeMode ? mepTypes : allTypes;
  const [collapsed, setCollapsed] = useState(false);

  // Start collapsed on mobile
  useEffect(() => {
    setCollapsed(window.innerWidth < 640);
  }, []);

  return (
    <div data-hud="legend" className="absolute bottom-4 left-4 z-20 bg-[#111118]/90 backdrop-blur-sm border border-gray-800 rounded-lg">
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center justify-between w-full px-3 py-2 min-h-[44px] sm:min-h-0 sm:py-0 sm:pointer-events-none"
      >
        <div className="text-[10px] uppercase tracking-wider text-gray-500 font-medium">
          {wireframeMode ? 'MEP Systems' : 'Systems'}
        </div>
        <svg
          className={`w-3 h-3 text-gray-500 sm:hidden transition-transform ${collapsed ? '' : 'rotate-180'}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      <div className={`${collapsed ? 'hidden' : 'block'} sm:block px-3 pb-3`}>
        <div className="text-[9px] text-gray-600 mb-2">
          {hint ?? (wireframeMode ? 'Click to toggle visibility' : 'Click to show or hide a system’s points')}
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
          {types.map((t) => {
            const active = !visibleSystems || visibleSystems.has(t);
            return (
              <button
                key={t}
                type="button"
                data-testid={`legend-system-${t}`}
                aria-pressed={active}
                title={`${active ? 'Hide' : 'Show'} ${SENSOR_LABELS[t]} points (points in alarm always stay visible)`}
                className={`flex items-center gap-2 min-h-[36px] sm:min-h-0 cursor-pointer transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded ${
                  active ? 'opacity-100' : 'opacity-30'
                }`}
                onClick={() => onToggleSystem?.(t)}
              >
                {/* The same shape as the point's 3D model, in the system colour. */}
                <span
                  className="flex h-3.5 w-3.5 flex-shrink-0 transition-all"
                  style={{
                    color: active ? SENSOR_COLORS[t] : '#333',
                    filter: active && wireframeMode ? `drop-shadow(0 0 3px ${SENSOR_COLORS[t]}80)` : 'none',
                  }}
                >
                  <SensorTypeIcon type={t} className="h-full w-full" />
                </span>
                <span className={`text-xs ${active ? 'text-gray-300' : 'text-gray-600'}`}>
                  {SENSOR_LABELS[t]}
                </span>
              </button>
            );
          })}
        </div>
        {(
          <button
            type="button"
            className="mt-2 text-[10px] text-gray-500 hover:text-gray-300 transition-colors min-h-[36px] sm:min-h-0"
            onClick={() => {
              if (!onToggleSystem) return;
              const allVisible = types.every((t) => visibleSystems?.has(t));
              types.forEach((t) => {
                const isVisible = visibleSystems?.has(t);
                if (allVisible ? isVisible : !isVisible) onToggleSystem(t);
              });
            }}
          >
            {types.every((t) => visibleSystems?.has(t)) ? 'Hide All' : 'Show All'}
          </button>
        )}
        {wireframeMode && (
          // What each shape on the system lines is. The colour is the system's, as above.
          <div data-testid="legend-equipment" className="mt-2 border-t border-gray-800 pt-2">
            <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-gray-500">Equipment</div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
              {NODE_KINDS.map((k) => (
                <div key={k} data-testid={`legend-node-${k}`} className="flex items-center gap-2">
                  <NodeKindIcon kind={k} className="h-3.5 w-3.5 flex-shrink-0 text-gray-400" />
                  <span className="text-xs text-gray-300">{NODE_KIND_LABELS[k]}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="mt-2 space-y-1.5 border-t border-gray-800 pt-2">
          {site}
          <OriginLegend />
        </div>
      </div>
    </div>
  );
}
