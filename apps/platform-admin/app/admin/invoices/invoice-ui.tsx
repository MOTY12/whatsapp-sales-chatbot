'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

type Invoice = {
  id: string;
  reference: string;
  businessName: string;
  packageName: string;
  packageKey: string;
  packageVersion: number;
  currency: string;
  amount: string;
  paid_amount?: string | null;
  outstanding_amount?: string | null;
  paidAmount?: string | null;
  outstandingAmount?: string | null;
  status: string;
  created_at?: string;
  issued_at?: string | null;
  due_at?: string;
  issuedAt?: string | null;
  dueAt?: string;
  businessId?: string;
};
type Page<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  paymentAmountsVisible?: boolean;
};
type Operator = {
  permissions: string[];
  invoiceCreateEnabled?: boolean;
  invoiceIssueEnabled?: boolean;
  paymentReadEnabled?: boolean;
  reconciliationReadEnabled?: boolean;
  financeReadEnabled?: boolean;
};
type Enrollment = {
  enrollment_id: string;
  business_name: string;
  package_name: string;
  package_key: string;
  package_version: number;
  amount: string;
  currency: string;
  agreement_version: string;
  status: string;
};

function csrf() {
  for (const name of [
    '__Host-kleva_platform_admin_csrf=',
    'kleva_platform_admin_csrf=',
  ]) {
    const item = document.cookie
      .split('; ')
      .find((part) => part.startsWith(name));
    if (item) return item.slice(name.length);
  }
  return '';
}
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, {
    ...init,
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string;
    } | null;
    throw new Error(
      response.status === 401
        ? 'Your operator session expired. Sign in again.'
        : (body?.message ?? 'The request could not be completed.'),
    );
  }
  return response.json() as Promise<T>;
}
function money(currency: string, value?: string | null) {
  if (!value || !/^\d+(?:\.\d{1,2})?$/.test(value)) return 'Not available';
  const [whole, fraction = ''] = value.split('.');
  return `${currency} ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}
function date(value?: string | null) {
  return value
    ? new Date(value).toLocaleDateString('en-NG', {
        dateStyle: 'medium',
        timeZone: 'UTC',
      })
    : '—';
}
function postHeaders(idempotency = false) {
  const proof = csrf();
  if (!proof)
    throw new Error('Your security token is missing. Refresh and try again.');
  return {
    'Content-Type': 'application/json',
    'X-CSRF-Token': proof,
    ...(idempotency ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
  };
}
function stableRequestId(scope: string) {
  const key = `kleva-admin-invoice:${scope}`;
  const existing = sessionStorage.getItem(key);
  if (existing) return existing;
  const value = crypto.randomUUID();
  sessionStorage.setItem(key, value);
  return value;
}
function clearRequestId(scope: string) {
  sessionStorage.removeItem(`kleva-admin-invoice:${scope}`);
}

export function InvoiceList() {
  const [rows, setRows] = useState<Invoice[]>([]);
  const [operator, setOperator] = useState<Operator | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [overdue, setOverdue] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [me, result] = await Promise.all([
        api<Operator>('me'),
        api<Page<Invoice>>(
          `invoices?search=${encodeURIComponent(search)}&status=${status}&overdue=${overdue}&page=${page}&pageSize=25`,
        ),
      ]);
      setOperator(me);
      setRows(result.items);
      setTotal(result.total);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Invoices could not be loaded.',
      );
    } finally {
      setLoading(false);
    }
  }, [search, status, overdue, page]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  const canCreate =
    operator?.invoiceCreateEnabled &&
    operator.permissions.includes('platform.invoice.create');
  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">COMMERCIAL BILLING</p>
          <h1>Invoices</h1>
          <p className="muted">
            Review agreement-backed invoices, payment status and audit history.
          </p>
        </div>
        {canCreate ? (
          <Link className="button button-primary" href="/admin/invoices/new">
            Create invoice
          </Link>
        ) : null}
      </section>
      {error ? (
        <div role="alert" className="notice notice-error">
          {error}
          <button className="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}
      <section className="directory-section">
        <div className="section-heading">
          <h2>Invoice register</h2>
          <p className="muted">
            {total} record{total === 1 ? '' : 's'} · financial values appear
            only for authorized operators.
          </p>
        </div>
        <div className="table-toolbar">
          <label className="search-field">
            <span className="sr-only">
              Search invoice reference or business
            </span>
            ⌕
            <input
              value={search}
              placeholder="Search reference or business"
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label className="filter-field">
            <span className="sr-only">Filter invoice status</span>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All statuses</option>
              {[
                'DRAFT',
                'ISSUED',
                'PARTIALLY_PAID',
                'PAID',
                'OVERDUE',
                'VOID',
              ].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={overdue}
              onChange={(e) => {
                setOverdue(e.target.checked);
                setPage(1);
              }}
            />{' '}
            Overdue only
          </label>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Reference</th>
                <th>Business</th>
                <th>Package</th>
                <th>Amount</th>
                <th>Paid</th>
                <th>Outstanding</th>
                <th>Due</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((invoice) => (
                <tr key={invoice.id}>
                  <td>{invoice.reference}</td>
                  <td>{invoice.businessName}</td>
                  <td>
                    {invoice.packageName} · v{invoice.packageVersion}
                  </td>
                  <td>{money(invoice.currency, invoice.amount)}</td>
                  <td>
                    {invoice.paid_amount === null ||
                    invoice.paid_amount === undefined
                      ? 'Restricted'
                      : money(invoice.currency, invoice.paid_amount)}
                  </td>
                  <td>
                    {invoice.outstanding_amount === null ||
                    invoice.outstanding_amount === undefined
                      ? 'Restricted'
                      : money(invoice.currency, invoice.outstanding_amount)}
                  </td>
                  <td>{date(invoice.due_at)}</td>
                  <td>{invoice.status}</td>
                  <td>
                    <Link href={`/admin/invoices/${invoice.id}`}>View</Link>
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={9}>No invoices match these filters.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {loading ? <p role="status">Loading invoices…</p> : null}
        </div>
        <div className="table-toolbar">
          <span>
            Page {page} of {Math.max(1, Math.ceil(total / 25))}
          </span>
          <button
            className="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((v) => v - 1)}
          >
            Previous
          </button>
          <button
            className="button"
            disabled={page * 25 >= total || loading}
            onClick={() => setPage((v) => v + 1)}
          >
            Next
          </button>
        </div>
      </section>
    </>
  );
}

export function InvoiceCreate() {
  const router = useRouter();
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [selected, setSelected] = useState('');
  const [reference, setReference] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void api<Enrollment[]>('invoices/enrollments')
      .then((items) => setEnrollments(items))
      .catch((e) =>
        setError(
          e instanceof Error
            ? e.message
            : 'Eligible agreements could not be loaded.',
        ),
      )
      .finally(() => setLoading(false));
  }, []);
  const enrollment = enrollments.find(
    (item) => item.enrollment_id === selected,
  );
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setSaving(true);
    try {
      const headers: Record<string, string> = postHeaders();
      headers['Idempotency-Key'] = stableRequestId(
        `create:${selected}:${reference.trim()}`,
      );
      const result = await api<{ invoiceId: string }>('invoices', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          enrollmentId: selected,
          reference,
          dueAt: new Date(dueAt).toISOString(),
          description,
        }),
      });
      clearRequestId(`create:${selected}:${reference.trim()}`);
      router.push(`/admin/invoices/${result.invoiceId}`);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Invoice draft could not be created.',
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">COMMERCIAL BILLING</p>
          <h1>Create invoice draft</h1>
          <p className="muted">
            The amount and currency are taken from the accepted commercial
            agreement.
          </p>
        </div>
        <Link className="button" href="/admin/invoices">
          Back to invoices
        </Link>
      </section>
      {error ? (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      ) : null}
      <section className="directory-section">
        <form onSubmit={(e) => void submit(e)} className="package-form">
          <label>
            Approved commercial agreement
            <select
              required
              value={selected}
              disabled={loading || saving}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Choose a business and package</option>
              {enrollments.map((item) => (
                <option key={item.enrollment_id} value={item.enrollment_id}>
                  {item.business_name} · {item.package_name} v
                  {item.package_version} · {item.status}
                </option>
              ))}
            </select>
          </label>
          {enrollment ? (
            <p role="status">
              Agreed amount:{' '}
              <strong>{money(enrollment.currency, enrollment.amount)}</strong> ·
              agreement {enrollment.agreement_version}
            </p>
          ) : null}
          <label>
            Invoice reference
            <input
              required
              maxLength={80}
              pattern="[A-Za-z0-9][A-Za-z0-9._/-]{2,79}"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              autoComplete="off"
            />
          </label>
          <label>
            Due date
            <input
              required
              type="datetime-local"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
            />
          </label>
          <label>
            Description
            <textarea
              required
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <p className="muted">
            Saving creates a draft. A draft is not issued to the merchant and
            cannot be paid.
          </p>
          <button
            className="button button-primary"
            disabled={saving || loading || !enrollment}
          >
            {saving ? 'Creating draft…' : 'Create invoice draft'}
          </button>
        </form>
      </section>
    </>
  );
}

type Detail = Invoice & {
  id: string;
  businessId: string;
  businessName: string;
  enrollmentId: string;
  enrollmentStatus: string;
  agreementVersion: string;
  packageKey: string;
  packageVersionId: string;
  agreedPrice: string;
  description: string;
  createdAt: string;
  issuedAt: string | null;
  dueAt: string;
  payments: Array<Record<string, unknown>>;
  audit: Array<{
    actor: string;
    action: string;
    summary: Record<string, unknown>;
    createdAt: string;
  }>;
};
export function InvoiceDetail({ invoiceId }: { invoiceId: string }) {
  const [invoice, setInvoice] = useState<Detail | null>(null);
  const [operator, setOperator] = useState<Operator | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [reauthReady, setReauthReady] = useState(false);
  const load = useCallback(async () => {
    try {
      const [detail, me] = await Promise.all([
        api<Detail>(`invoices/${invoiceId}`),
        api<Operator>('me'),
      ]);
      setInvoice(detail);
      setOperator(me);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invoice could not be loaded.');
    }
  }, [invoiceId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    const timer = window.setTimeout(
      () =>
        setReauthReady(
          new URLSearchParams(window.location.search).has('issue', 'ready'),
        ),
      0,
    );
    return () => window.clearTimeout(timer);
  }, [invoiceId]);
  const canIssue =
    operator?.invoiceIssueEnabled &&
    operator.permissions.includes('platform.invoice.issue');
  async function issue() {
    if (!invoice) return;
    setError('');
    setWorking(true);
    try {
      const auth = await api<{ authorizationUrl: string }>(
        `invoices/${invoiceId}/issue/reauth`,
        { method: 'POST', headers: postHeaders(), body: '{}' },
      );
      window.location.assign(auth.authorizationUrl);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Recent authentication could not start.',
      );
      setWorking(false);
    }
  }
  async function confirmIssue() {
    if (!invoice) return;
    setWorking(true);
    setError('');
    const snapshot = {
      id: invoice.id,
      businessId: invoice.businessId,
      enrollmentId: invoice.enrollmentId,
      reference: invoice.reference,
      packageVersionId: invoice.packageVersionId,
      currency: invoice.currency,
      amount: invoice.amount,
      dueAt: invoice.dueAt,
      description: invoice.description,
      status: invoice.status,
      businessName: invoice.businessName,
      packageKey: invoice.packageKey,
      packageName: invoice.packageName,
      packageVersion: invoice.packageVersion,
      agreementVersion: invoice.agreementVersion,
      agreedPrice: invoice.agreedPrice,
      enrollmentStatus: invoice.enrollmentStatus,
    };
    try {
      const headers: Record<string, string> = postHeaders();
      headers['Idempotency-Key'] = stableRequestId(`issue:${invoiceId}`);
      await api(`invoices/${invoiceId}/issue`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ invoiceId, snapshot }),
      });
      clearRequestId(`issue:${invoiceId}`);
      window.history.replaceState({}, '', `/admin/invoices/${invoiceId}`);
      setReauthReady(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invoice could not be issued.');
    } finally {
      setWorking(false);
    }
  }
  if (!invoice)
    return (
      <>
        <section className="page-heading">
          <h1>Invoice details</h1>
        </section>
        {error ? (
          <div role="alert" className="notice notice-error">
            {error}
            <button onClick={() => void load()}>Retry</button>
          </div>
        ) : (
          <p role="status">Loading invoice…</p>
        )}
      </>
    );
  const events = invoice.audit ?? [];
  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">INVOICE · {invoice.status}</p>
          <h1>{invoice.reference}</h1>
          <p className="muted">
            {invoice.businessName} · {invoice.packageName} v
            {invoice.packageVersion}
          </p>
        </div>
        <Link className="button" href="/admin/invoices">
          Back to invoices
        </Link>
      </section>
      {error ? (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      ) : null}
      {reauthReady ? (
        <div role="status" className="notice">
          Recent authentication completed. Review the agreement and invoice
          amount below, then confirm issuance.
        </div>
      ) : null}
      <section className="directory-section">
        <h2>Agreement and balance</h2>
        <dl className="invoice-facts">
          <div>
            <dt>Business</dt>
            <dd>{invoice.businessName}</dd>
          </div>
          <div>
            <dt>Agreed amount</dt>
            <dd>{money(invoice.currency, invoice.agreedPrice)}</dd>
          </div>
          <div>
            <dt>Invoice amount</dt>
            <dd>{money(invoice.currency, invoice.amount)}</dd>
          </div>
          <div>
            <dt>Paid</dt>
            <dd>
              {invoice.paidAmount == null
                ? 'Restricted'
                : money(invoice.currency, invoice.paidAmount)}
            </dd>
          </div>
          <div>
            <dt>Outstanding</dt>
            <dd>
              {invoice.outstandingAmount == null
                ? 'Restricted'
                : money(invoice.currency, invoice.outstandingAmount)}
            </dd>
          </div>
          <div>
            <dt>Agreement status</dt>
            <dd>
              {invoice.enrollmentStatus} · {invoice.agreementVersion}
            </dd>
          </div>
          <div>
            <dt>Due</dt>
            <dd>{date(invoice.dueAt)}</dd>
          </div>
          <div>
            <dt>Description</dt>
            <dd>{invoice.description}</dd>
          </div>
        </dl>
        {invoice.status === 'DRAFT' && canIssue ? (
          reauthReady ? (
            <div className="table-toolbar">
              <button
                className="button button-primary"
                disabled={working}
                onClick={() => void confirmIssue()}
              >
                {working ? 'Issuing…' : 'Confirm and issue invoice'}
              </button>
              <button
                className="button"
                disabled={working}
                onClick={() => void issue()}
              >
                Start fresh authentication
              </button>
            </div>
          ) : (
            <button
              className="button button-primary"
              disabled={working}
              onClick={() => void issue()}
            >
              {working ? 'Preparing secure issue…' : 'Review and issue invoice'}
            </button>
          )
        ) : null}
        {invoice.status === 'DRAFT' ? (
          <p className="muted">
            This draft is not payable. Issuance requires a fresh Google sign-in
            and a final server-side state check.
          </p>
        ) : null}
      </section>
      <section className="directory-section">
        <h2>Payments</h2>
        {invoice.payments?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Method</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Received</th>
                </tr>
              </thead>
              <tbody>
                {invoice.payments.map((p, index) => (
                  <tr key={String(p.id ?? index)}>
                    <td>{String(p.reference ?? '—')}</td>
                    <td>{String(p.method ?? '—')}</td>
                    <td>
                      {money(
                        String(p.currency ?? invoice.currency),
                        String(p.amount ?? ''),
                      )}
                    </td>
                    <td>{String(p.status ?? '—')}</td>
                    <td>{date(String(p.receivedAt ?? ''))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>
            No payment records are visible to this operator or no payments are
            recorded.
          </p>
        )}
        {operator?.reconciliationReadEnabled && (
          <PaymentIntents invoiceId={invoiceId} />
        )}
      </section>
      <section className="directory-section">
        <h2>Commercial audit history</h2>
        {events.length ? (
          <ol>
            {events.map((event, index) => (
              <li key={`${event.action}-${index}`}>
                <strong>{event.action.replaceAll('_', ' ')}</strong> ·{' '}
                {event.actor} · {date(event.createdAt)}
              </li>
            ))}
          </ol>
        ) : (
          <p>No invoice audit events are available.</p>
        )}
      </section>
    </>
  );
}
function PaymentIntents({ invoiceId }: { invoiceId: string }) {
  const [items, setItems] = useState<Array<Record<string, unknown>> | null>(
    null,
  );
  const [error, setError] = useState('');
  useEffect(() => {
    void api<Array<Record<string, unknown>>>(
      `invoices/${invoiceId}/payment-intents`,
    )
      .then(setItems)
      .catch((e) =>
        setError(
          e instanceof Error
            ? e.message
            : 'Reconciliation data is unavailable.',
        ),
      );
  }, [invoiceId]);
  return (
    <div>
      <h3>Payment reconciliation</h3>
      {error ? <p role="alert">{error}</p> : null}
      {items === null ? (
        <p>Loading reconciliation records…</p>
      ) : items.length ? (
        <ul>
          {items.map((item, index) => (
            <li key={String(item.id ?? index)}>
              {String(item.provider)} · {String(item.status)} ·{' '}
              {String(item.safeFailureCategory ?? 'No failure')} ·{' '}
              {String(item.providerReference ?? 'No provider reference')}
            </li>
          ))}
        </ul>
      ) : (
        <p>No payment attempts are recorded.</p>
      )}
    </div>
  );
}

type Finance = {
  from: string | null;
  to: string | null;
  currencies: Array<Record<string, string | number>>;
};
export function FinanceOverview() {
  const [data, setData] = useState<Finance | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api<Finance>('finance/overview'));
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Finance overview is unavailable.',
      );
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">COMMERCIAL BILLING</p>
          <h1>Finance overview</h1>
          <p className="muted">
            Recorded invoice and confirmed payment totals. Figures are not
            forecasts.
          </p>
        </div>
        <Link className="button" href="/admin/invoices">
          Invoice register
        </Link>
      </section>
      {error ? (
        <div role="alert" className="notice notice-error">
          {error}
          <button onClick={() => void load()}>Retry</button>
        </div>
      ) : null}
      {loading ? (
        <p role="status">Loading finance data…</p>
      ) : (
        data?.currencies.map((item) => (
          <section className="directory-section" key={item.currency}>
            <h2>{item.currency} · all time</h2>
            <div className="finance-grid">
              {[
                ['Issued invoice value', 'issuedInvoiceValue'],
                ['Confirmed payments', 'confirmedPayments'],
                ['Outstanding balance', 'outstandingBalance'],
                ['Overdue outstanding', 'overdueOutstanding'],
                ['Draft invoices', 'draftInvoices'],
                ['Issued unpaid invoices', 'issuedUnpaidInvoices'],
                ['Fully paid invoices', 'fullyPaidInvoices'],
                ['Pending reconciliation', 'pendingReconciliation'],
              ].map(([label, key]) => (
                <article key={key}>
                  <p className="muted">{label}</p>
                  <strong>
                    {key.toLowerCase().includes('invoice') ||
                    key === 'pendingReconciliation'
                      ? String(item[key] ?? '0')
                      : money(String(item.currency), String(item[key] ?? '0'))}
                  </strong>
                </article>
              ))}
            </div>
            <p className="muted">
              Confirmed payments exclude pending, failed and reversed payment
              attempts.
            </p>
          </section>
        ))
      )}
    </>
  );
}
