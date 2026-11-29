'use client';
import { AdminShell, PackageForm } from '../package-ui';

export default function NewPackagePage() {
  return (
    <AdminShell title="Create Package">
      <PackageForm />
    </AdminShell>
  );
}
