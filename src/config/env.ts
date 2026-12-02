import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { checkServerIdentity, type ConnectionOptions } from 'node:tls';
import type { LogLevel } from '@nestjs/common';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

const logLevels: LogLevel[] = [
  'fatal',
  'error',
  'warn',
  'log',
  'debug',
  'verbose',
];
const graphOrigin = 'https://graph.facebook.com';

export function applicationEnvironment(env = process.env) {
  const value = env.NODE_ENV?.trim() || 'development';
  if (value !== 'development' && value !== 'test' && value !== 'production') {
    throw new Error('NODE_ENV must be development, test or production.');
  }
  return value;
}

/** Browser package changes are opt-in; approval also requires an explicit recent-auth rollout. */
export function platformAdminPackageFeatures(env = process.env) {
  const writesEnabled = flag(
    env,
    'PLATFORM_ADMIN_PACKAGE_WRITES_ENABLED',
    false,
  );
  const recentAuthenticationEnabled = flag(
    env,
    'PLATFORM_ADMIN_PACKAGE_RECENT_AUTH_ENABLED',
    false,
  );
  const approvalRequested = flag(
    env,
    'PLATFORM_ADMIN_PACKAGE_APPROVAL_ENABLED',
    false,
  );
  return {
    writesEnabled,
    recentAuthenticationEnabled,
    approvalEnabled:
      writesEnabled && recentAuthenticationEnabled && approvalRequested,
  };
}

/** Financial surfaces and invoice writes remain explicitly gated at rollout. */
export function platformAdminInvoiceFeatures(env = process.env) {
  const recentAuthenticationEnabled = flag(
    env,
    'PLATFORM_ADMIN_INVOICE_RECENT_AUTH_ENABLED',
    false,
  );
  return {
    readEnabled: flag(env, 'PLATFORM_ADMIN_INVOICE_READ_ENABLED', false),
    createEnabled: flag(env, 'PLATFORM_ADMIN_INVOICE_CREATE_ENABLED', false),
    issueEnabled:
      flag(env, 'PLATFORM_ADMIN_INVOICE_ISSUE_ENABLED', false) &&
      recentAuthenticationEnabled,
    paymentReadEnabled: flag(env, 'PLATFORM_ADMIN_PAYMENT_READ_ENABLED', false),
    reconciliationReadEnabled: flag(
      env,
      'PLATFORM_ADMIN_RECONCILIATION_READ_ENABLED',
      false,
    ),
    financeReadEnabled: flag(env, 'PLATFORM_ADMIN_FINANCE_READ_ENABLED', false),
    recentAuthenticationEnabled,
  };
}

function port(env: NodeJS.ProcessEnv, name: string, fallback: number) {
  const value = env[name]?.trim() ?? String(fallback);
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || parsed < 1 || parsed > 65535) {
    throw new Error(`${name} must be an integer from 1 to 65535.`);
  }
  return parsed;
}

function flag(env: NodeJS.ProcessEnv, name: string, fallback: boolean) {
  const value = env[name]?.trim();
  if (value === undefined) return fallback;
  if (value === 'true' || value === 'false') return value === 'true';
  throw new Error(`${name} must be true or false.`);
}

function required<const Names extends string>(
  env: NodeJS.ProcessEnv,
  names: readonly Names[],
  production: boolean,
): Record<Names, string> {
  const missing = names.filter((name) => {
    const value = env[name]?.trim();
    return !value || (production && isPlaceholder(value));
  });
  if (missing.length) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. Set non-placeholder values for this environment.`,
    );
  }
  return Object.fromEntries(
    names.map((name) => [name, env[name]?.trim()]),
  ) as Record<Names, string>;
}

function isPlaceholder(value: string) {
  return /^(replace_me$|your[_-])/i.test(value);
}

function validatedUrl(value: string, name: string, protocols: string[]) {
  try {
    const url = new URL(value);
    if (protocols.includes(url.protocol) && url.hostname) return url;
  } catch {
    // Report the setting name without printing its value.
  }
  throw new Error(
    `${name} must be a valid ${protocols.map((protocol) => protocol.slice(0, -1)).join(' or ')} URL.`,
  );
}

export function databaseConfig(env = process.env): PostgresConnectionOptions {
  const production = applicationEnvironment(env) === 'production';
  const db = required(
    env,
    ['DATABASE_HOST', 'DATABASE_USER', 'DATABASE_PASSWORD', 'DATABASE_NAME'],
    production,
  );
  const tls = flag(env, 'DATABASE_SSL', production);
  const verify = flag(env, 'DATABASE_SSL_REJECT_UNAUTHORIZED', true);
  if (production && !tls) {
    throw new Error('DATABASE_SSL must be enabled in production.');
  }
  if (tls && !verify) {
    throw new Error(
      'DATABASE_SSL_REJECT_UNAUTHORIZED must be true when database TLS is enabled.',
    );
  }
  if (tls && db.DATABASE_HOST.startsWith('/')) {
    throw new Error(
      'DATABASE_HOST must be a hostname or IP address when database TLS is enabled.',
    );
  }

  const ca = env.DATABASE_SSL_CA?.trim().replace(/\\n/g, '\n');
  if (production && !ca) {
    throw new Error(
      'DATABASE_SSL_CA is required in production. Supply the trusted PostgreSQL CA certificate in PEM format.',
    );
  }
  if (tls && ca) {
    const certificates = ca.match(
      /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
    );
    try {
      if (
        !certificates ||
        ca
          .replace(
            /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
            '',
          )
          .trim()
      ) {
        throw new Error();
      }
      for (const certificate of certificates) new X509Certificate(certificate);
    } catch {
      throw new Error('DATABASE_SSL_CA must contain valid PEM certificates.');
    }
  }

  const ssl:
    | Pick<
        ConnectionOptions,
        'ca' | 'rejectUnauthorized' | 'checkServerIdentity'
      >
    | false = tls && {
    ca,
    rejectUnauthorized: true,
    // pg supplies SNI for DNS names only. Verify the configured IP or name in either case.
    checkServerIdentity: (_name, certificate) =>
      checkServerIdentity(db.DATABASE_HOST, certificate),
  };

  return {
    type: 'postgres',
    host: db.DATABASE_HOST,
    port: port(env, 'DATABASE_PORT', 5432),
    username: db.DATABASE_USER,
    password: env.DATABASE_PASSWORD,
    database: db.DATABASE_NAME,
    connectTimeoutMS: 5000,
    synchronize: false,
    logging: flag(env, 'DATABASE_LOGGING', false),
    ssl,
  };
}

export function metaConfig(env = process.env) {
  const production = applicationEnvironment(env) === 'production';
  const graph = validatedUrl(
    env.META_GRAPH_BASE_URL?.trim() || graphOrigin,
    'META_GRAPH_BASE_URL',
    production ? ['https:'] : ['http:', 'https:'],
  );
  if (
    graph.username ||
    graph.password ||
    graph.search ||
    graph.hash ||
    graph.pathname !== '/' ||
    (production && graph.origin !== graphOrigin)
  ) {
    throw new Error(
      'META_GRAPH_BASE_URL must be a Graph API origin. Production requires https://graph.facebook.com.',
    );
  }
  const apiVersion = env.WHATSAPP_API_VERSION?.trim() || 'v27.0';
  if (!/^v\d+\.\d+$/.test(apiVersion)) {
    throw new Error('WHATSAPP_API_VERSION must use the vMAJOR.MINOR format.');
  }
  const accessToken = env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  return {
    graphBaseUrl: graph.origin,
    apiVersion,
    appSecret: env.META_APP_SECRET?.trim() || undefined,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN || undefined,
    accessToken:
      accessToken && !isPlaceholder(accessToken) ? accessToken : undefined,
    phoneNumberId:
      phoneNumberId && !isPlaceholder(phoneNumberId)
        ? phoneNumberId
        : undefined,
  };
}

export function whatsappSignupRuntimeConfig(env = process.env) {
  const boundedInteger = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be an integer from ${min} to ${max}.`);
    }
    return value;
  };
  return {
    attemptTtlSeconds: boundedInteger(
      'WHATSAPP_SIGNUP_ATTEMPT_TTL_SECONDS',
      900,
      60,
      1200,
    ),
    codeExchangeTimeoutMs: boundedInteger(
      'WHATSAPP_CODE_EXCHANGE_TIMEOUT_MS',
      5000,
      1000,
      10000,
    ),
  };
}

