'use client';
import { useParams } from 'next/navigation';
import { AdminShell, PackageForm } from '../../../package-ui';

export default function NewPackageVersionPage() {
  const params = useParams<{ packageId: string }>();
  return (
    <AdminShell title="New Package Version">
      <PackageForm packageId={params.packageId} />
    </AdminShell>
  );
}
