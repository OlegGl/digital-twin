'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** Section tabs of the admin area. The layout passes only the sections the user may open. */
export default function AdminTabs({ sections }: { sections: Array<{ href: string; title: string }> }) {
  const pathname = usePathname();
  const tabs = [{ href: '/admin', title: 'Overview' }, ...sections];
  return (
    <nav aria-label="Admin sections" className="flex gap-1 overflow-x-auto border-b border-gray-800 px-4 md:px-6">
      {tabs.map((t) => {
        const active = t.href === '/admin' ? pathname === '/admin' : pathname === t.href || pathname.startsWith(`${t.href}/`);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
              active ? 'border-blue-400 text-blue-400' : 'border-transparent text-gray-400 hover:text-gray-200'
            }`}
          >
            {t.title}
          </Link>
        );
      })}
    </nav>
  );
}