export function signupConfig(env = process.env) {
  const production = applicationEnvironment(env) === 'production';
  const values = required(
    env,
    [
      'META_APP_ID',
      'META_APP_SECRET',
      'META_REDIRECT_URI',
      'WHATSAPP_BUSINESS_CONFIG_ID',
      'WHATSAPP_API_VERSION',
    ],
    production,
  );
  const redirect = validatedUrl(
    values.META_REDIRECT_URI,
    'META_REDIRECT_URI',
    production ? ['https:'] : ['http:', 'https:'],
  );
  if (
    redirect.username ||
    redirect.password ||
    redirect.hash ||
    (production && isPlaceholder(redirect.hostname))
  ) {
    throw new Error(
      'META_REDIRECT_URI must be a callback URL without credentials or a fragment.',
    );
  }
  return {
    ...metaConfig(env),
    appId: values.META_APP_ID,
    appSecret: values.META_APP_SECRET,
    redirectUri: values.META_REDIRECT_URI,
    businessConfigId: values.WHATSAPP_BUSINESS_CONFIG_ID,
  };
}

export function logLevelsConfig(env = process.env) {
  const level = env.LOG_LEVEL?.trim() || 'log';
  const levelIndex = logLevels.findIndex((candidate) => candidate === level);
  if (levelIndex < 0) {
    throw new Error(
      'LOG_LEVEL must be fatal, error, warn, log, debug or verbose.',
    );
  }
  return logLevels.slice(0, levelIndex + 1);
}

export function redisConfig(env = process.env) {
  const production = applicationEnvironment(env) === 'production';
  const url = env.REDIS_URL?.trim() || undefined;
  if (url) validatedUrl(url, 'REDIS_URL', ['redis:', 'rediss:']);
  const password = env.REDIS_PASSWORD?.trim() || undefined;
  if (production && (!password || isPlaceholder(password))) {
    throw new Error(
      'REDIS_PASSWORD is required and must not be a placeholder in production.',
    );
  }
  return {
    url,
    host: env.REDIS_HOST?.trim() || 'localhost',
    port: port(env, 'REDIS_PORT', 6379),
    password,
  };
}

export function websiteAbuseConfig(env = process.env) {
  const integer = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(`${name} must be an integer from ${min} to ${max}.`);
    return value;
  };
  const trustedProxyIps = (env.WEBSITE_TRUSTED_PROXY_IPS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (trustedProxyIps.some((value) => !isIP(value))) {
    throw new Error(
      'WEBSITE_TRUSTED_PROXY_IPS must be a comma-separated list of IP addresses.',
    );
  }
  const sseLeaseTtlSeconds = integer(
    'WEBSITE_SSE_LEASE_TTL_SECONDS',
    90,
    30,
    600,
  );
  const sseLeaseRenewSeconds = integer(
    'WEBSITE_SSE_LEASE_RENEW_SECONDS',
    30,
    10,
    300,
  );
  if (sseLeaseRenewSeconds >= sseLeaseTtlSeconds) {
    throw new Error(
      'WEBSITE_SSE_LEASE_RENEW_SECONDS must be less than WEBSITE_SSE_LEASE_TTL_SECONDS.',
    );
  }
  return {
    rateLimitEnabled: flag(env, 'WEBSITE_RATE_LIMIT_ENABLED', true),
    sessionRateLimitPerMinute: integer(
      'WEBSITE_SESSION_RATE_LIMIT_PER_MINUTE',
      10,
      1,
      120,
    ),
    messageRateLimitPerMinute: integer(
      'WEBSITE_MESSAGE_RATE_LIMIT_PER_MINUTE',
      20,
      1,
      300,
    ),
    configRateLimitPerMinute: integer(
      'WEBSITE_CONFIG_RATE_LIMIT_PER_MINUTE',
      60,
      1,
      600,
    ),
    readRateLimitPerMinute: integer(
      'WEBSITE_READ_RATE_LIMIT_PER_MINUTE',
      60,
      1,
      600,
    ),
    businessRateLimitPerMinute: integer(
      'WEBSITE_BUSINESS_RATE_LIMIT_PER_MINUTE',
      1200,
      100,
      100000,
    ),
    contactRateLimitPerMinute: integer(
      'WEBSITE_CONTACT_RATE_LIMIT_PER_MINUTE',
      5,
      1,
      60,
    ),
    handoffRateLimitPerMinute: integer(
      'WEBSITE_HANDOFF_RATE_LIMIT_PER_MINUTE',
      5,
      1,
      60,
    ),
    sessionEndRateLimitPerMinute: integer(
      'WEBSITE_SESSION_END_RATE_LIMIT_PER_MINUTE',
      10,
      1,
      120,
    ),
    typingRateLimitPerMinute: integer(
      'WEBSITE_TYPING_RATE_LIMIT_PER_MINUTE',
      60,
      1,
      600,
    ),
    reconnectRateLimitPerMinute: integer(
      'WEBSITE_SSE_RECONNECT_RATE_LIMIT_PER_MINUTE',
      12,
      1,
      120,
    ),
    sseMaxConnectionsPerSession: integer(
      'WEBSITE_SSE_MAX_CONNECTIONS_PER_SESSION',
      4,
      1,
      20,
    ),
    sseLeaseTtlSeconds,
    sseLeaseRenewSeconds,
    trustedProxyIps: new Set(trustedProxyIps.map((ip) => ip.toLowerCase())),
  };
}

