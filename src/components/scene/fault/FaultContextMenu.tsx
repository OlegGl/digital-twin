'use client';

/**
 * The context menu of one equipment node or point in the scene. Opened by a
 * click, a long press or a right-click on the mark, by its label, or by the
 * "⋯" button in the panel's list; arrow keys move, Enter chooses, Esc closes.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { MenuAction, MenuActionId } from '@/lib/faultFocus';

interface Props {
  /** Screen point (px, viewport) the menu opens at. */
  at: { x: number; y: number };
  title: string;
  subtitle?: string;
  glyph?: string;
  colour?: string;
  actions: MenuAction[];
  onAction: (id: MenuActionId) => void;
  onClose: () => void;
}

const WIDTH = 232;

export default function FaultContextMenu({ at, title, subtitle, glyph, colour, actions, onAction, onClose }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // Keep the whole menu on screen, whatever the click point.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(at.x, window.innerWidth - WIDTH - 8));
    const top = Math.max(8, Math.min(at.y, window.innerHeight - h - 8));
    // Measured after layout: the menu's own height decides where it fits.
    setPos({ left, top });
  }, [at.x, at.y, actions.length]);

  useEffect(() => {
    const first = root.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    const away = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) onClose();
    };
    // Not the click that opened it.
    const t = setTimeout(() => window.addEventListener('pointerdown', away), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', away);
    };
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
    else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus();
    else if (e.key === 'Home') items[0]?.focus();
    else if (e.key === 'End') items[items.length - 1]?.focus();
    else if (e.key === 'Escape' || e.key === 'Tab') onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const itemCls =
    'flex min-h-[36px] w-full items-center rounded px-2.5 text-left text-[13px] text-gray-100 hover:bg-white/10 focus:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';

  return (
    <div
      ref={root}
      role="menu"
      aria-label={`Actions for ${title}`}
      data-testid="focus-menu"
      data-hud="focus-menu"
      onKeyDown={onKeyDown}
      className="fixed z-50 rounded-lg border border-gray-700 bg-[#111118] p-1 shadow-2xl"
      style={{ width: WIDTH, left: pos?.left ?? at.x, top: pos?.top ?? at.y, visibility: pos ? 'visible' : 'hidden' }}
    >
      <div className="border-b border-gray-800 px-2.5 pb-1.5 pt-1">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
          {glyph && <span aria-hidden="true" style={{ color: colour }}>{glyph}</span>}
          <span className="truncate">{title}</span>
        </div>
        {subtitle && <div className="truncate text-[11px] text-gray-400">{subtitle}</div>}
      </div>
      <div className="pt-1">
        {actions.map((a) =>
          a.href ? (
            <Link key={a.id} href={a.href} role="menuitem" data-testid={`focus-menu-${a.id}`} className={itemCls} onClick={onClose}>
              {a.label}
              <span aria-hidden="true" className="ml-auto pl-2 text-gray-500">→</span>
            </Link>
          ) : (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              data-testid={`focus-menu-${a.id}`}
              className={itemCls}
              onClick={() => {
                onAction(a.id);
                onClose();
              }}
            >
              {a.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
