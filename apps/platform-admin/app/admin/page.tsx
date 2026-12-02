'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';

type Operator = {
  id: string;
  email: string | null;
  displayName: string;
  preset: string;
  permissions: string[];
  expiresAt: string;
  invoiceReadEnabled?: boolean;
  financeReadEnabled?: boolean;
};
type Overview = {
  totalBusinesses: number;
  activeBusinesses: number;
  activePilots: number;
  pendingOffers: number;
  expiringPilots: number;
  outstandingInvoices: string;
  confirmedCollections: string;
  websiteBusinesses: number;
  whatsappConnectedBusinesses: number;
};
type Business = {
  id: string;
  name: string;
  industry: string | null;
  status: string;
  createdAt: string;
  packageName: string | null;
  commercialStatus: string | null;
  channels: string[] | null;
  websiteConfigured: boolean;
  whatsappConnected: boolean;
};
type Directory = {
  items: Business[];
  page: number;
  pageSize: number;
  total: number;
};

function csrfProof() {
  if (typeof document === 'undefined') return '';
  const prefix = document.cookie
    .split('; ')
    .find((item) => item.startsWith('__Host-kleva_platform_admin_csrf='))
    ?.slice('__Host-kleva_platform_admin_csrf='.length);
  const local = document.cookie
    .split('; ')
    .find((item) => item.startsWith('kleva_platform_admin_csrf='))
    ?.slice('kleva_platform_admin_csrf='.length);
  return prefix ?? local ?? '';
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, { cache: 'no-store' });
  if (response.status === 401) throw new Error('unauthorized');
  if (!response.ok) throw new Error('request_failed');
  return response.json() as Promise<T>;
}

function number(value: number | string | undefined) {
  const parsed = Number(value ?? 0);
  return new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 }).format(
    Number.isFinite(parsed) ? parsed : 0,
  );
}

