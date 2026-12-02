'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';

type Operator = {
  id: string;
  displayName: string;
  preset: string;
  permissions: string[];
  packageWritesEnabled?: boolean;
  packageApprovalEnabled?: boolean;
  invoiceReadEnabled?: boolean;
  financeReadEnabled?: boolean;
};
type PackageRow = {
  id: string;
  package_key: string;
  name: string | null;
  version: number | null;
  price: string | null;
  currency: string | null;
  billing_period: string | null;
  channels: string[] | null;
  status: string;
  versionStatus: string | null;
  updated_at: string;
};
type Terms = {
  name: string;
  description: string;
  price: string;
  billingPeriod: 'PILOT' | 'MONTHLY';
  pilotDays: number;
  channels: Array<'WEBSITE' | 'WHATSAPP'>;
  allowances: {
    aiInputTokens: number;
    aiOutputTokens: number;
    embeddingTokens: number;
    whatsappOutbound?: number;
  };
  perRequestAiTokens: number;
  supportCoverage: Record<string, unknown>;
};
type Version = Terms & {
  id: string;
  version: number;
  status: string;
  createdAt: string;
  approvedAt?: string;
};

const defaults: Terms = {
  name: '',
  description: '',
  price: '0.00',
  billingPeriod: 'PILOT',
  pilotDays: 30,
  channels: ['WEBSITE'],
  allowances: {
    aiInputTokens: 0,
    aiOutputTokens: 0,
    embeddingTokens: 0,
    whatsappOutbound: 0,
  },
  perRequestAiTokens: 0,
  supportCoverage: {},
};

function csrfProof() {
  if (typeof document === 'undefined') return '';
  for (const prefix of [
    '__Host-kleva_platform_admin_csrf=',
    'kleva_platform_admin_csrf=',
  ]) {
    const value = document.cookie
      .split('; ')
      .find((item) => item.startsWith(prefix));
    if (value) return value.slice(prefix.length);
  }
  return '';
}
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, {
    ...init,
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? 'Your operator session expired. Sign in again.'
        : (await response.json().catch(() => null))?.message ||
            'The request could not be completed.',
    );
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
function stableIdempotencyKey(scope: string) {
  const key = `kleva-admin-operation:${scope}`;
  const existing = sessionStorage.getItem(key);
  if (existing) return existing;
  const value = crypto.randomUUID();
  sessionStorage.setItem(key, value);
  return value;
}
function clearIdempotencyKey(scope: string) {
  sessionStorage.removeItem(`kleva-admin-operation:${scope}`);
}

export function AdminShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const [operator, setOperator] = useState<Operator | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    let live = true;
    void request<Operator>('me')
      .then((data) => {
        if (live) setOperator(data);
      })
      .catch(() => router.replace('/'));
    return () => {
      live = false;
    };
  }, [router]);
  async function logout() {
    const csrf = csrfProof();
    if (!csrf) return;
    try {
      await request('auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf },
      });
      router.replace('/');
    } catch {
      /* session state will redirect on next request */
    }
  }
  const canRead =
    operator?.permissions.includes('platform.package.read') === true;
  const canReadInvoices =
    operator?.invoiceReadEnabled === true &&
    operator.permissions.includes('platform.invoice.read');
  const canReadFinance =
    operator?.financeReadEnabled === true &&
    operator.permissions.includes('platform.finance.read');
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand" href="/admin">
          <span className="brand-mark small">K</span>
          <span>
            Kleva<span className="brand-sub">PLATFORM</span>
          </span>
        </Link>
        <nav aria-label="Platform navigation">
          <p className="nav-label">WORKSPACE</p>
          <Link className="nav-link" href="/admin">
            ◫ Overview
          </Link>
          <Link className="nav-link" href="/admin#businesses">
            ▦ Businesses
          </Link>
          <p className="nav-label spaced">OPERATIONS</p>
          {canRead ? (
            <Link
              className={`nav-link${pathname.startsWith('/admin/packages') ? ' active' : ''}`}
              href="/admin/packages"
            >
              ◷ Commercial Packages
            </Link>
          ) : (
            <span className="nav-link nav-disabled" aria-disabled="true">
              ◷ Commercial
            </span>
          )}
          {canReadInvoices ? (
            <Link
              className={`nav-link${pathname.startsWith('/admin/invoices') ? ' active' : ''}`}
              href="/admin/invoices"
            >
              ▤ Invoices
            </Link>
          ) : null}
          {canReadFinance ? (
            <Link
              className={`nav-link${pathname.startsWith('/admin/finance') ? ' active' : ''}`}
              href="/admin/finance"
            >
              ⌁ Finance
            </Link>
          ) : (
            <span className="nav-link nav-disabled" aria-disabled="true">
              ⌁ Finance
            </span>
          )}
          <span className="nav-link nav-disabled" aria-disabled="true">
            ◉ System health
          </span>
        </nav>
        <div className="sidebar-footer">
          Kleva internal console
          <br />
          <span>Restricted operator access</span>
        </div>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumbs">
            Platform <span>/</span> {title}
          </div>
          <div className="operator-area">
            <div className="operator-avatar" aria-hidden="true">
              {operator?.displayName.slice(0, 1) ?? '…'}
            </div>
            <div className="operator-name">
              {operator?.displayName ?? 'Loading operator'}
              <small>{operator?.preset.replaceAll('_', ' ') ?? ''}</small>
            </div>
            <button
              className="button button-quiet"
              onClick={() => void logout()}
            >
              Sign out
            </button>
          </div>
        </header>
        {children}
      </main>
    </div>
  );
}

