import RequirePermission from '@/components/auth/RequirePermission';

// The building editor is for roles that may edit buildings; everyone else gets the "No access" page.
export default function BuildingEditorLayout({ children }: { children: React.ReactNode }) {
  return (
    <RequirePermission action="buildings.edit" what="the building editor">
      {children}
    </RequirePermission>
  );
}
