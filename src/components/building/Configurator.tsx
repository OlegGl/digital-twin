'use client';

import { useMemo, useState } from 'react';
import { defaultBuilding } from '@/data/building';
import type { BuildingConfig, FloorConfig, StructureConfig } from '@/lib/buildingSchema';

interface Props {
  onClose: () => void;
  config?: BuildingConfig | null;
}

interface FloorRow {
  id: string;
  number: number;
  name: string;
  type: string;
  sqft: number;
  height: number;
  sensorCount: number;
}

interface Group {
  key: string;
  structure?: StructureConfig;
  floors: FloorRow[];
}

const TYPE_BADGE: Record<string, string> = {
  commercial: 'bg-teal-500/20 text-teal-400',
  retail: 'bg-amber-500/20 text-amber-400',
  lobby: 'bg-purple-500/20 text-purple-400',
  residential: 'bg-blue-500/20 text-blue-400',
  parking: 'bg-gray-500/20 text-gray-400',
  mechanical: 'bg-orange-500/20 text-orange-400',
  office: 'bg-cyan-500/20 text-cyan-400',
};

const toRow = (f: FloorConfig): FloorRow => ({
  id: f.id, number: f.number, name: f.name, type: f.type, sqft: f.sqft, height: f.height, sensorCount: f.sensors.length,
});

function factLabel(key: string): string {
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}

export default function Configurator({ onClose, config }: Props) {
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const { name, address, groups } = useMemo(() => {
    if (!config) {
      return {
        name: defaultBuilding.name,
        address: defaultBuilding.address,
        groups: [{
          key: 'all',
          floors: defaultBuilding.floors.map((f) => ({
            id: f.id, number: f.number, name: f.name, type: f.type, sqft: f.sqft, height: f.height, sensorCount: f.sensors.length,
          })),
        }] as Group[],
      };
    }
    const sorted = [...config.floors].sort((a, b) => a.number - b.number);
    const structures = config.structures ?? [];
    if (structures.length === 0) {
      return { name: config.name, address: config.address, groups: [{ key: 'all', floors: sorted.map(toRow) }] as Group[] };
    }
    const grouped: Group[] = structures
      .map((s) => ({ key: s.id, structure: s, floors: sorted.filter((f) => f.structureId === s.id).map(toRow) }))
      .filter((g) => g.floors.length > 0);
    const known = new Set(structures.map((s) => s.id));
    const rest = sorted.filter((f) => !f.structureId || !known.has(f.structureId));
    if (rest.length > 0) grouped.push({ key: 'other', floors: rest.map(toRow) });
    return { name: config.name, address: config.address, groups: grouped };
  }, [config]);

  const allFloors = groups.flatMap((g) => g.floors);
  const collapsible = groups.length > 1;

  const floorCard = (floor: FloorRow) => (
    <div key={floor.id} className="bg-[#0a0a14] rounded-lg p-3 border border-gray-800">
      <div className="flex items-start justify-between gap-2 mb-1">
        <span className="text-sm font-medium text-white">{floor.name}</span>
        <span className={`text-[10px] px-1.5 py-0.5 rounded flex-shrink-0 ${TYPE_BADGE[floor.type] ?? TYPE_BADGE.parking}`}>
          {floor.type}
        </span>
      </div>
      <div className="text-xs text-gray-500 flex gap-3 flex-wrap">
        <span>{floor.sqft.toLocaleString()} sqft</span>
        <span>{floor.height}ft height</span>
        <span>{floor.sensorCount} sensors</span>
      </div>
    </div>
  );

  const content = (
    <div className="p-4">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-white uppercase tracking-wider">
          Building Config
        </h2>
        <button
          onClick={onClose}
          className="w-10 h-10 min-w-[44px] min-h-[44px] flex items-center justify-center rounded hover:bg-white/10 text-gray-400 hover:text-white transition-colors"
        >
          ✕
        </button>
      </div>

      <div className="space-y-3 mb-6">
        <div>
          <label className="text-[10px] uppercase tracking-wider text-gray-500">Name</label>
          <div className="text-sm text-white mt-0.5">{name}</div>
        </div>
        <div>
          <label className="text-[10px] uppercase tracking-wider text-gray-500">Address</label>
          <div className="text-sm text-white mt-0.5">{address}</div>
        </div>
      </div>

      <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-2">
        {collapsible ? 'Structures' : 'Floors'}
      </div>
      <div className="space-y-2">
        {groups.map((g) => {
          if (!collapsible) return g.floors.map(floorCard);
          const isOpen = !!open[g.key];
          const s = g.structure;
          return (
            <div key={g.key} className="rounded-lg border border-gray-800 overflow-hidden">
              <button
                onClick={() => setOpen((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                className="w-full min-h-[44px] px-3 py-2 flex items-center justify-between gap-2 bg-[#0d0d16] hover:bg-[#14141f] text-left"
                aria-expanded={isOpen}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-white truncate">{s?.name ?? 'Other floors'}</div>
                  <div className="text-[10px] text-gray-500">
                    {s?.address ? `${s.address} · ` : ''}{g.floors.length} levels · {g.floors.reduce((n, f) => n + f.sensorCount, 0)} sensors
                  </div>
                </div>
                <span className="text-gray-500 text-xs flex-shrink-0">{isOpen ? '▾' : '▸'}</span>
              </button>
              {isOpen && (
                <div className="p-2 space-y-2">
                  {s?.description && <p className="text-xs text-gray-400 leading-relaxed px-1">{s.description}</p>}
                  {s?.facts && (
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 px-1 pb-1">
                      {Object.entries(s.facts).map(([k, v]) => (
                        <div key={k} className="min-w-0">
                          <dt className="text-[9px] uppercase tracking-wider text-gray-600">{factLabel(k)}</dt>
                          <dd className="text-xs text-gray-300 break-words">{typeof v === 'number' ? v.toLocaleString() : v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {[...g.floors].reverse().map(floorCard)}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-4 pt-4 border-t border-gray-800">
        <div className="text-xs text-gray-500">
          Total sensors:{' '}
          <span className="text-white">{allFloors.reduce((sum, f) => sum + f.sensorCount, 0)}</span>
        </div>
        <div className="text-xs text-gray-500 mt-1">
          Total sqft:{' '}
          <span className="text-white">{allFloors.reduce((sum, f) => sum + f.sqft, 0).toLocaleString()}</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop: side panel */}
      <div className="hidden sm:block absolute top-0 left-0 h-full w-80 bg-[#111118]/95 backdrop-blur-md border-r border-gray-800 z-30 overflow-y-auto">
        {content}
      </div>

      {/* Mobile: bottom sheet */}
      <div className="sm:hidden fixed inset-x-0 bottom-0 z-30 bg-[#111118]/95 backdrop-blur-md border-t border-gray-800 rounded-t-xl max-h-[70vh] overflow-y-auto">
        <div className="flex justify-center py-2">
          <div className="w-10 h-1 bg-gray-600 rounded-full" />
        </div>
        {content}
      </div>
    </>
  );
}
