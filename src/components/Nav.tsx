'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import BuildingSelector from './buildings/BuildingSelector';
import { useSelectedBuildingId } from '@/lib/buildingStore';
import { useAlerts } from '@/lib/monitoring/client';
import { can, canOpenAdmin } from '@/lib/platform';
import { useSession } from '@/lib/platform/client';
import { useBuildingFromAddress, usePortfolio } from '@/lib/portfolio/client';
import { otherLocationsNeedingAttention } from '@/lib/portfolio/summary';
import UserMenu from './auth/UserMenu';

/** A section stays highlighted on its inner pages (/whatif/new, /whatif/<id>); '/' only on itself. */
function isActive(pathname: string | null, href: string): boolean {
  return pathname === href || (href !== '/' && !!pathname?.startsWith(`${href}/`));
}

export default function Nav() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [buildingId] = useSelectedBuildingId();
  // A link to a point, an alert or an incident opens on the building it belongs to.
  useBuildingFromAddress();
  const alerts = useAlerts(buildingId);
  const hereCount = alerts.open.length;
  // The bell counts every location: a fault elsewhere must not go unseen because another building is on screen.
  const portfolio = usePortfolio(`${buildingId ?? ''}:${hereCount}`);
  const elsewhere = otherLocationsNeedingAttention(portfolio.data, buildingId);
  const elsewhereCount = elsewhere.reduce((n, l) => n + l.open, 0);
  const openCount = hereCount + elsewhereCount;
  const hasCritical = alerts.open.some((a) => a.severity === 'critical') || elsewhere.some((l) => l.critical > 0);
  // Unknown when this building's alerts cannot be read, or when another location could not be evaluated.
  const unknown = (!alerts.data && !!alerts.error) || (openCount === 0 && (elsewhere.some((l) => l.status === 'unknown') || (!portfolio.data && !!portfolio.error)));
  const elsewhereNote = elsewhere.filter((l) => l.open > 0).map((l) => `${l.open} at ${l.name}`).join(', ');
  const alertsActive = pathname === '/alerts';
  const { role, can: allowed } = useSession();

  const links: { href: string; label: string; short?: string }[] = [
    { href: '/', label: '3D View' },
    { href: '/dashboard', label: 'Dashboard' },
    ...(allowed('whatif.run') ? [{ href: '/whatif', label: 'Simulation' }] : []),
    { href: '/buildings', label: 'Buildings' },
    // The whole admin area hangs off this one entry; its sections live in src/app/admin/sections.ts.
    ...(canOpenAdmin(role) ? [{ href: '/admin', label: 'Admin' }] : []),
    // Technicians (they update work orders but do not dispatch them) get their job list.
    ...(can(role, 'workorders.update') && !can(role, 'workorders.dispatch') ? [{ href: '/tech', label: 'My work', short: 'Work' }] : []),
  ];

  return (
    <nav className="h-14 bg-[#111118] border-b border-gray-800 flex items-center px-4 md:px-3 lg:px-6 gap-2 sm:gap-4 md:gap-2 lg:gap-4 relative">
      <Link href="/" className="text-lg font-bold text-white tracking-tight mr-1 sm:mr-2 flex-shrink-0">
        <span className="text-blue-400">◆</span> <span className="hidden sm:inline md:hidden lg:inline">Digital Twin</span><span className="sm:hidden md:inline lg:hidden">DT</span>
      </Link>

      <div className="hidden sm:block">
        <BuildingSelector />
      </div>

      {/* Desktop nav links */}
      <div className="hidden md:flex gap-0.5 lg:gap-1 ml-auto">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className={`whitespace-nowrap px-2 lg:px-3 py-1.5 rounded text-sm font-medium transition-colors ${
              isActive(pathname, l.href)
                ? 'bg-blue-600/20 text-blue-400'
                : 'text-gray-400 hover:text-gray-200 hover:bg-white/5'
            }`}
          >
            {l.short ? (
              // Between md and lg the bar is full: the entry uses its short name there.
              <>
                <span className="md:max-lg:hidden">{l.label}</span>
                <span className="hidden md:max-lg:inline">{l.short}</span>
              </>
            ) : (
              l.label
            )}
          </Link>
        ))}
      </div>

      {/* Alerts — always visible, on every screen size */}
      <Link
        href="/alerts"
        data-testid="nav-alerts-link"
        onClick={() => setMenuOpen(false)}
        aria-label={
          unknown
            ? 'Alerts — monitoring data unavailable'
            : !alerts.data
              ? 'Alerts — loading'
              : openCount > 0
              ? `Alerts — ${openCount} open${hasCritical ? ', critical' : ''}${elsewhereNote ? ` (${hereCount} at this building, ${elsewhereNote})` : ''}`
              : 'Alerts — none open'
        }
        title={elsewhereNote ? `${hereCount} open at this building, ${elsewhereNote}` : undefined}
        className={`ml-auto md:ml-0 flex min-h-[44px] md:min-h-0 items-center gap-1.5 px-3 py-1.5 rounded text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
          alertsActive
            ? 'bg-blue-600/20 text-blue-400'
            : 'text-gray-400 hover:text-gray-200 hover:bg-white/5'
        }`}
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0" />
        </svg>
        <span>Alerts</span>
        {/* Fixed-width slot so the bar does not shift when the count appears. */}
        <span className="inline-flex min-w-[1.5rem] justify-center" aria-live="polite" aria-atomic="true">
          {openCount > 0 ? (
            <span
              data-testid="nav-alert-count"
              data-severity={hasCritical ? 'critical' : 'warning'}
              data-here={hereCount}
              data-elsewhere={elsewhereCount}
              className={`min-w-[1.25rem] rounded-full px-1.5 text-center text-[11px] font-bold leading-5 tabular-nums ${
                hasCritical ? 'bg-red-500 text-white' : 'bg-amber-400 text-black'
              }`}
            >
              {openCount}
            </span>
          ) : unknown ? (
            <span data-testid="nav-alert-unknown" className="text-[11px] font-bold text-orange-300" title="Monitoring data unavailable">?</span>
          ) : null}
        </span>
      </Link>

      {/* Who is signed in + Sign out (in the mobile menu below on small screens) */}
      <div className="hidden md:block">
        <UserMenu />
      </div>

      {/* Mobile hamburger */}
      <button
        onClick={() => setMenuOpen(!menuOpen)}
        className="md:hidden min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400 hover:text-white transition-colors"
        aria-label="Menu"
      >
        {menuOpen ? (
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        ) : (
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
          </svg>
        )}
      </button>

      {/* Mobile menu dropdown */}
      {menuOpen && (
        <div className="absolute top-14 left-0 right-0 bg-[#111118] border-b border-gray-800 z-50 md:hidden">
          <div className="p-4 border-b border-gray-800/50">
            <BuildingSelector />
          </div>
          <div className="p-2">
            {links.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                onClick={() => setMenuOpen(false)}
                className={`block px-4 py-3 min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
                  isActive(pathname, l.href)
                    ? 'bg-blue-600/20 text-blue-400'
                    : 'text-gray-400 hover:text-gray-200 hover:bg-white/5'
                }`}
              >
                {l.label}
              </Link>
            ))}
          </div>
          <UserMenu variant="panel" onNavigate={() => setMenuOpen(false)} />
        </div>
      )}
    </nav>
  );
}