export function websiteChatMaintenanceConfig(env = process.env) {
  const batchValue = env.WEBSITE_SESSION_CLEANUP_BATCH?.trim() || '250';
  const batchSize = Number(batchValue);
  const graceValue = env.WEBSITE_SESSION_CLEANUP_GRACE_HOURS?.trim() || '24';
  const graceHours = Number(graceValue);
  const retentionValue = env.WEBSITE_MESSAGE_RETENTION_DAYS?.trim() || '0';
  const messageRetentionDays = Number(retentionValue);
  if (!/^\d+$/.test(batchValue) || batchSize < 1 || batchSize > 2000)
    throw new Error(
      'WEBSITE_SESSION_CLEANUP_BATCH must be between 1 and 2000.',
    );
  if (!/^\d+$/.test(graceValue) || graceHours < 1 || graceHours > 8760)
    throw new Error(
      'WEBSITE_SESSION_CLEANUP_GRACE_HOURS must be between 1 and 8760.',
    );
  if (!/^\d+$/.test(retentionValue) || messageRetentionDays > 3650)
    throw new Error('WEBSITE_MESSAGE_RETENTION_DAYS must be from 0 to 3650.');
  return {
    cleanupEnabled: flag(env, 'WEBSITE_SESSION_CLEANUP_ENABLED', false),
    dryRun: flag(env, 'WEBSITE_SESSION_CLEANUP_DRY_RUN', true),
    batchSize,
    graceHours,
    messageRetentionDays,
  };
}

export function workerConfig(env = process.env) {
  const environment = applicationEnvironment(env);
  const redis = redisConfig(env);
  const prefix = env.JOBS_QUEUE_PREFIX?.trim() || `kleva-${environment}`;
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(prefix)) {
    throw new Error(
      'JOBS_QUEUE_PREFIX must be 1–64 letters, digits, underscores or hyphens and begin with a letter.',
    );
  }
  const concurrency = port(env, 'JOBS_CONCURRENCY', 4);
  if (concurrency > 32) {
    throw new Error('JOBS_CONCURRENCY must be between 1 and 32.');
  }
  if (environment === 'production' && !redis.url && !env.REDIS_HOST?.trim()) {
    throw new Error('Set REDIS_URL or REDIS_HOST for the production worker.');
  }
  return { redis, prefix, concurrency, ai: aiConfig(env) };
}

