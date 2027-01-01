'use client';

import { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { selectDefaultBuilding, useSelectedBuildingId, useBuildingIndex } from '@/lib/buildingStore';
import { usePortfolio } from '@/lib/portfolio/client';
import { openLabel, otherLocationsNeedingAttention } from '@/lib/portfolio/summary';
import { STATUS_DOT } from '@/components/portfolio/OtherLocations';

export default function BuildingSelector() {
  const [selectedId, setSelectedId] = useSelectedBuildingId();
  const { index, loading } = useBuildingIndex();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Auto-select first building if none selected
  useEffect(() => {
    // Nothing chosen yet, or the stored choice no longer exists (a removed building).
    if (index.length > 0 && (!selectedId || !index.some((b) => b.id === selectedId))) {
      selectDefaultBuilding(index[0].id);
    }
  }, [selectedId, index]);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const current = index.find((b) => b.id === selectedId);
  const { data: portfolio } = usePortfolio();
  const statusOf = (id: string) => portfolio?.locations.find((l) => l.buildingId === id) ?? null;
  // Worst state among the locations that are not on screen: shown on the closed selector.
  const others = otherLocationsNeedingAttention(portfolio, selectedId);
  const othersWorst = others.some((l) => l.status === 'critical') ? 'critical' : others.some((l) => l.status === 'unknown') ? 'unknown' : others.length > 0 ? 'warning' : null;

  if (loading) {
    return (
      <div className="h-10 w-full sm:w-40 bg-gray-800/50 rounded animate-pulse" />
    );
  }

  return (
    <div ref={ref} className="relative w-full sm:w-auto">
      <button
        data-testid="building-selector"
        data-building-id={selectedId ?? ''}
        onClick={() => setOpen(!open)}
        className="w-full sm:w-auto flex items-center gap-2 px-3 py-2.5 min-h-[44px] rounded-lg border border-gray-700 bg-[#0d0d18] hover:bg-[#151525] transition-colors text-sm"
      >
        <svg className="w-4 h-4 text-gray-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 21h19.5m-18-18v18m10.5-18v18m6-13.5V21M6.75 6.75h.75m-.75 3h.75m-.75 3h.75m3-6h.75m-.75 3h.75m-.75 3h.75M6.75 21v-3.375c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21M3 3h12m-.75 4.5H21m-3.75 3.75h.008v.008h-.008v-.008zm0 3h.008v.008h-.008v-.008zm0 3h.008v.008h-.008v-.008z" />
        </svg>
        <span className="text-gray-300 truncate flex-1 text-left">
          {current?.name || 'Select Building'}
        </span>
        {othersWorst && (
          <span
            data-testid="building-selector-others"
            data-status={othersWorst}
            title={`Needs attention: ${others.map((l) => `${l.name} (${openLabel(l)})`).join(', ')}`}
            className={`h-2 w-2 flex-shrink-0 rounded-full ${STATUS_DOT[othersWorst]}`}
          >
            <span className="sr-only">Another location needs attention</span>
          </span>
        )}
        <svg className={`w-3 h-3 text-gray-500 transition-transform flex-shrink-0 ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="absolute top-full left-0 right-0 sm:right-auto mt-1 w-full sm:w-64 bg-[#111118] border border-gray-700 rounded-lg shadow-xl z-50 overflow-hidden">
          {index.map((b) => (
            <button
              key={b.id}
              data-testid={`building-option-${b.id}`}
              onClick={() => {
                setSelectedId(b.id);
                setOpen(false);
              }}
              className={`w-full text-left px-4 py-3 min-h-[44px] hover:bg-[#1a1a28] transition-colors border-b border-gray-800/50 last:border-0 ${
                b.id === selectedId ? 'bg-blue-600/10' : ''
              }`}
            >
              <div className="flex items-center gap-2 text-sm text-white font-medium">
                {statusOf(b.id) && <span className={`h-2 w-2 flex-shrink-0 rounded-full ${STATUS_DOT[statusOf(b.id)!.status]}`} aria-hidden="true" />}
                <span className="truncate">{b.name}</span>
                {statusOf(b.id) && statusOf(b.id)!.status !== 'normal' && (
                  <span data-testid={`building-option-status-${b.id}`} className={`ml-auto flex-shrink-0 text-[11px] font-semibold ${statusOf(b.id)!.status === 'critical' ? 'text-red-300' : 'text-amber-300'}`}>
                    {openLabel(statusOf(b.id)!)}
                  </span>
                )}
              </div>
              <div className="text-xs text-gray-500 truncate">{b.address || 'No address'}</div>
            </button>
          ))}

          <button
            onClick={() => {
              setOpen(false);
              router.push('/buildings');
            }}
            className="w-full text-left px-4 py-3 min-h-[44px] text-blue-400 hover:bg-blue-600/10 transition-colors text-sm font-medium border-t border-gray-700"
          >
            + Manage Buildings
          </button>
        </div>
      )}
    </div>
  );
}
