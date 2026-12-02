# Platform administration foundation

## Scope

This increment adds a separate `apps/platform-admin` Next.js application and a restricted NestJS `/platform/admin` namespace. It provides Google OIDC operator sign-in, an operator identity/session store, a read-only platform overview and a paginated business directory. It does not implement the full administration and commercial workflows in PILOT-001.

## Authentication and session boundary

An operator must be explicitly provisioned by the CLI with the OIDC issuer and immutable subject. Verified OIDC email is required at sign-in but email or domain never grants access. Login attempts bind state, nonce and PKCE verifier in PostgreSQL and to an HttpOnly browser binding cookie; callback attempts are consumed once. Admin sessions are random opaque values with only SHA-256 digests stored in PostgreSQL, an 8-hour expiry, a separate CSRF digest and separate `__Host-` cookies when HTTPS is configured. The CSRF cookie is readable by same-origin application JavaScript so each mutation can copy it into an explicit `X-CSRF-Token` header. Neither the Nest guard nor the Next.js BFF treats the automatically attached cookie as proof. The BFF also requires the exact configured origin and forwards only the allowlisted route, same-origin cookies and validated CSRF header. Merchant cookies and sessions are not accepted on operator endpoints. Revoking an operator invalidates all active sessions.

## Database authorization boundary

The additive migrations create forced-RLS operator, attempt, session, audit, package-receipt, invoice reauthentication and invoice-proof records. Direct runtime table access is not granted. Narrow `SECURITY DEFINER` functions use fixed search paths and re-check the runtime role, persisted active operator session and required permission. Read functions return only commercial/finance metadata and do not return customer conversations, provider credentials or merchant documents. Finance, payment and reconciliation values are separately permissioned.

Existing commercial SQL functions authorize individual PostgreSQL logins via `pg_has_role(session_user, ...)`. The app does not pass browser-supplied actor IDs and does not impersonate an operator through `SET ROLE` or an application setting. The reviewed package and invoice write bridges derive actors from persisted operator sessions; offer management, payment records, entitlements, activation and capacity changes remain on the restricted CLI.

## Threat model and current permissions

Trust boundaries are: Google OIDC callback to the Nest identity bridge; opaque operator session cookie to Nest; the same-origin Next.js BFF to Nest; and Nest's restricted runtime role to fixed PostgreSQL functions. Threats include merchant-session confusion, unprovisioned identity access, callback replay, CSRF, cross-origin requests, arbitrary BFF destinations/routes, browser-supplied actor spoofing, runtime-role privilege escalation, stale/revoked operator access, and exposure of merchant or customer secrets. Controls include issuer/subject allowlisting, verified email, state/nonce/PKCE, single-use DB attempts, separate opaque operator sessions, active-session checks in SQL functions, exact origin allowlisting, route allowlists, forced RLS and no direct runtime table access. Package and invoice writes are limited to feature-gated, action-specific, actor-attributed routes.

Current CLI-provisioned permission presets from migration `1760000000039`:

| Preset               | Current grants                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `PLATFORM_ADMIN`     | Overview, business, commercial, finance, usage, operations, audit, support management, operator management and notification management |
| `COMMERCIAL_MANAGER` | Overview, business, commercial read and audit                                                                                          |
| `FINANCE_OFFICER`    | Overview, business, commercial read, finance read and audit                                                                            |
| `SUPPORT_OPERATOR`   | Overview, business, support management and audit                                                                                       |
| `READ_ONLY_AUDITOR`  | Overview, business, commercial read, finance read, usage read, operations read and audit                                               |

These are identity permissions, not authorization for the individually authorized commercial SQL operator functions. Those functions continue to require individual PostgreSQL operator group membership. Package and invoice permissions are assigned explicitly; existing operators are not automatically granted them. Payment record/confirm/reverse roles and finance reviewer workflows remain out of scope.

## Local setup

Configure the backend with:

```dotenv
PLATFORM_ADMIN_PUBLIC_ORIGIN=http://localhost:3004
PLATFORM_ADMIN_REDIRECT_URI=http://localhost:3004/platform/admin/auth/callback
PLATFORM_ADMIN_ALLOWED_ORIGINS=
```

