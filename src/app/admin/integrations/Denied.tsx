/** Shown when the signed-in user may open the admin area but not this section. */
export default function Denied() {
  return (
    <div data-testid="integrations-denied" className="rounded-lg border border-gray-800 bg-[#111118] p-6 text-center">
      <h2 className="text-base font-semibold text-gray-100">Integrations are managed by administrators</h2>
      <p className="mt-1.5 text-sm text-gray-400">Your account does not have access to data sources and their credentials.</p>
    </div>
  );
}
