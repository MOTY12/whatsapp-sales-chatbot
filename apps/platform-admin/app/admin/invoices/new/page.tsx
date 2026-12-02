import { AdminShell } from '../../packages/package-ui';
import { InvoiceCreate } from '../invoice-ui';

export default function NewInvoicePage() {
  return (
    <AdminShell title="Create Invoice">
      <InvoiceCreate />
    </AdminShell>
  );
}