The same Google OIDC issuer/client used by Nest must authorize the exact admin redirect URI. Keep the client secret only in the backend environment. Configure `apps/platform-admin/.env.local` from its example with `PLATFORM_ADMIN_BACKEND_ORIGIN` pointing to Nest. Run `npm run platform-admin:dev`; the app listens on 3004, merchant dashboard on 3001 and Nest on its configured `PORT`.

Apply migrations with the migration credential, then provision an operator only through `npm run platform-admin:operator -- provision ...`. Use `... revoke <operator-uuid>` for revocation. No credentials are seeded. Treat the migration-role credential as a recovery secret and never configure it in the Next.js application.

## Initial PLATFORM-001 foundation checkpoint (2026-11-27)

Locally verified: Nest build, Next.js production build and TypeScript checks for the new application. Disposable PostgreSQL migration, RLS/function permissions, revocation, OIDC callback, and browser login have not been exercised in this environment because PostgreSQL/Docker is unavailable. Commercial/finance browser workflows, support ownership, notification intents, operational health, audit search, widget-install evidence and browser acceptance are still outstanding. Google Workspace MFA policy, legal/commercial terms, payment evidence, real support coverage and expiry restrictions remain deployment/product-owner decisions. PILOT-001 and QA-002 remain open.

## PLATFORM-001 Phase 3 recovery checkpoint (2026-11-28)

The reviewed baseline was `e59f679bd002ec8105b836c18265519d1c28e053`. This checkpoint restores a repeatable disposable integration environment and fixes defects found by real PostgreSQL runs. See [integration environment setup](integration-environment.md).

An additive migration, `1760000000042-IntegrationRegressionFixes`, fixes ambiguous `operator_id` use in operator revocation, unqualified crawl-source/run identifiers, return-type mismatches in website page listing, and the `status` output-variable ambiguity in page publication. It preserves the prior authorization rules, ownership checks, grants, RLS and tenant fences. The analytics integration fixture now inserts its legacy timezone-less message timestamps in UTC, matching the analytics function's explicit UTC interpretation.

The platform-admin BFF still exposes only the existing read routes and logout. It now rejects malformed dynamic route segments, bounds request bodies to 32 KiB, validates optional JSON object bodies and content type, forwards the parsed body only to allowlisted POST routes, applies a bounded upstream timeout, and continues to require exact Origin plus explicit CSRF header. Eight BFF tests cover allowlisting, origin and CSRF rejection, body forwarding, malformed/oversized payloads, cookies and route segment validation.

**Commercial and financial browser writes remain disabled.** Existing commercial mutation functions authorize individual PostgreSQL operator logins with `pg_has_role(session_user, ...)`; the HTTP runtime must not inherit those grants. A database-verified write bridge, action-specific permission provisioning, provider-verified recent authentication, durable web idempotency receipts and transactionally attributed audit events are not yet implemented. No browser route or UI action was added that claims to perform those mutations. Continue using existing restricted operator CLI commands only.

Local verification on PostgreSQL 18 plus loopback Redis: full integration suite **26 suites / 151 tests passed**, including migration rollback/reapply, platform admin, commercial pilot, Paystack, website knowledge and analytics. Backend unit suite **38 suites / 179 tests passed**. Nest build and final backend lint passed. Platform admin tests **8 passed**, typecheck, lint and production build passed. Merchant dashboard tests **12 files / 41 tests passed**, typecheck, lint and production build passed. Merchant dashboard Playwright browser suite **26 passed**. The two tests initially exposed competing page alerts; assertions were scoped to the intended alert and the complete suite then passed.

This is a local verification record, not a staging or browser OIDC acceptance. Docker was unavailable, so PostgreSQL 16 Compose parity was not run; exact-version local PostgreSQL 16, staging operator OIDC, recent-auth evidence, package write UI, commercial offer/invoice/payment/entitlement browser workflows, audit search and remaining support/notification/operations work remain open. PLATFORM-001, PILOT-001 and QA-002 remain IN_PROGRESS/NOT_STARTED as recorded in the tracker.

## Commercial package administration (2026-11-29)

The package-management browser feature is now implemented behind explicit operator permissions and opt-in feature flags. This section supersedes the Phase 3 statement above that browser commercial writes were still disabled; the earlier paragraph remains as a historical checkpoint. Package administration does not create merchant offers, invoices or entitlements and does not activate subscriptions or AI.

