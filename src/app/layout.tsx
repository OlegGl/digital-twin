import type { Metadata } from 'next';
import { Geist } from 'next/font/google';
import './globals.css';
import AppNav from '@/components/auth/AppNav';

const geist = Geist({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Digital Twin — Commercial Real Estate',
  description: 'Interactive 3D digital twin for mixed-use commercial buildings',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      {/*
        The shell is exactly as tall as the VISIBLE viewport (`app-shell`: 100dvh, see globals.css) and
        never scrolls itself: the bar keeps its height and `main` takes the rest. Each page scrolls
        inside `main`. (`100vh` is the viewport with a phone's address bar hidden, so a shell sized
        with it was taller than the screen — the whole page could be dragged up under the bar,
        leaving an empty band at the bottom.)
      */}
      <body className={`${geist.className} app-shell bg-[#0a0a0f] text-gray-100 antialiased`}>
        <AppNav />
        {/* `relative`: anything absolutely positioned inside a page (a visually hidden input, a popover) is laid out
            and clipped within `main`; otherwise it escapes the page's own scroller and makes the whole document scroll. */}
        <main data-testid="app-main" className="relative min-h-0 flex-1 overflow-y-auto">{children}</main>
      </body>
    </html>
  );
}
