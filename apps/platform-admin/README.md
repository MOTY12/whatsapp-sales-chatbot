# Kleva platform administration

This is a separate Next.js application for internal platform operators. It exposes a read-only overview and business directory, package administration, and a gated invoice/finance workspace. Financial mutations are authorized by fixed database functions against the persisted operator session; the browser cannot supply an actor ID.

## Local configuration

Copy `.env.example` to `.env.local`. Set `PLATFORM_ADMIN_BACKEND_ORIGIN` to the NestJS origin and set `PLATFORM_ADMIN_PUBLIC_ORIGIN` plus `PLATFORM_ADMIN_REDIRECT_URI` in the backend environment to this app's origin and `/platform/admin/auth/callback`. The merchant OIDC issuer, client ID and secret must also be configured in Nest. Add the exact admin redirect URI to the Google OAuth client's authorized redirect URIs. Do not put OIDC secrets in this app's environment.

Start the backend with its normal root command, then run `npm run platform-admin:dev` from the repository root. The admin app uses port 3004; the merchant dashboard uses 3001; Nest uses the configured `PORT`. `PLATFORM_ADMIN_BACKEND_ORIGIN` must match that backend port. The browser talks only to same-origin Next.js routes; the Next server forwards requests and cookies to Nest.

## Operator bootstrap

There is no public operator registration. Apply the additive `PlatformAdminReadOnly1760000000039` migration with the migration role. Provision a verified OIDC `issuer` and stable `subject` through the CLI using a dedicated `kleva_migration_*` credential:

```sh
npm run platform-admin:operator -- provision <issuer> <subject> <verified-email> <display-name> PLATFORM_ADMIN
```

The command accepts only the reviewed role presets. The initial or recovery operator is provisioned out of band by a database administrator using the migration role; keep that credential private. Revoke an operator and all of their sessions with:

```sh
npm run platform-admin:operator -- revoke <operator-uuid>
```

The last active operator with operator-management permission cannot be revoked. A user who owns a merchant account receives no operator rights automatically. The operator session uses separate opaque session and CSRF records, HttpOnly cookies, an 8-hour expiry, PKCE/state/nonce and single-use callback attempts. Google Workspace MFA enforcement remains an identity-provider deployment control.

## Current boundary and next work

The overview and business directory use security-definer PostgreSQL read functions. Runtime roles receive function execution only, not direct access to platform-admin tables. The functions re-check the current operator session and permissions. Finance and commercial aggregates/fields are omitted for principals without their granular read permissions.

Invoice routes (`/admin/invoices`, `/admin/invoices/new`, `/admin/invoices/:invoiceId`) and `/admin/finance` are gated separately by feature flags and operator permissions. Invoice drafts derive their amount from an eligible agreement; issuance requires recent Google authentication bound to a stored invoice snapshot. Payment and reconciliation fields need their respective read permissions. Offer management, manual payment recording/confirmation/reversal, entitlement changes and activation remain in the restricted CLI. Feature flags default off; see `docs/kleva-omnichannel/platform-administration.md` before enabling them. No payment was recorded, no package price was seeded, and no email was sent.

Run `npm run platform-admin:typecheck`, `npm run platform-admin:lint`, `npm run platform-admin:test` and `npm run platform-admin:build`. Apply migrations and integration tests only against a disposable PostgreSQL environment.