### Permissions and database boundary

Migration `1760000000043-PlatformPackageAdministration` adds four independently assigned permissions: `platform.package.read`, `platform.package.create`, `platform.package.version.create`, and `platform.package.approve`. Existing operator permissions are not backfilled. The restricted `platform:operator permissions-set <operator-uuid> <comma-separated-permissions>` command updates an allowlisted assignment and revokes all of that operator's current sessions. Provisioning presets retain their old behavior.

The Nest HTTP runtime does not join any `kleva_commercial_*` PostgreSQL operator group. It can call only narrow package read, mutation and reauthentication functions. The mutation bridge rejects non-`kleva_runtime_*` database sessions, looks up the actor from the active persisted platform session, and checks active operator state, expiry and the action permission. It locks the operator and then the active session before mutation; the permission-set operation locks the same operator before revoking sessions. This makes permission changes serialize with in-flight mutations. Existing CLI functions still derive their actor from `session_user` and check the individual commercial package-manager group.

Forced-RLS action-receipt, reauthentication-attempt and proof tables have migration-only table policies and no runtime direct table grants. Their SECURITY DEFINER entry points have fixed search paths and restricted execution grants. Package mutation, idempotency receipt, package audit event and proof consumption run in one PostgreSQL transaction. A unique `(operator_id, action, request_id)` key handles concurrent retries. Reusing a key with a different canonical JSON payload returns conflict; a matching retry checks current authorization before returning its recorded result.

### API and dashboard

The operator UI lives at `/admin/packages`, `/admin/packages/new`, and `/admin/packages/:packageId`. Its allowlisted Next.js BFF routes map to:

- `GET /platform/admin/packages` — filtered, bounded package listing.
- `GET /platform/admin/packages/:packageId` — package details and version history.
- `GET /platform/admin/packages/:packageId/versions` and `/audit` — version and attributed audit history.
- `POST /platform/admin/packages` — create package and draft version 1.
- `POST /platform/admin/packages/:packageId/versions` — create the next immutable-history draft version.
- `POST /platform/admin/packages/:packageId/versions/:versionId/approval/reauth` — begin approval reauthentication.
- `POST /platform/admin/packages/:packageId/versions/:versionId/approve` — approve the eligible current draft.

Mutations preserve exact-origin and explicit CSRF checks, bounded JSON, UUID path validation and UUIDv4 idempotency keys. The BFF accepts a proof only from the short-lived HttpOnly approval cookie and forwards it in a server-created header; it drops the cookie after approval. There is no arbitrary proxy or caller-supplied actor field. UI forms validate package terms, preserve drafts after recoverable failures, prevent repeated submission and render persisted API responses. Approved versions are read-only; approval first displays the terms and then requires recent authentication.

### Recent authentication and rollout

Approval creates a one-use attempt bound in PostgreSQL to operator, current session, package and version. The OIDC request asks for `max_age=0`, `prompt=login` and essential `auth_time`, while continuing to validate issuer, subject, state, nonce and PKCE. A callback must match the original immutable issuer/subject and have an `auth_time` no older than five minutes and no more than 30 seconds in the future. Only a digest of the random two-minute approval proof is stored; it is bound to the same session, operator, package, version and approval action, locked and consumed in the transaction. Replay, identity switching, expired attempts and stale versions fail closed.

Browser mutations are disabled unless configured explicitly:

```dotenv
PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED=true
PLATFORM_ADMIN_PACKAGE_RECENT_AUTH_ENABLED=true
PLATFORM_ADMIN_PACKAGE_APPROVAL_ENABLED=true
```

All defaults are false; approval is effectively enabled only when all three are true. Flags are rollout controls, not authorization. Keep approval disabled in production until the real configured identity provider has passed a staging test proving that its fresh-auth callback returns the validated `auth_time` claim. The controlled local OIDC fixture verifies the code path, but does not prove Google tenant/app configuration or staging behavior. Operators still need an explicit action permission, independent of the flags.

### Operator guide