function naira(value: string | undefined) {
  if (!value || !/^\d+(?:\.\d{1,2})?$/.test(value)) return '—';
  const [integer, fraction = ''] = value.split('.');
  return `₦${integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}

export default function AdminPage() {
  const router = useRouter();
  const [operator, setOperator] = useState<Operator | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const me = await getJson<Operator>('me');
      setOperator(me);
      const [summary, businesses] = await Promise.all([
        getJson<Overview>('overview'),
        getJson<Directory>(
          `businesses?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}&page=${page}&pageSize=20`,
        ),
      ]);
      setOverview(summary);
      setDirectory(businesses);
    } catch (cause) {
      if (cause instanceof Error && cause.message === 'unauthorized') {
        router.replace('/');
        return;
      }
      setError('Platform data could not be loaded. Refresh to try again.');
    } finally {
      setLoading(false);
    }
  }, [page, router, search, status]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function logout() {
    const csrf = csrfProof();
    if (!csrf) {
      setError('Your security token is missing. Refresh and try again.');
      return;
    }
    const response = await fetch('/api/admin/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-CSRF-Token': csrf },
    });
    if (response.ok) router.replace('/');
    else setError('Sign-out failed. Try again.');
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/admin">
          <span className="brand-mark small">K</span>
          <span>
            Kleva<span className="brand-sub">PLATFORM</span>
          </span>
        </a>
        <nav aria-label="Platform navigation">
          <p className="nav-label">WORKSPACE</p>
          <a className="nav-link active" href="/admin">
            <span aria-hidden="true">◫</span> Overview
          </a>
          <a className="nav-link" href="#businesses">
            <span aria-hidden="true">▦</span> Businesses
          </a>
          <p className="nav-label spaced">OPERATIONS</p>
          {operator?.permissions.includes('platform.package.read') ? (
            <Link className="nav-link" href="/admin/packages">
              <span aria-hidden="true">◷</span> Commercial Packages
            </Link>
          ) : (
            <span className="nav-link nav-disabled" aria-disabled="true">
              <span aria-hidden="true">◷</span> Commercial
            </span>
          )}
          {operator?.invoiceReadEnabled &&
          operator.permissions.includes('platform.invoice.read') ? (
            <Link className="nav-link" href="/admin/invoices">
              <span aria-hidden="true">▤</span> Invoices
            </Link>
          ) : null}
          {operator?.financeReadEnabled &&
          operator.permissions.includes('platform.finance.read') ? (
            <Link className="nav-link" href="/admin/finance">
              <span aria-hidden="true">⌁</span> Finance
            </Link>
          ) : (
            <span className="nav-link nav-disabled" aria-disabled="true">
              <span aria-hidden="true">⌁</span> Finance
            </span>
          )}
          <span className="nav-link nav-disabled" aria-disabled="true">
            <span aria-hidden="true">◉</span> System health
          </span>
          <div className="sidebar-note">
            <strong>Restricted access</strong>
            <p>
              Commercial and invoice actions require explicit operator
              permissions. Financial features remain disabled until their
              server-side rollout flags are enabled.
            </p>
          </div>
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
            Platform <span>/</span> Overview
          </div>
          <div className="operator-area">
            <div className="operator-avatar" aria-hidden="true">
              {operator?.displayName?.slice(0, 1) ?? '…'}
            </div>
            <div className="operator-name">
              {operator?.displayName ?? 'Loading operator'}
              <small>{operator?.preset?.replaceAll('_', ' ') ?? ' '}</small>
            </div>
            <button className="button button-quiet" onClick={logout}>
              Sign out
            </button>
          </div>
        </header>
        <section className="page-heading">
          <div>
            <p className="eyebrow">PLATFORM OPERATIONS</p>
            <h1>Overview</h1>
            <p className="muted">
              A current view of merchant onboarding and commercial activity.
            </p>
          </div>
          <button
            className="button button-secondary"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh data'}
          </button>
        </section>

        {error && (
          <div className="notice notice-error" role="alert">
            {error}
          </div>
        )}
        <section className="metric-grid" aria-label="Platform summary">
          {[
            ['Registered businesses', overview?.totalBusinesses, true],
            ['Active businesses', overview?.activeBusinesses, true],
            [
              'Active pilots',
              overview?.activePilots,
              operator?.permissions.includes('platform.commercial.read'),
            ],
            [
              'Pending offers',
              overview?.pendingOffers,
              operator?.permissions.includes('platform.commercial.read'),
            ],
            [
              'Expiring in 30 days',
              overview?.expiringPilots,
              operator?.permissions.includes('platform.commercial.read'),
            ],
            ['Website configured', overview?.websiteBusinesses, true],
            ['Verified WhatsApp', overview?.whatsappConnectedBusinesses, true],
          ]
            .filter(([, , visible]) => visible)
            .map(([label, value]) => (
              <article className="metric" key={String(label)}>
                <p>{label}</p>
                <strong>
                  {loading && value === undefined
                    ? '—'
                    : number(value as number | string | undefined)}
                </strong>
                <span className="metric-foot">Authoritative records</span>
              </article>
            ))}
        </section>
        <section className="metric-strip">
          {operator?.permissions.includes('platform.finance.read') && (
            <div>
              <span>Confirmed collections</span>
              <strong>{naira(overview?.confirmedCollections)}</strong>
              <small>Confirmed payments only</small>
            </div>
          )}
          <div>
            <span>Business directory</span>
            <strong>{number(directory?.total)}</strong>
            <small>Matching businesses</small>
          </div>
          <div>
            <span>Data access</span>
            <strong>Controlled actions</strong>
            <small>
              Invoice access follows explicit permissions and rollout flags
            </small>
          </div>
        </section>

        <section className="directory-section" id="businesses">
          <div className="section-heading">
            <div>
              <h2>Businesses</h2>
              <p className="muted">
                Merchant-level status and channel readiness. Customer
                conversations are not shown.
              </p>
            </div>
          </div>
          <div className="table-toolbar">
            <label className="search-field">
              <span className="sr-only">Search businesses</span>
              <span aria-hidden="true">⌕</span>
              <input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                placeholder="Search business or industry"
              />
            </label>
            <label className="filter-field">
              <span className="sr-only">Filter by status</span>
              <select
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value);
                  setPage(1);
                }}
              >
                <option value="ALL">All statuses</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="suspended">Suspended</option>
              </select>
            </label>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Status</th>
                  <th>Commercial</th>
                  <th>Website</th>
                  <th>WhatsApp</th>
                  <th>Registered</th>
                </tr>
              </thead>
              <tbody>
                {directory?.items.map((business) => (
                  <tr key={business.id}>
                    <td>
                      <strong>{business.name}</strong>
                      <small>{business.industry || 'Industry not set'}</small>
                    </td>
                    <td>
                      <span
                        className={`status status-${business.status.toLowerCase()}`}
                      >
                        {business.status}
                      </span>
                    </td>
                    <td>
                      {business.packageName ? (
                        <>
                          <strong>{business.packageName}</strong>
                          <small>
                            {business.commercialStatus ?? 'No active agreement'}
                          </small>
                        </>
                      ) : (
                        <span className="muted">No package</span>
                      )}
                    </td>
                    <td>
                      <span
                        className={
                          business.websiteConfigured
                            ? 'channel-ready'
                            : 'channel-pending'
                        }
                      >
                        {business.websiteConfigured
                          ? 'Configured'
                          : 'Not configured'}
                      </span>
                    </td>
                    <td>
                      <span
                        className={
                          business.whatsappConnected
                            ? 'channel-ready'
                            : 'channel-pending'
                        }
                      >
                        {business.whatsappConnected
                          ? 'Connected'
                          : 'Not connected'}
                      </span>
                    </td>
                    <td>
                      {new Date(business.createdAt).toLocaleDateString(
                        'en-GB',
                        {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          timeZone: 'UTC',
                        },
                      )}
                    </td>
                  </tr>
                ))}
                {!loading && !directory?.items.length && (
                  <tr>
                    <td className="empty-state" colSpan={6}>
                      No businesses match these filters.
                    </td>
                  </tr>
                )}
                {loading && !directory && (
                  <tr>
                    <td className="empty-state" colSpan={6}>
                      Loading business directory…
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <footer className="table-footer">
            <span>
              {directory
                ? `${(directory.page - 1) * directory.pageSize + (directory.items.length ? 1 : 0)}–${Math.min(directory.page * directory.pageSize, directory.total)} of ${directory.total}`
                : '—'}
            </span>
            <div>
              <button
                className="button button-secondary"
                onClick={() => setPage((value) => Math.max(1, value - 1))}
                disabled={page <= 1 || loading}
              >
                Previous
              </button>
              <span className="page-number">Page {page}</span>
              <button
                className="button button-secondary"
                onClick={() => setPage((value) => value + 1)}
                disabled={
                  !directory ||
                  page * directory.pageSize >= directory.total ||
                  loading
                }
              >
                Next
              </button>
            </div>
          </footer>
        </section>
        <footer className="page-footer">
          Operator access expires{' '}
          {operator
            ? new Date(operator.expiresAt).toLocaleTimeString('en-GB', {
                hour: '2-digit',
                minute: '2-digit',
              })
            : '—'}{' '}
          · Times in UTC
        </footer>
      </main>
    </div>
  );
}
