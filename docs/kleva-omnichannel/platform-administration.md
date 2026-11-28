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

## PLATFORM-001 Phase 2 checkpoint (2026-11-28)

The reviewed baseline is `2b6024f`. The disposable PostgreSQL endpoint at `127.0.0.1:5432` did not accept connections and Docker Desktop was unavailable in this environment; Redis was not reachable for the disposable integration suite. Therefore no migration, database write bridge, financial mutation, or integration-verification claim is made. Browser write feature flags remain effectively disabled because no write routes are registered. Continue using the existing restricted CLI until a reviewed database authorization bridge passes disposable-database tests. Do not enable finance or commercial browser writes based only on unit tests.

This checkpoint strengthens the first prerequisite: platform POST requests require a valid 43-character token supplied explicitly in `X-CSRF-Token`, alongside an exact allowlisted `Origin` and active operator session. Cookie-only proofs are rejected at both the BFF and API guard. The submitted token is still checked against the current session digest in PostgreSQL. Logout is the only current browser mutation; no financial or commercial write endpoint was added.

Verified in this checkpoint: `npm test -- --runInBand` (38 suites, 179 tests), `npm run test:integration -- --runTestsByPath test/integration/baseline-safety.spec.ts` (8 tests), focused platform-admin proxy tests (5 tests), focused Nest operator-auth tests (5 tests), `npm run build`, `npm run lint:check`, `npm run platform-admin:typecheck`, `npm run platform-admin:lint` and `npm run platform-admin:build`. These are unit/build checks, not PostgreSQL write-authorization or browser OIDC evidence.

The attempted disposable service checks were `pg_isready -h 127.0.0.1 -p 5432`, `redis-cli -h 127.0.0.1 -p 6379 ping`, and `docker info`; PostgreSQL did not accept connections, Redis was inaccessible, and Docker Desktop's socket was unavailable. Integration suites that require disposable PostgreSQL/Redis, database migrations, browser OIDC, and end-to-end financial workflows remain blocked on that local test infrastructure.
