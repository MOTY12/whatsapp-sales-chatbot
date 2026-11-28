# Platform administration foundation

## Scope

This increment adds a separate `apps/platform-admin` Next.js application and a restricted NestJS `/platform/admin` namespace. It provides Google OIDC operator sign-in, an operator identity/session store, a read-only platform overview and a paginated business directory. It does not implement the full administration and commercial workflows in PILOT-001.

## Authentication and session boundary

An operator must be explicitly provisioned by the CLI with the OIDC issuer and immutable subject. Verified OIDC email is required at sign-in but email or domain never grants access. Login attempts bind state, nonce and PKCE verifier in PostgreSQL and to an HttpOnly browser binding cookie; callback attempts are consumed once. Admin sessions are random opaque values with only SHA-256 digests stored in PostgreSQL, an 8-hour expiry, a separate CSRF digest and separate `__Host-` cookies when HTTPS is configured. Merchant cookies and sessions are not accepted on operator endpoints. Revoking an operator invalidates all active sessions.

## Database authorization boundary

The additive `PlatformAdminReadOnly1760000000039` migration creates forced-RLS operator, attempt, session and audit tables. Direct runtime table access is not granted. Narrow `SECURITY DEFINER` functions are executable by the runtime role and check both `session_user` runtime-role naming and current database session/permission state. Read functions have fixed search paths and return only platform business-level metadata; they do not return customer conversations, provider credentials or merchant documents. Finance and commercial aggregates are omitted unless the active operator has the corresponding read permission.

Existing commercial SQL functions authorize individual PostgreSQL logins via `pg_has_role(session_user, ...)`. This app does not pass browser-supplied actor IDs and does not attempt to impersonate an operator through `SET ROLE` or an application setting. Browser commercial/financial writes are therefore intentionally not implemented; continue using the restricted operator CLI. A future write bridge needs a separate security review, individual actor attribution, recent-auth checks and migration/integration evidence before any write route is added.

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
