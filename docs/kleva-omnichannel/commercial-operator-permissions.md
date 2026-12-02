# Commercial operator permissions

Commercial operations are separate from `kleva_pilot_operator_*`, which only approves WhatsApp AI pilot enrollments. Commercial operators use one individually named PostgreSQL login `kleva_commercial_operator_<name>` and receive only reviewed permission groups. Do not use the HTTP runtime, merchant role, identity role, migration role, or a shared application login as an operator.

| Permission group                       | Allowed operations                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `kleva_commercial_package_manager`     | Create a package/version and approve a package version                                                       |
| `kleva_commercial_enrollment_manager`  | Create an offer, approve an owner-accepted offer, activate commercial state after payment/entitlement checks |
| `kleva_commercial_invoice_manager`     | Draft and issue invoices                                                                                     |
| `kleva_commercial_payment_recorder`    | Record externally received payment claims                                                                    |
| `kleva_commercial_payment_confirmer`   | Confirm received payments and reverse a confirmed payment with a reason                                      |
| `kleva_commercial_entitlement_manager` | Provision the accepted allowance snapshot idempotently                                                       |
| `kleva_commercial_capacity_manager`    | Set pilot capacity and maximum usage allocations                                                             |

The migration revokes default `PUBLIC` execution and grants each function only to its matching group if that group exists. Functions check membership with `pg_has_role(session_user, ..., 'member')`; naming a login with the operator prefix does not grant authority. Group roles are created by `deploy/role-bootstrap.sql`. A database administrator must create each login and grant only the required groups, e.g. `GRANT kleva_commercial_invoice_manager TO kleva_commercial_operator_<name>;`. Use `INHERIT` for the operator login and a unique strong credential held by the operator. Keep database access private and rotate/revoke the individual login when access ends.

After membership is provisioned, configure `COMMERCIAL_OPERATOR_DATABASE_USER` and `COMMERCIAL_OPERATOR_DATABASE_PASSWORD`, then run `npm run commercial:grant-operator`. It verifies at least one recognized group and grants schema usage; it does not add permission groups. Run commands with `npm run commercial:operator -- <command> ...`. The CLI logs command/category only and never prints database credentials. It does not expose conversation content or customer data.

The operator user receives no table access. Merchant commercial reads/acceptance are session and tenant scoped. Audit rows are append-only. Keep payment evidence outside application logs; store only a safe external evidence reference.

## Platform-admin package access (2026-11-29)

Platform OIDC presets preserve their prior permissions and do not automatically grant package actions. Migration `1760000000043` accepts explicit package assignments: `platform.package.read`, `platform.package.create`, `platform.package.version.create`, and `platform.package.approve`. An authorized provisioning administrator assigns these with `npm run platform-admin:operator -- permissions-set <operator-uuid> <comma-separated-permissions>`. The setter is migration-role-only, validates the fixed permission allowlist, records the assignment audit event and revokes every active session for that operator. There is no browser privilege-escalation path.

The package browser workflow has a separate HTTP and database boundary. The platform runtime must never join the `kleva_commercial_*` database operator groups. Narrow PostgreSQL functions validate the runtime role and derive the operator actor from the persisted platform session; they check operator status, session expiry/revocation and the action-specific permission before mutation. Mutation locks operator then session; the permission setter locks the same operator and revokes sessions, so revocation and writes serialize. Existing CLI commercial functions still use the named PostgreSQL login and `pg_has_role(session_user, ...)` checks.

Package receipts are unique per operator/action/request UUID and store the canonical JSON payload hash and safe result in PostgreSQL. Replays require current authorization and return the prior result only if the payload matches; a payload mismatch conflicts. The transaction includes commercial invariants, actual platform-operator attribution in immutable audit history and one-time approval proof consumption. Runtime direct access to receipt, attempt and proof tables is revoked; forced RLS migration-only policies remain. Internal helper functions are not granted to `PUBLIC` or application roles.

Package HTTP writes remain opt-in via `PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED`. Approval additionally requires `PLATFORM_ADMIN_PACKAGE_RECENT_AUTH_ENABLED` and `PLATFORM_ADMIN_PACKAGE_APPROVAL_ENABLED`; every flag defaults false. Approval reauth is bound to one operator session and package version, checks fresh provider `auth_time` plus issuer/subject, state, nonce and PKCE, and stores only a two-minute proof digest. Controlled fixture tests cover replay, resource binding and subject switching. Do not enable production approval until the real identity provider's fresh-auth response has been verified in staging.

## Platform invoice browser actions

Migration `1760000000044` adds explicit `platform.invoice.read`, `platform.invoice.create`, `platform.invoice.issue`, `platform.payment.read`, and `platform.billing.reconciliation.read` permissions. `platform.finance.read` remains independently controlled. Existing operators receive none of these permissions automatically. Assign a reviewed least-privilege set with `permissions-set`; the database records the change and revokes current sessions. Runtime browser requests do not receive membership in any `kleva_commercial_*` role.

The `/admin/invoices` workspace can create a draft only for an eligible accepted/approved commercial agreement; amount/currency come from its immutable agreed terms. Invoice issuance is a separate permission and requires fresh OIDC authentication with issuer/subject and `auth_time` validation, a single-use database proof bound to the invoice snapshot, and a final state check. Mutations persist action receipts and audit history atomically and support conflict-checked idempotent retries. Payment and reconciliation views use distinct permission checks. Feature flags default off; details are in [platform administration](platform-administration.md).

Offer management, payment recording/confirmation/reversal, entitlement provisioning, commercial activation and capacity changes remain in the individually authorized CLI. Never grant the platform HTTP runtime a `kleva_commercial_*` group membership.
