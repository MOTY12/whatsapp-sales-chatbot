# Platform administration foundation

## Scope

This increment adds a separate `apps/platform-admin` Next.js application and a restricted NestJS `/platform/admin` namespace. It provides Google OIDC operator sign-in, an operator identity/session store, a read-only platform overview and a paginated business directory. It does not implement the full administration and commercial workflows in PILOT-001.

## Authentication and session boundary

An operator must be explicitly provisioned by the CLI with the OIDC issuer and immutable subject. Verified OIDC email is required at sign-in but email or domain never grants access. Login attempts bind state, nonce and PKCE verifier in PostgreSQL and to an HttpOnly browser binding cookie; callback attempts are consumed once. Admin sessions are random opaque values with only SHA-256 digests stored in PostgreSQL, an 8-hour expiry, a separate CSRF digest and separate `__Host-` cookies when HTTPS is configured. The CSRF cookie is readable by same-origin application JavaScript so each mutation can copy it into an explicit `X-CSRF-Token` header. Neither the Nest guard nor the Next.js BFF treats the automatically attached cookie as proof. The BFF also requires the exact configured origin and forwards only the allowlisted route, same-origin cookies and validated CSRF header. Merchant cookies and sessions are not accepted on operator endpoints. Revoking an operator invalidates all active sessions.

## Database authorization boundary

The additive `PlatformAdminReadOnly1760000000039` migration creates forced-RLS operator, attempt, session and audit tables. Direct runtime table access is not granted. Narrow `SECURITY DEFINER` functions are executable by the runtime role and check both `session_user` runtime-role naming and current database session/permission state. Read functions have fixed search paths and return only platform business-level metadata; they do not return customer conversations, provider credentials or merchant documents. Finance and commercial aggregates are omitted unless the active operator has the corresponding read permission.

Existing commercial SQL functions authorize individual PostgreSQL logins via `pg_has_role(session_user, ...)`. This app does not pass browser-supplied actor IDs and does not attempt to impersonate an operator through `SET ROLE` or an application setting. Browser commercial/financial writes are therefore intentionally not implemented; continue using the restricted operator CLI. A future write bridge needs a separate security review, individual actor attribution, recent-auth checks and migration/integration evidence before any write route is added.

## Threat model and current permissions

Trust boundaries are: Google OIDC callback to the Nest identity bridge; opaque operator session cookie to Nest; the same-origin Next.js BFF to Nest; and Nest's restricted runtime role to fixed PostgreSQL functions. Threats include merchant-session confusion, unprovisioned identity access, callback replay, CSRF, cross-origin requests, arbitrary BFF destinations/routes, browser-supplied actor spoofing, runtime-role privilege escalation, stale/revoked operator access, and exposure of merchant or customer secrets. Existing controls include issuer/subject allowlisting, verified email, state/nonce/PKCE, single-use DB attempts, separate opaque operator sessions, active-session checks in SQL functions, exact origin allowlisting, route allowlists, forced RLS and no direct runtime table access. Browser writes are not enabled; the current CSRF proof change requires the explicit header and does not add a DB privilege.

Current CLI-provisioned permission presets from migration `1760000000039`:

| Preset | Current grants |
| --- | --- |
| `PLATFORM_ADMIN` | Overview, business, commercial, finance, usage, operations, audit, support management, operator management and notification management |
| `COMMERCIAL_MANAGER` | Overview, business, commercial read and audit |
| `FINANCE_OFFICER` | Overview, business, commercial read, finance read and audit |
| `SUPPORT_OPERATOR` | Overview, business, support management and audit |
| `READ_ONLY_AUDITOR` | Overview, business, commercial read, finance read, usage read, operations read and audit |

These are identity permissions, not authorization for the existing commercial SQL operator functions. Those functions continue to require individual PostgreSQL operator group membership. No operator receives new grants automatically in this checkpoint. Before any browser write bridge, replace broad mutation permissions with action-specific permissions (including separate finance record/confirm/reverse and finance reviewer roles), add recent-auth proof with replay protection, derive actor identity from the active DB session, audit each action transactionally and verify runtime-role direct table access is denied in disposable PostgreSQL.

## Local setup

Configure the backend with:

```dotenv
PLATFORM_ADMIN_PUBLIC_ORIGIN=http://localhost:3004
PLATFORM_ADMIN_REDIRECT_URI=http://localhost:3004/platform/admin/auth/callback
PLATFORM_ADMIN_ALLOWED_ORIGINS=
```

The same Google OIDC issuer/client used by Nest must authorize the exact admin redirect URI. Keep the client secret only in the backend environment. Configure `apps/platform-admin/.env.local` from its example with `PLATFORM_ADMIN_BACKEND_ORIGIN` pointing to Nest. Run `npm run platform-admin:dev`; the app listens on 3004, merchant dashboard on 3001 and Nest on its configured `PORT`.

Apply migrations with the migration credential, then provision an operator only through `npm run platform-admin:operator -- provision ...`. Use `... revoke <operator-uuid>` for revocation. No credentials are seeded. Treat the migration-role credential as a recovery secret and never configure it in the Next.js application.

## Verification status and follow-up

Locally verified: Nest build, Next.js production build and TypeScript checks for the new application. Disposable PostgreSQL migration, RLS/function permissions, revocation, OIDC callback, and browser login have not been exercised in this environment because PostgreSQL/Docker is unavailable. Commercial/finance browser workflows, support ownership, notification intents, operational health, audit search, widget-install evidence and browser acceptance are still outstanding. Google Workspace MFA policy, legal/commercial terms, payment evidence, real support coverage and expiry restrictions remain deployment/product-owner decisions. PILOT-001 and QA-002 remain open.

## PLATFORM-001 Phase 3 recovery checkpoint (2026-11-28)

The reviewed baseline was `e59f679bd002ec8105b836c18265519d1c28e053`. This checkpoint restores a repeatable disposable integration environment and fixes defects found by real PostgreSQL runs. See [integration environment setup](integration-environment.md).

An additive migration, `1760000000042-IntegrationRegressionFixes`, fixes ambiguous `operator_id` use in operator revocation, unqualified crawl-source/run identifiers, return-type mismatches in website page listing, and the `status` output-variable ambiguity in page publication. It preserves the prior authorization rules, ownership checks, grants, RLS and tenant fences. The analytics integration fixture now inserts its legacy timezone-less message timestamps in UTC, matching the analytics function's explicit UTC interpretation.

The platform-admin BFF still exposes only the existing read routes and logout. It now rejects malformed dynamic route segments, bounds request bodies to 32 KiB, validates optional JSON object bodies and content type, forwards the parsed body only to allowlisted POST routes, applies a bounded upstream timeout, and continues to require exact Origin plus explicit CSRF header. Eight BFF tests cover allowlisting, origin and CSRF rejection, body forwarding, malformed/oversized payloads, cookies and route segment validation.

**Commercial and financial browser writes remain disabled.** Existing commercial mutation functions authorize individual PostgreSQL operator logins with `pg_has_role(session_user, ...)`; the HTTP runtime must not inherit those grants. A database-verified write bridge, action-specific permission provisioning, provider-verified recent authentication, durable web idempotency receipts and transactionally attributed audit events are not yet implemented. No browser route or UI action was added that claims to perform those mutations. Continue using existing restricted operator CLI commands only.

Local verification on PostgreSQL 18 plus loopback Redis: full integration suite **26 suites / 151 tests passed**, including migration rollback/reapply, platform admin, commercial pilot, Paystack, website knowledge and analytics. Backend unit suite **38 suites / 179 tests passed**. Nest build and final backend lint passed. Platform admin tests **8 passed**, typecheck, lint and production build passed. Merchant dashboard tests **12 files / 41 tests passed**, typecheck, lint and production build passed. Merchant dashboard Playwright browser suite **26 passed**. The two tests initially exposed competing page alerts; assertions were scoped to the intended alert and the complete suite then passed.

This is a local verification record, not a staging or browser OIDC acceptance. Docker was unavailable, so PostgreSQL 16 Compose parity was not run; exact-version local PostgreSQL 16, staging operator OIDC, recent-auth evidence, package write UI, commercial offer/invoice/payment/entitlement browser workflows, audit search and remaining support/notification/operations work remain open. PLATFORM-001, PILOT-001 and QA-002 remain IN_PROGRESS/NOT_STARTED as recorded in the tracker.
