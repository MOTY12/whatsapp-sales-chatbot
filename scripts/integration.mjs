import { spawn } from 'node:child_process';
import dotenv from 'dotenv';
import Redis from 'ioredis';
import pg from 'pg';

dotenv.config({ path: '.env.integration', quiet: true });

const { Client } = pg;
const controlDatabase = 'kleva_integration_control';
const pgConfig = {
  host: process.env.KLEVA_TEST_PG_HOST ?? '127.0.0.1',
  port: Number(process.env.KLEVA_TEST_PG_PORT ?? 55432),
  database: process.env.KLEVA_TEST_PG_DATABASE ?? controlDatabase,
  user: process.env.KLEVA_TEST_PG_USER ?? 'kleva_integration_admin',
  password: process.env.KLEVA_TEST_PG_PASSWORD ?? 'kleva-integration-only',
};
const redisUrl = process.env.KLEVA_TEST_REDIS_URL ?? 'redis://127.0.0.1:56379';

function validateTargets() {
  if (pgConfig.host !== '127.0.0.1') {
    throw new Error('KLEVA_TEST_PG_HOST must be 127.0.0.1.');
  }
  if (pgConfig.database !== controlDatabase) {
    throw new Error(
      `KLEVA_TEST_PG_DATABASE must be ${controlDatabase}; refusing other databases.`,
    );
  }
  if (
    !Number.isInteger(pgConfig.port) ||
    pgConfig.port < 1 ||
    pgConfig.port > 65535 ||
    !pgConfig.user.trim() ||
    !pgConfig.password.trim()
  ) {
    throw new Error(
      'Set valid KLEVA_TEST_PG_PORT, KLEVA_TEST_PG_USER and KLEVA_TEST_PG_PASSWORD values.',
    );
  }
  const url = new URL(redisUrl);
  if (
    url.protocol !== 'redis:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    (url.pathname !== '' && url.pathname !== '/')
  ) {
    throw new Error(
      'KLEVA_TEST_REDIS_URL must point to a loopback Redis host with an explicit port and default database.',
    );
  }
  return url;
}

async function doctor() {
  const targetRedis = validateTargets();
  const database = new Client({
    ...pgConfig,
    connectionTimeoutMillis: 3000,
    statement_timeout: 3000,
  });
  let redis;
  try {
    await database.connect();
    const result = await database.query(`
      SELECT current_database() AS database,
             current_setting('server_version_num')::integer AS version_num,
             role.rolsuper OR (role.rolcreatedb AND role.rolcreaterole) AS can_isolate_tests,
             EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') AS vector_available
      FROM pg_roles role
      WHERE role.rolname = current_user
    `);
    const row = result.rows[0];
    if (!row || row.database !== controlDatabase) {
      throw new Error('Connected to the wrong PostgreSQL control database.');
    }
    if (!row.can_isolate_tests) {
      throw new Error(
        'The local integration role needs CREATEDB and CREATEROLE to create and clean up isolated test resources.',
      );
    }
    if (!row.vector_available) {
      throw new Error(
        'pgvector is not available on this PostgreSQL server. Start the pinned pgvector/pgvector:pg16 integration profile.',
      );
    }
    const version = String(row.version_num);
    const major = Number(version.slice(0, -4));
    console.log(
      `PASS PostgreSQL ${major} at 127.0.0.1:${pgConfig.port}; integration control database and isolated test privileges verified.`,
    );
    if (major !== 16) {
      console.log(
        'WARN CI is pinned to PostgreSQL 16; use npm run integration:up for CI-version parity.',
      );
    }
    console.log('PASS pgvector extension is available.');
  } catch (error) {
    throw new Error(
      `PostgreSQL check failed: ${error instanceof Error ? error.message : 'connection unavailable'}`,
    );
  } finally {
    await database.end().catch(() => undefined);
  }

  redis = new Redis(targetRedis.href, {
    lazyConnect: true,
    connectTimeout: 3000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  try {
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== 'PONG') throw new Error('unexpected ping response');
    console.log(
      `PASS disposable Redis responds at 127.0.0.1:${targetRedis.port}.`,
    );
  } catch {
    throw new Error(
      `Redis check failed at 127.0.0.1:${targetRedis.port}. Start the integration profile with npm run integration:up.`,
    );
  } finally {
    redis.disconnect();
  }
}

async function runTests(args) {
  await doctor();
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    KLEVA_TEST_PG_HOST: pgConfig.host,
    KLEVA_TEST_PG_PORT: String(pgConfig.port),
    KLEVA_TEST_PG_DATABASE: pgConfig.database,
    KLEVA_TEST_PG_USER: pgConfig.user,
    KLEVA_TEST_PG_PASSWORD: pgConfig.password,
    KLEVA_TEST_REDIS_URL: redisUrl,
  };
  const child = spawn(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['run', 'test:integration', '--', ...args],
    { env, stdio: 'inherit' },
  );
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (status, signal) => {
      if (signal) reject(new Error(`Integration tests exited on ${signal}.`));
      else resolve(status ?? 1);
    });
  });
  process.exitCode = code;
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'doctor') await doctor();
  else if (command === 'test') await runTests(args);
  else throw new Error('Usage: node scripts/integration.mjs <doctor|test>');
} catch (error) {
  console.error(
    `Integration environment error: ${error instanceof Error ? error.message : 'check failed'}`,
  );
  process.exitCode = 1;
}
