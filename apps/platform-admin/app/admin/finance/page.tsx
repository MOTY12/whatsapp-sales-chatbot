import { AdminShell } from '../packages/package-ui';
import { FinanceOverview } from '../invoices/invoice-ui';

export default function FinancePage() {
  return (
    <AdminShell title="Finance">
      <FinanceOverview />
    </AdminShell>
  );
}
