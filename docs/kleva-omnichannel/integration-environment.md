# Disposable integration environment

## Purpose and safety

The integration profile is for local database and queue tests only. It binds PostgreSQL and Redis to loopback, uses an isolated Compose project and volume, and never points tests at the application database. Integration tests require the dedicated `kleva_integration_control` database and create random `kleva_integration_*` databases and roles; teardown runs from the test harness. Do not substitute a shared or production database.

## Start and verify

1. Copy `.env.integration.example` to `.env.integration` and change the local-only password if desired. The file is ignored by Git.
2. Start Docker Desktop, then run:

```bash
npm run integration:up
npm run integration:doctor
npm run integration:test
npm run integration:down
```

The Compose profile pins `pgvector/pgvector:pg16` to match CI and Redis 7. PostgreSQL defaults to `127.0.0.1:55432`, Redis to `127.0.0.1:56379`. `integration:down` removes only the named `kleva-integration` project and its dedicated volume. The doctor refuses non-loopback targets, non-control databases and Redis URLs that do not use loopback with an explicit port. It prints no credentials.

The PostgreSQL control user needs local `CREATEDB` and `CREATEROLE` to create and automatically clean up isolated test databases and the restricted roles used by the tests. The tests create per-run migration, runtime, merchant, identity and commercial operator roles with random passwords. They are never shared with the application runtime.

## Local verification record

On 2026-11-28, the Docker daemon was unavailable, but local PostgreSQL 18 and an ephemeral loopback Redis service were available. `npm run integration:doctor` passed against the dedicated local `kleva_integration_control` database; pgvector was available. `npm run integration:test -- --silent` passed 26 suites and 151 tests. The local PostgreSQL 18 run is not an exact CI PostgreSQL 16 parity run. Use the Compose profile above to verify against the pinned CI version when Docker is available.

The test harness enforces the dedicated database name and random disposable database prefix before any destructive cleanup. It will not drop arbitrary application databases.