export function PackageList() {
  const [rows, setRows] = useState<PackageRow[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [channel, setChannel] = useState('ALL');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canCreate, setCanCreate] = useState(false);
  useEffect(() => {
    let active = true;
    void request<Operator>('me')
      .then((operator) => {
        if (active)
          setCanCreate(
            operator.packageWritesEnabled === true &&
              operator.permissions.includes('platform.package.create'),
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await request<{ items: PackageRow[]; total: number }>(
        `packages?search=${encodeURIComponent(search)}&status=${status}&channel=${channel}&page=${page}&pageSize=20`,
      );
      setRows(result.items);
      setTotal(result.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load packages.');
    } finally {
      setLoading(false);
    }
  }, [search, status, channel, page]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">COMMERCIAL</p>
          <h1>Packages</h1>
          <p className="muted">
            Manage versioned pilot and monthly package terms.
          </p>
        </div>
        {canCreate && (
          <Link className="button button-primary" href="/admin/packages/new">
            Create package
          </Link>
        )}
      </section>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
          <button className="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      <section className="directory-section">
        <div className="section-heading">
          <h2>Commercial packages</h2>
          <p className="muted">
            {total} package{total === 1 ? '' : 's'} · changes are recorded in
            operator audit history.
          </p>
        </div>
        <div className="table-toolbar">
          <label className="search-field">
            <span className="sr-only">Search packages</span>⌕
            <input
              placeholder="Search name or key"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </label>
          <label className="filter-field">
            <span className="sr-only">Filter status</span>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All statuses</option>
              <option>DRAFT</option>
              <option>ACTIVE</option>
              <option>RETIRED</option>
            </select>
          </label>
          <label className="filter-field">
            <span className="sr-only">Filter channel</span>
            <select
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All channels</option>
              <option>WEBSITE</option>
              <option>WHATSAPP</option>
            </select>
          </label>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Package</th>
                <th>Version</th>
                <th>Price</th>
                <th>Period</th>
                <th>Channels</th>
                <th>Status</th>
                <th>Updated</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td className="empty-state" colSpan={8}>
                    Loading packages…
                  </td>
                </tr>
              )}
              {!loading &&
                rows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <strong>{row.name ?? row.package_key}</strong>
                      <small>{row.package_key}</small>
                    </td>
                    <td>{row.version ?? '—'}</td>
                    <td>
                      {row.currency === 'NGN'
                        ? `₦${row.price}`
                        : (row.price ?? '—')}
                    </td>
                    <td>{row.billing_period ?? '—'}</td>
                    <td>{row.channels?.join(', ') ?? '—'}</td>
                    <td>
                      <span className="status">
                        {row.versionStatus ?? row.status}
                      </span>
                    </td>
                    <td>
                      {new Date(row.updated_at).toLocaleDateString('en-GB', {
                        timeZone: 'UTC',
                      })}
                    </td>
                    <td>
                      <a href={`/admin/packages/${row.id}`}>View</a>
                    </td>
                  </tr>
                ))}
              {!loading && !rows.length && (
                <tr>
                  <td colSpan={8} className="empty-state">
                    No packages yet. Create the first package when you are ready
                    to configure terms.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <footer className="table-footer">
          <span>
            Page {page} · {total} total
          </span>
          <div>
            <button
              className="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage(page - 1)}
            >
              Previous
            </button>
            <button
              className="button"
              disabled={loading || page * 20 >= total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </div>
        </footer>
      </section>
    </>
  );
}

export function PackageForm({
  packageId,
  initial,
}: {
  packageId?: string;
  initial?: Terms;
}) {
  const router = useRouter();
  const [form, setForm] = useState<Terms>(initial ?? defaults);
  const [packageKey, setPackageKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  function update<K extends keyof Terms>(key: K, value: Terms[K]) {
    setForm((old) => ({ ...old, [key]: value }));
  }
  function channelToggle(value: 'WEBSITE' | 'WHATSAPP') {
    setForm((old) => ({
      ...old,
      channels: old.channels.includes(value)
        ? old.channels.filter((x) => x !== value)
        : [...old.channels, value],
    }));
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const csrf = csrfProof();
      if (!csrf)
        throw new Error('Security token missing. Refresh and try again.');
      const payload = {
        ...form,
        allowances: {
          ...form.allowances,
          whatsappOutbound: form.channels.includes('WHATSAPP')
            ? (form.allowances.whatsappOutbound ?? 0)
            : 0,
        },
      };
      const response = await request<{ packageId: string; version: number }>(
        packageId ? `packages/${packageId}/versions` : 'packages',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf,
            'Idempotency-Key': stableIdempotencyKey(packageId ?? packageKey),
          },
          body: JSON.stringify(
            packageId ? payload : { ...payload, packageKey },
          ),
        },
      );
      setSaved(`Saved as version ${response.version}.`);
      clearIdempotencyKey(packageId ?? packageKey);
      router.push(`/admin/packages/${response.packageId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save package.');
    } finally {
      setBusy(false);
    }
  }
  const field = (label: string, key: keyof Terms, type = 'text') => (
    <label className="package-field">
      {label}
      <input
        required={key !== 'description'}
        type={type}
        value={String(form[key])}
        onChange={(e) => update(key, e.target.value as never)}
      />
    </label>
  );
  const numberField = (
    label: string,
    key:
      | 'pilotDays'
      | 'perRequestAiTokens'
      | 'aiInputTokens'
      | 'aiOutputTokens'
      | 'embeddingTokens'
      | 'whatsappOutbound',
  ) => (
    <label className="package-field">
      {label}
      <input
        type="number"
        min="0"
        step="1"
        required
        value={
          key === 'pilotDays' || key === 'perRequestAiTokens'
            ? String(form[key])
            : String(form.allowances[key])
        }
        onChange={(e) => {
          const n = Number(e.target.value);
          if (key === 'pilotDays' || key === 'perRequestAiTokens')
            update(key, n);
          else update('allowances', { ...form.allowances, [key]: n });
        }}
      />
    </label>
  );
  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">COMMERCIAL PACKAGES</p>
          <h1>{packageId ? 'New version' : 'Create package'}</h1>
          <p className="muted">
            Define commercial terms and usage allowances. Prices are exact NGN
            decimals.
          </p>
        </div>
        <a
          className="button"
          href={packageId ? `/admin/packages/${packageId}` : '/admin/packages'}
        >
          Cancel
        </a>
      </section>
      {error && (
        <div role="alert" className="notice notice-error">
          {error}
        </div>
      )}
      {saved && (
        <div role="status" className="notice">
          {saved}
        </div>
      )}
      <form className="package-form" onSubmit={submit}>
        {!packageId && (
          <section className="directory-section package-form-section">
            <h2>Basic information</h2>
            <label className="package-field">
              Package key
              <input
                required
                pattern="[a-z0-9][a-z0-9_-]{1,79}"
                maxLength={80}
                value={packageKey}
                onChange={(e) => setPackageKey(e.target.value)}
                aria-describedby="package-key-help"
              />
              <small id="package-key-help">
                Lowercase letters, numbers, underscores or hyphens.
              </small>
            </label>
            {field('Package name', 'name')}
            {field('Description', 'description')}
          </section>
        )}
        <section className="directory-section package-form-section">
          <h2>{packageId ? 'Version terms' : 'Commercial terms'}</h2>
          {packageId && field('Name', 'name')}
          {packageId && field('Description', 'description')}
          <label className="package-field">
            Exact price (NGN)
            <input
              required
              inputMode="decimal"
              pattern="(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?"
              value={form.price}
              onChange={(e) => update('price', e.target.value)}
            />
          </label>
          <label className="package-field">
            Billing period
            <select
              value={form.billingPeriod}
              onChange={(e) =>
                update(
                  'billingPeriod',
                  e.target.value as Terms['billingPeriod'],
                )
              }
            >
              <option value="PILOT">Pilot</option>
              <option value="MONTHLY">Monthly</option>
            </select>
          </label>
          {numberField('Duration in days', 'pilotDays')}
        </section>
        <section className="directory-section package-form-section">
          <h2>Supported channels</h2>
          <label>
            <input
              type="checkbox"
              checked={form.channels.includes('WEBSITE')}
              onChange={() => channelToggle('WEBSITE')}
            />{' '}
            Website chat
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.channels.includes('WHATSAPP')}
              onChange={() => channelToggle('WHATSAPP')}
            />{' '}
            WhatsApp
          </label>
        </section>
        <section className="directory-section package-form-section">
          <h2>Usage allowances</h2>
          {numberField('Monthly AI input tokens', 'aiInputTokens')}
          {numberField('Monthly AI output tokens', 'aiOutputTokens')}
          {numberField('Monthly embedding allowance', 'embeddingTokens')}
          {form.channels.includes('WHATSAPP') &&
            numberField(
              'Monthly WhatsApp outbound messages',
              'whatsappOutbound',
            )}
          {numberField('AI token ceiling per request', 'perRequestAiTokens')}
        </section>
        <section className="directory-section package-form-section">
          <h2>Support coverage</h2>
          <label className="package-field">
            Coverage details (JSON object)
            <textarea
              rows={4}
              value={JSON.stringify(form.supportCoverage, null, 2)}
              onChange={(e) => {
                try {
                  const parsed = JSON.parse(e.target.value);
                  if (
                    parsed &&
                    typeof parsed === 'object' &&
                    !Array.isArray(parsed)
                  )
                    update('supportCoverage', parsed);
                } catch {
                  /* keep last valid object until JSON is complete */
                }
              }}
            />
          </label>
          <div className="review-summary">
            <strong>Review summary</strong>
            <p>
              {form.name || 'Package'} · NGN {form.price || '0.00'} /{' '}
              {form.billingPeriod.toLowerCase()} ·{' '}
              {form.channels.join(' + ') || 'Select at least one channel'} ·{' '}
              {form.pilotDays} days
            </p>
          </div>
          <button
            className="button button-primary"
            disabled={busy || form.channels.length === 0}
          >
            {busy ? 'Saving…' : packageId ? 'Create version' : 'Create package'}
          </button>
        </section>
      </form>
    </>
  );
}

export function PackageDetail({ packageId }: { packageId: string }) {
  const [data, setData] = useState<{
    packageKey: string;
    status: string;
    versions: Version[];
    audit: Array<{
      operatorId: string | null;
      actor: string;
      action: string;
      summary: Record<string, unknown>;
      createdAt: string;
    }>;
  } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [operator, setOperator] = useState<Operator | null>(null);
  const load = useCallback(async () => {
    try {
      const [detail, principal] = await Promise.all([
        request<{
          packageKey: string;
          status: string;
          versions: Version[];
          audit: Array<{
            operatorId: string | null;
            actor: string;
            action: string;
            summary: Record<string, unknown>;
            createdAt: string;
          }>;
        }>(`packages/${packageId}`),
        request<Operator>('me'),
      ]);
      setData(detail);
      setOperator(principal);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load package.');
    }
  }, [packageId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  async function approve(version: Version) {
    if (
      !window.confirm(
        `Approve ${data?.packageKey} version ${version.version}? NGN ${version.price} / ${version.billingPeriod.toLowerCase()}, ${version.channels.join(' + ')}, ${version.pilotDays} days. Allowances: input ${version.allowances.aiInputTokens}, output ${version.allowances.aiOutputTokens}, shared embeddings ${version.allowances.embeddingTokens}, WhatsApp ${version.allowances.whatsappOutbound ?? 0}, per-request AI ceiling ${version.perRequestAiTokens}. Support: ${JSON.stringify(version.supportCoverage)}. Approval makes this version immutable and available for future offers.`,
      )
    )
      return;
    setBusy(version.id);
    setError('');
    try {
      const csrf = csrfProof();
      if (!csrf)
        throw new Error('Security token missing. Refresh and try again.');
      const requestId = stableIdempotencyKey(`approval:${version.id}`);
      if (
        new URLSearchParams(window.location.search).get('approval') !== 'ready'
      ) {
        const reauth = await request<{ authorizationUrl: string }>(
          `packages/${packageId}/versions/${version.id}/approval/reauth`,
          { method: 'POST', headers: { 'X-CSRF-Token': csrf } },
        );
        window.location.assign(reauth.authorizationUrl);
        return;
      }
      await request(`packages/${packageId}/versions/${version.id}/approve`, {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': requestId },
      });
      clearIdempotencyKey(`approval:${version.id}`);
      window.history.replaceState(null, '', `/admin/packages/${packageId}`);
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Approval could not be completed.',
      );
    } finally {
      setBusy('');
    }
  }
  if (error)
    return (
      <>
        <div className="notice notice-error" role="alert">
          {error}
        </div>
        <button className="button" onClick={() => void load()}>
          Retry
        </button>
      </>
    );
  if (!data) return <p className="muted">Loading package…</p>;
  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">COMMERCIAL PACKAGE</p>
          <h1>{data.packageKey}</h1>
          <p className="muted">Current status: {data.status}</p>
        </div>
        <div>
          <Link className="button" href="/admin/packages">
            All packages
          </Link>{' '}
          {operator?.permissions.includes('platform.package.version.create') &&
            operator.packageWritesEnabled && (
              <Link
                className="button button-primary"
                href={`/admin/packages/${packageId}/versions/new`}
              >
                Create version
              </Link>
            )}
        </div>
      </section>
      <section className="directory-section">
        <div className="section-heading">
          <h2>Version history</h2>
          <p className="muted">
            Approved versions remain immutable. Existing merchant offers keep
            their original snapshots.
          </p>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>Name</th>
                <th>Price</th>
                <th>Period</th>
                <th>Channels</th>
                <th>Status</th>
                <th>Created</th>
                <th>Approval</th>
              </tr>
            </thead>
            <tbody>
              {data.versions.map((version) => (
                <tr key={version.id}>
                  <td>{version.version}</td>
                  <td>
                    <strong>{version.name}</strong>
                    <small>{version.description}</small>
                    <small>
                      Input {version.allowances.aiInputTokens} · Output{' '}
                      {version.allowances.aiOutputTokens} · Embeddings{' '}
                      {version.allowances.embeddingTokens} · WhatsApp{' '}
                      {version.allowances.whatsappOutbound ?? 0} · Request
                      ceiling {version.perRequestAiTokens}
                    </small>
                    <small>
                      Support: {JSON.stringify(version.supportCoverage)}
                    </small>
                  </td>
                  <td>₦{version.price}</td>
                  <td>{version.billingPeriod}</td>
                  <td>{version.channels.join(', ')}</td>
                  <td>{version.status}</td>
                  <td>
                    {new Date(version.createdAt).toLocaleDateString('en-GB', {
                      timeZone: 'UTC',
                    })}
                  </td>
                  <td>
                    {version.status === 'DRAFT' &&
                    operator?.permissions.includes(
                      'platform.package.approve',
                    ) &&
                    operator.packageApprovalEnabled ? (
                      <button
                        className="button"
                        disabled={busy === version.id}
                        onClick={() => void approve(version)}
                      >
                        {busy === version.id ? 'Checking…' : 'Approve'}
                      </button>
                    ) : version.status === 'DRAFT' ? (
                      <span className="muted">
                        Approval disabled pending recent-auth configuration
                      </span>
                    ) : version.approvedAt ? (
                      new Date(version.approvedAt).toLocaleDateString('en-GB', {
                        timeZone: 'UTC',
                      })
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="section-heading">
          <h2>Approval policy</h2>
          <p className="muted">
            Approval uses a fresh identity-provider authentication and is
            enabled only for provisioned approvers in environments where
            recent-auth verification has passed. Confirm the provider setup in
            staging before enabling production approvals.
          </p>
        </div>
      </section>
      <section className="directory-section">
        <div className="section-heading">
          <h2>Approval history</h2>
          <p className="muted">
            Operator action events associated with this package.
          </p>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Action</th>
                <th>Operator</th>
                <th>Details</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {data.audit?.map((event, index) => (
                <tr key={`${event.action}-${event.createdAt}-${index}`}>
                  <td>{event.action}</td>
                  <td>{event.operatorId ?? event.actor}</td>
                  <td>{JSON.stringify(event.summary)}</td>
                  <td>
                    {new Date(event.createdAt).toLocaleString('en-GB', {
                      timeZone: 'UTC',
                    })}{' '}
                    UTC
                  </td>
                </tr>
              ))}
              {!data.audit?.length && (
                <tr>
                  <td colSpan={4} className="empty-state">
                    No browser operator actions recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