/** Billing stays inert unless explicitly enabled; secret values are never returned in diagnostics. */
export function billingConfig(env = process.env) {
  const enabled = flag(env, 'BILLING_ENABLED', false);
  const recurringEnabled = flag(env, 'BILLING_RECURRING_ENABLED', false);
  const topupsEnabled = flag(env, 'BILLING_TOPUPS_ENABLED', false);
  const callback = env.PAYSTACK_CALLBACK_URL?.trim() || undefined;
  const webhookSecrets = (env.PAYSTACK_WEBHOOK_SECRETS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (
    webhookSecrets.length > 4 ||
    webhookSecrets.some((value) => !/^whsec_[A-Za-z0-9_-]{16,}$/.test(value))
  )
    throw new Error(
      'PAYSTACK_WEBHOOK_SECRETS must contain up to four valid webhook signing secrets.',
    );
  if (recurringEnabled || topupsEnabled) {
    throw new Error(
      'Recurring billing and top-ups are not implemented and must remain disabled.',
    );
  }
  if (!enabled)
    return {
      enabled,
      recurringEnabled: false,
      topupsEnabled: false,
      provider: 'paystack' as const,
      secretKey: undefined,
      callbackUrl: undefined,
      webhookEnabled: false,
      webhookSecrets: [],
    };
  const secret = required(
    env,
    ['PAYSTACK_SECRET_KEY'],
    applicationEnvironment(env) === 'production',
  ).PAYSTACK_SECRET_KEY;
  const environment = applicationEnvironment(env);
  if (!/^sk_(test|live)_[A-Za-z0-9]+$/.test(secret))
    throw new Error('PAYSTACK_SECRET_KEY must be a valid Paystack secret key.');
  if (environment === 'production' && !secret.startsWith('sk_live_'))
    throw new Error('Production billing requires a live Paystack secret key.');
  if (environment !== 'production' && secret.startsWith('sk_live_'))
    throw new Error(
      'Live Paystack credentials are not allowed outside production.',
    );
  if (!callback)
    throw new Error(
      'PAYSTACK_CALLBACK_URL is required when billing is enabled.',
    );
  const callbackUrl = validatedUrl(
    callback,
    'PAYSTACK_CALLBACK_URL',
    environment === 'production' ? ['https:'] : ['https:', 'http:'],
  );
  if (
    environment !== 'production' &&
    callbackUrl.protocol === 'http:' &&
    !['localhost', '127.0.0.1'].includes(callbackUrl.hostname)
  )
    throw new Error(
      'HTTP PAYSTACK_CALLBACK_URL is allowed only on localhost in development.',
    );
  return {
    enabled,
    recurringEnabled,
    topupsEnabled,
    provider: 'paystack' as const,
    secretKey: secret,
    callbackUrl: callbackUrl.href,
    webhookEnabled: true,
    webhookSecrets,
  };
}

export function knowledgeStorageConfig(env = process.env) {
  const names = [
    'KNOWLEDGE_S3_BUCKET',
    'KNOWLEDGE_S3_REGION',
    'KNOWLEDGE_S3_ENDPOINT',
    'KNOWLEDGE_S3_ACCESS_KEY_ID',
    'KNOWLEDGE_S3_SECRET_ACCESS_KEY',
    'KNOWLEDGE_S3_FORCE_PATH_STYLE',
  ] as const;
  const supplied = names.filter((name) => !!env[name]?.trim());
  if (!supplied.includes('KNOWLEDGE_S3_BUCKET')) {
    if (supplied.length)
      throw new Error(
        'KNOWLEDGE_S3_BUCKET is required when S3 settings are supplied.',
      );
    return null;
  }
  const bucket = env.KNOWLEDGE_S3_BUCKET!.trim();
  const region = env.KNOWLEDGE_S3_REGION?.trim() || 'us-east-1';
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket))
    throw new Error('KNOWLEDGE_S3_BUCKET has an invalid format.');
  if (!/^[a-z0-9-]{1,40}$/.test(region))
    throw new Error('KNOWLEDGE_S3_REGION has an invalid format.');
  const endpointValue = env.KNOWLEDGE_S3_ENDPOINT?.trim();
  const production = applicationEnvironment(env) === 'production';
  const endpoint = endpointValue
    ? validatedUrl(
        endpointValue,
        'KNOWLEDGE_S3_ENDPOINT',
        production ? ['https:'] : ['http:', 'https:'],
      )
    : undefined;
  if (
    endpoint &&
    (endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
  )
    throw new Error(
      'KNOWLEDGE_S3_ENDPOINT must not include credentials, query or fragment.',
    );
  const accessKeyId = env.KNOWLEDGE_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.KNOWLEDGE_S3_SECRET_ACCESS_KEY?.trim();
  if (!!accessKeyId !== !!secretAccessKey)
    throw new Error(
      'KNOWLEDGE_S3_ACCESS_KEY_ID and KNOWLEDGE_S3_SECRET_ACCESS_KEY must be supplied together.',
    );
  if (
    accessKeyId &&
    (isPlaceholder(accessKeyId) || isPlaceholder(secretAccessKey!))
  )
    throw new Error('Knowledge S3 credentials must not be placeholders.');
  if (production && endpoint?.protocol !== 'https:')
    throw new Error(
      'Production knowledge storage requires a private HTTPS endpoint or AWS S3.',
    );
  return {
    bucket,
    region,
    endpoint: endpoint?.origin,
    forcePathStyle: flag(env, 'KNOWLEDGE_S3_FORCE_PATH_STYLE', false),
    ...(accessKeyId
      ? { credentials: { accessKeyId, secretAccessKey: secretAccessKey! } }
      : {}),
  };
}

export function knowledgeIndexConfig(env = process.env) {
  const enabled = flag(env, 'KNOWLEDGE_SEMANTIC_SEARCH_ENABLED', false);
  const provider = env.KNOWLEDGE_EMBEDDING_PROVIDER?.trim() || 'openai';
  if (provider !== 'openai')
    throw new Error('KNOWLEDGE_EMBEDDING_PROVIDER must be openai.');
  const model =
    env.KNOWLEDGE_EMBEDDING_MODEL?.trim() || 'text-embedding-3-small';
  if (!/^[a-zA-Z0-9._:-]{1,100}$/.test(model))
    throw new Error('KNOWLEDGE_EMBEDDING_MODEL has an invalid format.');
  const dimensions = usageLimit(env, 'KNOWLEDGE_EMBEDDING_DIMENSIONS', 1536);
  if (dimensions !== 1536)
    throw new Error(
      'KNOWLEDGE_EMBEDDING_DIMENSIONS must be 1536 for the installed vector schema.',
    );
  const batchSize = usageLimit(env, 'KNOWLEDGE_EMBEDDING_BATCH_SIZE', 32);
  const timeoutMs = usageLimit(env, 'KNOWLEDGE_EMBEDDING_TIMEOUT_MS', 15000);
  const targetTokens = usageLimit(env, 'KNOWLEDGE_CHUNK_TARGET_TOKENS', 500);
  const maxTokens = usageLimit(env, 'KNOWLEDGE_CHUNK_MAX_TOKENS', 800);
  const overlapTokens = usageLimit(env, 'KNOWLEDGE_CHUNK_OVERLAP_TOKENS', 80);
  const concurrency = usageLimit(env, 'KNOWLEDGE_INDEXING_CONCURRENCY', 2);
  const candidates = usageLimit(env, 'KNOWLEDGE_VECTOR_CANDIDATE_LIMIT', 20);
  const minimumSimilarityValue =
    env.KNOWLEDGE_SEMANTIC_MIN_SIMILARITY?.trim() || '0.35';
  const minimumSimilarity = Number(minimumSimilarityValue);
  if (
    !Number.isFinite(minimumSimilarity) ||
    minimumSimilarity < -1 ||
    minimumSimilarity > 1
  )
    throw new Error(
      'KNOWLEDGE_SEMANTIC_MIN_SIMILARITY must be between -1 and 1.',
    );
  const monthlyTokens = usageLimit(
    env,
    'USAGE_DEFAULT_MONTHLY_EMBEDDING_TOKENS',
    100000,
  );
  const maxBatchTokens = usageLimit(
    env,
    'KNOWLEDGE_EMBEDDING_MAX_TOKENS_PER_BATCH',
    25000,
  );
  if (batchSize < 1 || batchSize > 64)
    throw new Error('KNOWLEDGE_EMBEDDING_BATCH_SIZE must be 1–64.');
  if (timeoutMs < 1000 || timeoutMs > 60000)
    throw new Error('KNOWLEDGE_EMBEDDING_TIMEOUT_MS must be 1000–60000.');
  if (
    targetTokens < 100 ||
    targetTokens > 700 ||
    maxTokens < targetTokens ||
    maxTokens > 800 ||
    overlapTokens >= targetTokens
  )
    throw new Error(
      'Knowledge chunk token limits are inconsistent or out of range.',
    );
  if (concurrency < 1 || concurrency > 8)
    throw new Error('KNOWLEDGE_INDEXING_CONCURRENCY must be 1–8.');
  if (candidates < 1 || candidates > 100)
    throw new Error('KNOWLEDGE_VECTOR_CANDIDATE_LIMIT must be 1–100.');
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (maxBatchTokens < 1 || maxBatchTokens > 25000)
    throw new Error(
      'KNOWLEDGE_EMBEDDING_MAX_TOKENS_PER_BATCH must be 1–25000.',
    );
  return {
    enabled,
    provider,
    model,
    dimensions,
    batchSize,
    timeoutMs,
    targetTokens,
    maxTokens,
    overlapTokens,
    concurrency,
    candidates,
    minimumSimilarity,
    monthlyTokens,
    maxBatchTokens,
    apiKey: apiKey && !isPlaceholder(apiKey) ? apiKey : undefined,
  };
}

