import { ADMIN_SECTIONS } from './sections';

/** Placeholder body of an admin section until its team replaces the page. */
export default function ComingSoon({ href }: { href: string }) {
  const section = ADMIN_SECTIONS.find((s) => s.href === href);
  return (
    <div data-testid="admin-coming-soon" className="rounded-lg border border-dashed border-gray-700 p-8 text-center">
      <h2 className="text-lg font-semibold text-gray-100">{section?.title ?? 'Section'}</h2>
      <p className="mx-auto mt-2 max-w-xl text-sm text-gray-400">{section?.description}</p>
      <p className="mt-4 text-xs font-medium uppercase tracking-wide text-gray-500">Coming soon</p>
    </div>
  );
}