1. Provision or identify an operator through the existing restricted CLI, then assign only the needed package permissions using `npm run platform-admin:operator -- permissions-set <operator-uuid> platform.package.read,platform.package.create,platform.package.version.create,platform.package.approve`. Permission changes terminate existing operator sessions; sign in again.
2. Enable package writes in a controlled environment using the server-only feature flags above. Configure the provider's exact `/platform/admin/auth/callback` redirect and test recent authentication before enabling approval.
3. Open **Commercial Packages** in the platform administration app. Create a package with exact NGN price, supported channels, allowances and support coverage. A package begins as draft; creation does not publish or sell it.
4. Open the package, inspect the history and create a new version to change terms. Only the current eligible draft can be approved. Approval fixes that version; create a later version to propose changed terms.
5. Review the package audit list to verify the actual platform operator actor and recorded operation. Do not infer merchant assignment, payment, entitlement or AI activation from package approval.

### Verification and remaining gates

On 2026-11-29, the controlled PostgreSQL 18 integration environment passed migration application, package DB authorization, direct-table/internal-function denial, duplicate/concurrent idempotency, serialized version allocation, OIDC freshness, subject-switch/replay/wrong-resource proof rejection, approval immutability, audit attribution, permission revocation, expired/revoked-session denial, and rollback/reapply. The full integration run passed **28 suites / 158 tests**; backend unit tests passed **38 suites / 180 tests**. The controlled-OIDC platform-admin browser acceptance passed **1 suite / 1 journey**, covering package create/version/approval, fresh authentication, persisted audit attribution, approved-version immutability, readonly-operator rejection and revoked-session denial. Platform-admin tests passed **13 tests**; Nest and platform-admin builds, backend/platform-admin lint and platform-admin typecheck passed. The unchanged merchant dashboard also passed **41 unit tests / 12 files**, **26 Playwright tests**, typecheck, lint and production build. PostgreSQL 16 Compose parity and a real provider staging test remain outstanding; Docker was unavailable locally. Package functionality is not a PLATFORM-001 completion signal; merchant offers and all PILOT-001/QA-002 gates remain separate.

## Invoice administration and finance visibility (2026-11-29)

Migration `1760000000044` adds invoice-specific permissions without upgrading existing operators automatically: `platform.invoice.read`, `platform.invoice.create`, `platform.invoice.issue`, `platform.payment.read`, and `platform.billing.reconciliation.read`. Finance totals remain separately controlled by `platform.finance.read`. Assign only an explicitly reviewed set with `npm run platform-admin:operator -- permissions-set <operator-uuid> <comma-separated-permissions>`; assignment revokes the operator's active sessions. Runtime SQL re-checks the persisted active session and exact permission on every request.

The platform app includes `/admin/invoices`, `/admin/invoices/new`, `/admin/invoices/:invoiceId`, and `/admin/finance`. Invoice creation is available only for eligible commercial agreements, and the database derives amount and currency from immutable agreed terms. New invoices remain drafts. Issuing a draft requires action-specific permission, recent Google authentication bound to the exact invoice snapshot, and a second server-side eligibility check. Both mutations use UUIDv4 idempotency keys and transactional action receipts plus audit records. Existing restricted PostgreSQL CLI commands continue through wrappers over the same actor-aware invariant functions.

Invoice and payment visibility are separate. Invoice readers can see agreement and obligation data; paid/outstanding balances and payment history require payment-read permission, and provider reconciliation states require reconciliation-read permission. Finance overview separates issued invoice value, confirmed collections, outstanding/overdue amounts and counts. Pending reconciliation is included only with its separate permission. Figures are in NGN and confirmed payments come from the commercial ledger; a checkout attempt is not a payment confirmation.

All new financial surface flags default to `false`: `PLATFORM_ADMIN_INVOICE_READ_ENABLED`, `PLATFORM_ADMIN_INVOICE_CREATE_ENABLED`, `PLATFORM_ADMIN_INVOICE_ISSUE_ENABLED`, `PLATFORM_ADMIN_INVOICE_RECENT_AUTH_ENABLED`, `PLATFORM_ADMIN_PAYMENT_READ_ENABLED`, `PLATFORM_ADMIN_RECONCILIATION_READ_ENABLED`, and `PLATFORM_ADMIN_FINANCE_READ_ENABLED`. Issue remains unavailable unless issue and recent-auth flags are both true. Enable each surface only after migration, disposable integration and controlled OIDC staging validation. This milestone does not grant runtime commercial operator groups or add payment confirmation, refunds, entitlement changes or activation actions.