export function websiteKnowledgeConfig(env = process.env) {
  const integer = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(`${name} must be an integer from ${min} to ${max}.`);
    return value;
  };
  return {
    enabled: flag(env, 'WEBSITE_KNOWLEDGE_ENABLED', false),
    maxPages: integer('WEBSITE_CRAWL_MAX_PAGES', 50, 1, 100),
    maxDepth: integer('WEBSITE_CRAWL_MAX_DEPTH', 3, 0, 5),
    maxRedirects: integer('WEBSITE_CRAWL_MAX_REDIRECTS', 5, 0, 8),
    requestTimeoutMs: integer(
      'WEBSITE_CRAWL_REQUEST_TIMEOUT_MS',
      10000,
      1000,
      30000,
    ),
    maxResponseBytes: integer(
      'WEBSITE_CRAWL_MAX_RESPONSE_BYTES',
      2097152,
      16384,
      5242880,
    ),
    maxTotalBytes: integer(
      'WEBSITE_CRAWL_MAX_TOTAL_BYTES',
      20971520,
      1048576,
      104857600,
    ),
    maxExtractedCharacters: integer(
      'WEBSITE_CRAWL_MAX_EXTRACTED_CHARACTERS',
      500000,
      10000,
      1000000,
    ),
    maxDurationMs: integer(
      'WEBSITE_CRAWL_MAX_DURATION_MS',
      300000,
      10000,
      900000,
    ),
    maxDiscoveredUrls: integer(
      'WEBSITE_CRAWL_MAX_DISCOVERED_URLS',
      250,
      10,
      1000,
    ),
    maxSitemapBytes: integer(
      'WEBSITE_CRAWL_MAX_SITEMAP_BYTES',
      1048576,
      4096,
      5242880,
    ),
    maxSitemapDepth: integer('WEBSITE_CRAWL_MAX_SITEMAP_DEPTH', 2, 0, 4),
    maxRefreshHours: integer('WEBSITE_CRAWL_MIN_REFRESH_HOURS', 24, 1, 720),
    minRequestIntervalMs: integer(
      'WEBSITE_CRAWL_MIN_REQUEST_INTERVAL_MS',
      1000,
      100,
      30000,
    ),
    concurrencyPerOrigin: integer(
      'WEBSITE_CRAWL_CONCURRENCY_PER_ORIGIN',
      1,
      1,
      1,
    ),
    globalConcurrency: integer('WEBSITE_CRAWL_GLOBAL_CONCURRENCY', 5, 1, 20),
  };
}

export function aiConfig(env = process.env) {
  const enabled = aiResponsesEnabled(env);
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (enabled && (!apiKey || isPlaceholder(apiKey))) {
    throw new Error(
      'OPENAI_API_KEY is required when AI_RESPONSES_ENABLED is true.',
    );
  }
  const model = env.OPENAI_MODEL?.trim() || 'gpt-4o-mini';
  if (!/^[a-zA-Z0-9._:-]{1,100}$/.test(model)) {
    throw new Error('OPENAI_MODEL has an invalid format.');
  }
  const timeoutMs = usageLimit(env, 'AI_REQUEST_TIMEOUT_MS', 12000);
  if (timeoutMs < 1000 || timeoutMs > 30000) {
    throw new Error('AI_REQUEST_TIMEOUT_MS must be between 1000 and 30000.');
  }
  const handoffMessage =
    env.AI_HANDOFF_MESSAGE?.trim() ||
    "I don't have enough information to confirm that. Let me connect you with someone from the business.";
  if (handoffMessage.length < 16 || handoffMessage.length > 500) {
    throw new Error(
      'AI_HANDOFF_MESSAGE must be between 16 and 500 characters.',
    );
  }
  return {
    enabled,
    apiKey: enabled ? apiKey : undefined,
    // The merchant playground is explicitly separate from live-response
    // activation. This value is consumed only inside the server-side model adapter.
    playgroundApiKey: apiKey && !isPlaceholder(apiKey) ? apiKey : undefined,
    model,
    timeoutMs,
    handoffMessage,
  };
}

/** Read the global AI kill-switch without requiring worker-only provider secrets. */
export function aiResponsesEnabled(env = process.env) {
  return flag(env, 'AI_RESPONSES_ENABLED', false);
}

export function websiteWidgetConfig(env = process.env) {
  const production = applicationEnvironment(env) === 'production';
  const raw =
    env.WEBSITE_WIDGET_PUBLIC_ORIGIN?.trim() || 'http://localhost:3000';
  const url = validatedUrl(
    raw,
    'WEBSITE_WIDGET_PUBLIC_ORIGIN',
    production ? ['https:'] : ['http:', 'https:'],
  );
  if (
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'WEBSITE_WIDGET_PUBLIC_ORIGIN must be an origin without credentials, path, query or fragment.',
    );
  }
  return { publicOrigin: url.origin };
}

