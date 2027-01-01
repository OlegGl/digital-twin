'use client';

/**
 * Adding to the simulation: a button for each kind that has no place in the
 * building (weather, a lost utility, a control), and a search box over the
 * equipment and sensors — the alternative to clicking them in the 3D view.
 */
import { useMemo, useState } from 'react';
import type { ItemType } from '@/lib/simulations/types';
import { BTN_PLAIN, FIELD, ItemTypeIcon } from '../shared';
import { searchCatalog, type SearchEntry } from './search';

interface Props {
  index: SearchEntry[];
  /** Keys ("equipment:<id>", "sensor:<id>") of what the simulation already includes. */
  included: ReadonlySet<string>;
  /** No more items fit. */
  full: boolean;
  maxItems: number;
  onAddKind: (type: Extract<ItemType, 'weather' | 'utility' | 'control'>) => void;
  onAddEntry: (entry: SearchEntry) => void;
  /** An entry the simulation already includes was chosen: show its item. */
  onSelectEntry: (entry: SearchEntry) => void;
}

const KINDS: Array<{ type: Extract<ItemType, 'weather' | 'utility' | 'control'>; label: string }> = [
  { type: 'weather', label: 'Weather' },
  { type: 'utility', label: 'Utility lost' },
  { type: 'control', label: 'Control' },
];

export default function AddBar({ index, included, full, maxItems, onAddKind, onAddEntry, onSelectEntry }: Props) {
  const [query, setQuery] = useState('');
  const { hits, total } = useMemo(() => searchCatalog(index, query), [index, query]);
  const equipmentCount = useMemo(() => index.filter((e) => e.kind === 'equipment').length, [index]);
  const searching = query.trim() !== '';

  return (
    <div data-testid="sim-add" className="rounded-lg border border-gray-800 bg-[#111118] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-400">Add</span>
        {KINDS.map((kind) => (
          <button key={kind.type} type="button" data-testid={`sim-add-${kind.type}`} disabled={full} onClick={() => onAddKind(kind.type)} className={BTN_PLAIN}>
            <ItemTypeIcon type={kind.type} />
            {kind.label}
          </button>
        ))}
      </div>

      <label className="mt-3 block">
        <span className="mb-1 block text-xs text-gray-400">
          Add equipment or a sensor — search here, or click it in the 3D view
        </span>
        <input
          type="search" data-testid="sim-search" value={query} disabled={full}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
            if (e.key === 'Enter' && hits[0]) {
              e.preventDefault();
              const key = `${hits[0].kind}:${hits[0].id}`;
              if (included.has(key)) onSelectEntry(hits[0]);
              else onAddEntry(hits[0]);
              setQuery('');
            }
          }}
          placeholder={`Name, system or floor — ${equipmentCount} pieces of equipment, ${index.length - equipmentCount} sensors`}
          className={`${FIELD} h-10 w-full`}
          autoComplete="off"
        />
      </label>

      {searching && (
        <div data-testid="sim-search-results" data-total={total} className="mt-2">
          {hits.length === 0 ? (
            <p data-testid="sim-search-empty" className="text-xs text-gray-500">Nothing in this building matches “{query.trim()}”.</p>
          ) : (
            <ul className="max-h-72 divide-y divide-gray-800 overflow-y-auto rounded-md border border-gray-800">
              {hits.map((hit) => {
                const isIncluded = included.has(`${hit.kind}:${hit.id}`);
                return (
                  <li key={`${hit.kind}:${hit.id}`} className="flex items-stretch">
                    <button
                      type="button" data-testid="sim-search-result" data-kind={hit.kind} data-id={hit.id} data-included={isIncluded}
                      onClick={() => {
                        if (isIncluded) onSelectEntry(hit);
                        else onAddEntry(hit);
                        setQuery('');
                      }}
                      className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400"
                    >
                      <span className="text-gray-400"><ItemTypeIcon type={hit.kind} /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-gray-100">{hit.name}</span>
                        <span className="block truncate text-[11px] text-gray-500">{hit.kind === 'equipment' ? 'Equipment' : 'Sensor'} · {hit.detail}</span>
                      </span>
                      <span className="flex-shrink-0 text-[11px] text-gray-400">{isIncluded ? 'In the simulation — show it' : hit.kind === 'equipment' ? 'Take out of service' : 'Set its reading'}</span>
                    </button>
                    {isIncluded && (
                      <button
                        type="button" data-testid="sim-search-add-again" disabled={full}
                        title="Add it once more, for another span of time"
                        onClick={() => { onAddEntry(hit); setQuery(''); }}
                        className="flex-shrink-0 border-l border-gray-800 px-2.5 text-[11px] text-gray-300 hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400 disabled:opacity-50"
                      >
                        Add again
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {total > hits.length && <p className="mt-1 text-[11px] text-gray-500">{total - hits.length} more match — type more to narrow it down.</p>}
        </div>
      )}
      {full && <p data-testid="sim-full" className="mt-2 text-xs text-amber-200">A simulation holds at most {maxItems} items: remove one to add another.</p>}
    </div>
  );
}
