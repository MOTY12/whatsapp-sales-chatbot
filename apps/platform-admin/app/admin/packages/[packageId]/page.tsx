'use client';
import { useParams } from 'next/navigation';
import { AdminShell, PackageDetail } from '../package-ui';

export default function PackageDetailPage() {
  const params = useParams<{ packageId: string }>();
  return (
    <AdminShell title="Package Details">
      <PackageDetail packageId={params.packageId} />
    </AdminShell>
  );
}