function usageLimit(env: NodeJS.ProcessEnv, name: string, fallback: number) {
  const value = env[name]?.trim() ?? String(fallback);
  const parsed = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(parsed) ||
    parsed > 2_147_483_647
  ) {
    throw new Error(
      `${name} must be a non-negative integer no greater than 2147483647.`,
    );
  }
  return parsed;
}

export function usageConfig(env = process.env) {
  return {
    monthlyWhatsAppMessages: usageLimit(
      env,
      'USAGE_DEFAULT_MONTHLY_WHATSAPP_MESSAGES',
      1000,
    ),
    monthlyAiInputTokens: usageLimit(
      env,
      'USAGE_DEFAULT_MONTHLY_AI_INPUT_TOKENS',
      100000,
    ),
    monthlyAiOutputTokens: usageLimit(
      env,
      'USAGE_DEFAULT_MONTHLY_AI_OUTPUT_TOKENS',
      50000,
    ),
    monthlyEmbeddingTokens: usageLimit(
      env,
      'USAGE_DEFAULT_MONTHLY_EMBEDDING_TOKENS',
      100000,
    ),
    aiTokensPerRequest: usageLimit(
      env,
      'USAGE_DEFAULT_AI_TOKENS_PER_REQUEST',
      4096,
    ),
  };
}

export function appConfig(env = process.env) {
  const environment = applicationEnvironment(env);
  const production = environment === 'production';
  const database = databaseConfig(env);
  const meta = signupConfig(env);
  if (production) required(env, ['WHATSAPP_VERIFY_TOKEN'], true);
  return {
    environment,
    port: port(env, 'PORT', 3000),
    database,
    meta,
    logLevels: logLevelsConfig(env),
    redis: redisConfig(env),
    ai: {
      apiKey: env.OPENAI_API_KEY?.trim() || undefined,
      model: env.OPENAI_MODEL?.trim() || undefined,
    },
  };
}

export const merchantRolePattern = /^kleva_merchant_[a-z0-9_]{1,48}$/;
export const identityRolePattern = /^kleva_identity_[a-z0-9_]{1,48}$/;

/** Reports only safe OIDC configuration checks; never returns credential values. */
export function oidcEnvironmentDiagnostics(env = process.env) {
  const clientId = env.OIDC_CLIENT_ID ?? '';
  const clientSecret = env.OIDC_CLIENT_SECRET ?? '';
  const redirectUri = env.OIDC_REDIRECT_URI?.trim() ?? '';
  let expectedRedirect = false;
  try {
    const redirect = new URL(redirectUri);
    expectedRedirect =
      redirect.href === 'http://localhost:3001/auth/callback' &&
      !redirect.username &&
      !redirect.password;
  } catch {
    // Presence and validity are reported below without logging the value.
  }

  return {
    issuerPresent: Boolean(env.OIDC_ISSUER?.trim()),
    clientIdPresent: Boolean(clientId.trim()),
    clientIdTrimmed: clientId === clientId.trim(),
    clientIdLooksLikeGoogleWebClient:
      /^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(
        clientId.trim(),
      ),
    clientSecretPresent: Boolean(clientSecret.trim()),
    clientSecretTrimmed: clientSecret === clientSecret.trim(),
    clientSecretPlaceholder: isPlaceholder(clientSecret.trim()),
    redirectUriPresent: Boolean(redirectUri),
    redirectUriMatchesLocalDashboardCallback: expectedRedirect,
  };
}

