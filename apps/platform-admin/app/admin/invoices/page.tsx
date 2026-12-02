import { AdminShell } from '../packages/package-ui';
import { InvoiceList } from './invoice-ui';

export default function InvoicesPage() {
  return (
    <AdminShell title="Invoices">
      <InvoiceList />
    </AdminShell>
  );
}
