import RequirePermission from '@/components/auth/RequirePermission';

// "What if" is for roles that may run the analysis; everyone else gets the "No access" page.
export default function WhatIfLayout({ children }: { children: React.ReactNode }) {
  return (
    <RequirePermission action="whatif.run" what={'"what if" analysis'}>
      {children}
    </RequirePermission>
  );
}