export function merchantAuthConfig(env = process.env) {
  const oidcKeys = [
    'OIDC_ISSUER',
    'OIDC_CLIENT_ID',
    'OIDC_CLIENT_SECRET',
    'OIDC_REDIRECT_URI',
  ] as const;
  const databaseKeys = [
    'MERCHANT_DATABASE_USER',
    'MERCHANT_DATABASE_PASSWORD',
    'IDENTITY_DATABASE_USER',
    'IDENTITY_DATABASE_PASSWORD',
  ] as const;

  const production = applicationEnvironment(env) === 'production';
  const oidcConfigured = oidcKeys.some((key) => Boolean(env[key]?.trim()));
  const emailEnabled = flag(env, 'EMAIL_AUTH_ENABLED', false);
  if (!oidcConfigured && !emailEnabled) {
    if (production) {
      throw new Error(
        `Missing required environment variables: ${oidcKeys.join(', ')} or set EMAIL_AUTH_ENABLED=true.`,
      );
    }
    return undefined;
  }
  const databaseValues = required(env, databaseKeys, production);
  let issuer: URL | undefined;
  let redirect: URL | undefined;
  let clientId: string | undefined;
  let clientSecret: string | undefined;
  if (oidcConfigured) {
    const values = required(env, oidcKeys, production);
    const protocols = production ? ['https:'] : ['http:', 'https:'];
    issuer = validatedUrl(values.OIDC_ISSUER, 'OIDC_ISSUER', protocols);
    redirect = validatedUrl(
      values.OIDC_REDIRECT_URI,
      'OIDC_REDIRECT_URI',
      protocols,
    );
    for (const url of [issuer, redirect]) {
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.protocol === 'http:' &&
          !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      ) {
        throw new Error(
          'OIDC URLs must use HTTPS or local development HTTP, without credentials, query strings or fragments.',
        );
      }
    }
    if (redirect.pathname !== '/auth/callback') {
      throw new Error(
        'OIDC_REDIRECT_URI must point to /auth/callback on the merchant origin.',
      );
    }
    clientId = values.OIDC_CLIENT_ID;
    clientSecret = values.OIDC_CLIENT_SECRET;
  }
  const configuredDashboardOrigin =
    env.DASHBOARD_PUBLIC_ORIGIN?.trim() || env.MERCHANT_PUBLIC_ORIGIN?.trim();
  const dashboardUrl = configuredDashboardOrigin
    ? validatedUrl(
        configuredDashboardOrigin,
        env.DASHBOARD_PUBLIC_ORIGIN?.trim()
          ? 'DASHBOARD_PUBLIC_ORIGIN'
          : 'MERCHANT_PUBLIC_ORIGIN',
        production ? ['https:'] : ['http:', 'https:'],
      )
    : emailEnabled && !redirect
      ? validatedUrl(
          env.MERCHANT_PUBLIC_ORIGIN?.trim() ?? '',
          'MERCHANT_PUBLIC_ORIGIN',
          production ? ['https:'] : ['http:', 'https:'],
        )
      : redirect;
  if (
    dashboardUrl &&
    (dashboardUrl.username ||
      dashboardUrl.password ||
      dashboardUrl.pathname !== '/' ||
      dashboardUrl.search ||
      dashboardUrl.hash ||
      (dashboardUrl.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '[::1]'].includes(dashboardUrl.hostname)))
  ) {
    throw new Error(
      'DASHBOARD_PUBLIC_ORIGIN must be an origin without credentials, path, query or fragment.',
    );
  }
  const csrfOrigin = dashboardUrl?.origin;
  const csrfOrigins = new Set<string>(csrfOrigin ? [csrfOrigin] : []);
  const allowedOriginsValue = env.DASHBOARD_ALLOWED_ORIGINS?.trim();
  const additionalDashboardOrigins = allowedOriginsValue
    ? allowedOriginsValue.split(',').map((value) => value.trim())
    : [];
  if (additionalDashboardOrigins.some((origin) => !origin)) {
    throw new Error(
      'DASHBOARD_ALLOWED_ORIGINS must be a comma-separated list of exact origins.',
    );
  }
  for (const origin of additionalDashboardOrigins) {
    const parsed = validatedUrl(
      origin,
      'DASHBOARD_ALLOWED_ORIGINS',
      production ? ['https:'] : ['http:', 'https:'],
    );
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash ||
      (parsed.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))
    ) {
      throw new Error(
        'DASHBOARD_ALLOWED_ORIGINS must contain exact HTTPS origins or local development HTTP origins.',
      );
    }
    csrfOrigins.add(parsed.origin);
  }
  if (
    !merchantRolePattern.test(databaseValues.MERCHANT_DATABASE_USER) ||
    databaseValues.MERCHANT_DATABASE_USER === env.DATABASE_USER?.trim()
  ) {
    throw new Error(
      'MERCHANT_DATABASE_USER must be a separate kleva_merchant_* login.',
    );
  }
  if (
    !identityRolePattern.test(databaseValues.IDENTITY_DATABASE_USER) ||
    databaseValues.IDENTITY_DATABASE_USER === env.DATABASE_USER?.trim()
  ) {
    throw new Error(
      'IDENTITY_DATABASE_USER must be a separate kleva_identity_* login.',
    );
  }
  return {
    issuer,
    redirect,
    secureCookies:
      production ||
      [...csrfOrigins].some((origin) => origin.startsWith('https://')) ||
      redirect?.protocol === 'https:',
    csrfOrigin,
    csrfOrigins: [...csrfOrigins],
    clientId,
    clientSecret,
    identityDatabase: databaseConfig({
      ...env,
      DATABASE_USER: databaseValues.IDENTITY_DATABASE_USER,
      DATABASE_PASSWORD: databaseValues.IDENTITY_DATABASE_PASSWORD,
      DATABASE_LOGGING: 'false',
    }),
    database: databaseConfig({
      ...env,
      DATABASE_USER: databaseValues.MERCHANT_DATABASE_USER,
      DATABASE_PASSWORD: databaseValues.MERCHANT_DATABASE_PASSWORD,
      DATABASE_LOGGING: 'false',
    }),
  };
}

export function platformAdminConfig(env = process.env) {
  const publicValue = env.PLATFORM_ADMIN_PUBLIC_ORIGIN?.trim();
  const redirectValue = env.PLATFORM_ADMIN_REDIRECT_URI?.trim();
  if (!publicValue && !redirectValue) return undefined;
  if (!publicValue || !redirectValue)
    throw new Error(
      'PLATFORM_ADMIN_PUBLIC_ORIGIN and PLATFORM_ADMIN_REDIRECT_URI must be configured together.',
    );
  const production = applicationEnvironment(env) === 'production';
  const protocols = production ? ['https:'] : ['http:', 'https:'];
  const publicOrigin = validatedUrl(
    publicValue,
    'PLATFORM_ADMIN_PUBLIC_ORIGIN',
    protocols,
  );
  const redirect = validatedUrl(
    redirectValue,
    'PLATFORM_ADMIN_REDIRECT_URI',
    protocols,
  );
  const localHosts = ['localhost', '127.0.0.1', '[::1]'];
  for (const url of [publicOrigin, redirect]) {
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol === 'http:' && !localHosts.includes(url.hostname))
    ) {
      throw new Error(
        'Platform admin URLs must use HTTPS or local development HTTP without credentials, query strings or fragments.',
      );
    }
  }
  if (
    publicOrigin.pathname !== '/' ||
    redirect.pathname !== '/platform/admin/auth/callback' ||
    publicOrigin.origin !== redirect.origin
  ) {
    throw new Error(
      'PLATFORM_ADMIN_REDIRECT_URI must be /platform/admin/auth/callback on PLATFORM_ADMIN_PUBLIC_ORIGIN.',
    );
  }
  const additional = (env.PLATFORM_ADMIN_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const allowedOrigins = new Set([publicOrigin.origin]);
  for (const value of additional) {
    const url = validatedUrl(
      value,
      'PLATFORM_ADMIN_ALLOWED_ORIGINS',
      protocols,
    );
    if (
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      (url.protocol === 'http:' && !localHosts.includes(url.hostname))
    ) {
      throw new Error(
        'PLATFORM_ADMIN_ALLOWED_ORIGINS must contain exact HTTPS or local development origins.',
      );
    }
    allowedOrigins.add(url.origin);
  }
  return {
    publicOrigin: publicOrigin.origin,
    redirect,
    secureCookies: production || publicOrigin.protocol === 'https:',
    allowedOrigins: [...allowedOrigins],
  };
}

