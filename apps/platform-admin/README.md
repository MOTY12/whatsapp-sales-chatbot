# Kleva platform administration

This is a separate Next.js application for internal platform operators. The first increment exposes a read-only overview and business directory. Commercial and finance mutations remain on the existing individually authorized PostgreSQL operator CLI because the existing SQL functions authorize `session_user`; a shared NestJS connection cannot safely impersonate a browser operator.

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

The last active operator with operator-management permission cannot be revoked. A user who owns a merchant account receives no operator rights automatically. The operator session uses separate opaque session and CSRF records, HttpOnly cookies, an 8-hour expiry, PKCE/state/nonce and single-use callback attempts. Google Workspace MFA enforcement remains an identity-provider deployment control; no financial browser action is exposed by this increment.

## Current boundary and next work

The overview and business directory use security-definer PostgreSQL read functions. Runtime roles receive function execution only, not direct access to platform-admin tables. The functions re-check the current operator session and permissions. Finance and commercial aggregates/fields are omitted for principals without their granular read permissions.

This is not the complete commercial administration milestone. Package, offer, invoice, payment, entitlement, capacity, support, notification, operations and audit workspaces are not exposed here. No payment was recorded, no package price was seeded, and no email was sent. Until a separately reviewed database authorization bridge exists, all commercial/financial writes remain in the restricted CLI.

Run `npm run platform-admin:typecheck`, `npm run platform-admin:lint`, `npm run platform-admin:test` and `npm run platform-admin:build`. Apply migrations and integration tests only against a disposable PostgreSQL environment.
