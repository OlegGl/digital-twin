'use client';

export interface Crumb {
  key: string;
  label: string;
  title?: string;
  /** Go to this level. Absent on the current (last) level. */
  onClick?: () => void;
}

/**
 * Where the view is: Site › Structure › Floor › Point. Every level but the
 * last is a way back up to it.
 */
export default function SceneBreadcrumb({ crumbs, className = '' }: { crumbs: Crumb[]; className?: string }) {
  return (
    <nav
      aria-label="Where you are in the building"
      data-testid="scene-breadcrumb"
      data-hud="breadcrumb"
      data-depth={crumbs.length}
      className={`absolute left-4 top-4 z-20 flex h-8 min-w-0 items-center rounded-lg border border-gray-800 bg-[#111118]/90 px-1 text-xs backdrop-blur-sm ${className}`}
    >
      <ol className="flex min-w-0 items-center">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={c.key} className={`flex items-center ${last ? 'min-w-0' : 'flex-shrink-0'}`}>
              {i > 0 && <span className="px-0.5 text-gray-600" aria-hidden="true">›</span>}
              {c.onClick && !last ? (
                <button
                  type="button"
                  data-testid="scene-crumb"
                  data-level={c.key}
                  onClick={c.onClick}
                  title={c.title ?? `Back to ${c.label}`}
                  className="max-w-[9rem] truncate rounded px-1.5 py-1 text-blue-300 hover:bg-white/5 hover:text-blue-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  {i === 0 && <span className="mr-1 text-blue-400" aria-hidden="true">⌂</span>}
                  {c.label}
                </button>
              ) : (
                <span
                  data-testid="scene-crumb"
                  data-level={c.key}
                  aria-current="location"
                  title={c.title ?? c.label}
                  className="block truncate px-1.5 py-1 font-medium text-white"
                >
                  {i === 0 && <span className="mr-1 text-gray-500" aria-hidden="true">⌂</span>}
                  {c.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