export function merchantEmailAuthConfig(env = process.env) {
  const enabled = flag(env, 'EMAIL_AUTH_ENABLED', false);
  if (!enabled) return { enabled: false as const };

  const production = applicationEnvironment(env) === 'production';
  const values = required(
    env,
    [
      'EMAIL_PROVIDER',
      'MAILJET_API_KEY',
      'MAILJET_SECRET_KEY',
      'MAILJET_SENDER_EMAIL',
      'MAILJET_SENDER_NAME',
      'FRONTEND_URL',
      'EMAIL_PAYLOAD_ENCRYPTION_KEY',
      'AUTH_RATE_LIMIT_SECRET',
    ],
    production,
  );
  if (values.EMAIL_PROVIDER !== 'mailjet')
    throw new Error('EMAIL_PROVIDER must be mailjet.');
  if (
    isPlaceholder(values.MAILJET_API_KEY) ||
    isPlaceholder(values.MAILJET_SECRET_KEY)
  ) {
    throw new Error('Mailjet API credentials must not be placeholders.');
  }
  const sender = values.MAILJET_SENDER_EMAIL.trim();
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(sender)) {
    throw new Error('MAILJET_SENDER_EMAIL must be a valid email address.');
  }
  if (
    !values.MAILJET_SENDER_NAME.trim() ||
    values.MAILJET_SENDER_NAME.length > 120
  ) {
    throw new Error('MAILJET_SENDER_NAME must be 1–120 characters.');
  }
  if (
    values.AUTH_RATE_LIMIT_SECRET.length < 32 ||
    isPlaceholder(values.AUTH_RATE_LIMIT_SECRET)
  ) {
    throw new Error(
      'AUTH_RATE_LIMIT_SECRET must contain at least 32 characters.',
    );
  }
  const origin = validatedUrl(
    values.FRONTEND_URL,
    'FRONTEND_URL',
    production ? ['https:'] : ['http:', 'https:'],
  );
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(
      'FRONTEND_URL must be an origin without credentials, path, query or fragment.',
    );
  }
  const encryptionKey = Buffer.from(
    values.EMAIL_PAYLOAD_ENCRYPTION_KEY,
    'base64url',
  );
  if (
    encryptionKey.length !== 32 ||
    encryptionKey.toString('base64url') !==
      values.EMAIL_PAYLOAD_ENCRYPTION_KEY ||
    isPlaceholder(values.EMAIL_PAYLOAD_ENCRYPTION_KEY)
  )
    throw new Error(
      'EMAIL_PAYLOAD_ENCRYPTION_KEY must be a base64url 32-byte key.',
    );
  return {
    enabled: true as const,
    provider: 'mailjet' as const,
    apiKey: values.MAILJET_API_KEY,
    secretKey: values.MAILJET_SECRET_KEY,
    senderEmail: sender,
    senderName: values.MAILJET_SENDER_NAME.trim(),
    encryptionKey,
    frontendUrl: origin.origin,
    rateLimitSecret: values.AUTH_RATE_LIMIT_SECRET,
  };
}

export function merchantTeamConfig(env = process.env) {
  const integer = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(`${name} must be an integer from ${min} to ${max}.`);
    return value;
  };
  return {
    invitationTtlSeconds: integer(
      'MERCHANT_INVITATION_TTL_SECONDS',
      259200,
      300,
      1209600,
    ),
    invitationResendCooldownSeconds: integer(
      'MERCHANT_INVITATION_RESEND_COOLDOWN_SECONDS',
      300,
      60,
      86400,
    ),
    invitationMaxAttempts: integer(
      'MERCHANT_INVITATION_MAX_ATTEMPTS',
      5,
      1,
      20,
    ),
  };
}

export function whatsappCredentialConfig(env = process.env) {
  const provider = env.WHATSAPP_KEY_PROVIDER?.trim() || 'local';
  if (provider !== 'local' && provider !== 'aws_kms') {
    throw new Error('WHATSAPP_KEY_PROVIDER must be local or aws_kms.');
  }
  const keyArn = env.WHATSAPP_KMS_KEY_ARN?.trim() ?? '';
  const region = env.AWS_REGION?.trim() ?? '';
  if (
    provider === 'aws_kms' &&
    (!/^arn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:(?:key|alias)\/[A-Za-z0-9/_-]+$/.test(
      keyArn,
    ) ||
      !region ||
      keyArn.split(':')[3] !== region)
  ) {
    throw new Error(
      'WHATSAPP_KMS_KEY_ARN and matching AWS_REGION are required for aws_kms.',
    );
  }
  const current = env.WHATSAPP_CREDENTIAL_KEY_ID?.trim() ?? '';
  const raw = env.WHATSAPP_CREDENTIAL_KEYS?.trim();
  const keys = new Map<string, Buffer>();
  if (provider === 'local' && !current && !raw) {
    if (applicationEnvironment(env) === 'production') {
      throw new Error(
        'WHATSAPP_CREDENTIAL_KEY_ID and WHATSAPP_CREDENTIAL_KEYS are required in production.',
      );
    }
    return { provider, current, keys, keyArn, region };
  }

  if (provider === 'aws_kms' && !current && !raw)
    return { provider, current: keyArn, keys, keyArn, region };

  try {
    const parsed: unknown = JSON.parse(raw ?? '');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error();
    for (const [id, value] of Object.entries(parsed)) {
      if (
        !/^[a-zA-Z0-9_-]{1,40}$/.test(id) ||
        typeof value !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(value)
      )
        throw new Error();
      const key = Buffer.from(value, 'base64url');
      if (key.length !== 32 || key.toString('base64url') !== value)
        throw new Error();
      keys.set(id, key);
    }
    if (provider === 'local' && !keys.has(current)) throw new Error();
    if (provider === 'aws_kms' && current && !keys.has(current))
      throw new Error();
    return {
      provider,
      current: provider === 'aws_kms' ? keyArn : current,
      keys,
      keyArn,
      region,
    };
  } catch {
    throw new Error(
      provider === 'aws_kms'
        ? 'Invalid legacy WHATSAPP_CREDENTIAL_KEY_ID or WHATSAPP_CREDENTIAL_KEYS.'
        : 'Invalid WHATSAPP_CREDENTIAL_KEY_ID or WHATSAPP_CREDENTIAL_KEYS.',
    );
  }
}
