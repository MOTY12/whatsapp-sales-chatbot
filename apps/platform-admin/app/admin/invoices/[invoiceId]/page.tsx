'use client';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../packages/package-ui';
import { InvoiceDetail } from '../invoice-ui';

export default function InvoiceDetailPage() {
  const params = useParams<{ invoiceId: string }>();
  return (
    <AdminShell title="Invoice Details">
      <InvoiceDetail invoiceId={params.invoiceId} />
    </AdminShell>
  );
}
