import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.coerce.number().default(3001),
  WS_PORT: z.coerce.number().default(3002),

  // PostgreSQL + TimescaleDB
  POSTGRES_HOST: z.string().default("localhost"),
  POSTGRES_PORT: z.coerce.number().default(5432),
  POSTGRES_DB: z.string().default("bridge_watch"),
  POSTGRES_USER: z.string().default("bridge_watch"),
  POSTGRES_PASSWORD: z.string().default("bridge_watch_dev"),

  // Redis
  REDIS_HOST: z.string().default("localhost"),
  REDIS_PORT: z.coerce.number().default(6379),
  REDIS_PASSWORD: z.string().default(""),

  // Stellar
  STELLAR_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  STELLAR_HORIZON_URL: z
    .string()
    .url()
    .default("https://horizon-testnet.stellar.org"),
  STELLAR_HORIZON_FALLBACK_URLS: z
    .string()
    .default("https://horizon.stellar.org")
    .transform((val) =>
      val
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  SOROBAN_RPC_URL: z
    .string()
    .url()
    .default("https://soroban-testnet.stellar.org"),
  SOROBAN_MAINNET_RPC_URL: z.string().url().optional(),
  CIRCUIT_BREAKER_CONTRACT_ID: z.string().optional(),
  LIQUIDITY_CONTRACT_ADDRESS: z.string().optional(),

  // Ethereum / EVM chains
  ETHEREUM_RPC_URL: z.string().url().optional(),
  ETHEREUM_RPC_WS_URL: z.string().url().optional(),
  ETHEREUM_RPC_FALLBACK_URL: z.string().url().optional(),
  RPC_PROVIDER_TYPE: z.enum(["http", "ws"]).default("http"),
  USDC_BRIDGE_ADDRESS: z.string().optional(),
  EURC_BRIDGE_ADDRESS: z.string().optional(),
  USDC_TOKEN_ADDRESS: z.string().optional(),
  EURC_TOKEN_ADDRESS: z.string().optional(),
  // Polygon
  POLYGON_RPC_URL: z.string().url().optional(),
  POLYGON_RPC_FALLBACK_URL: z.string().url().optional(),
  // Base
  BASE_RPC_URL: z.string().url().optional(),
  BASE_RPC_FALLBACK_URL: z.string().url().optional(),

  // External APIs
  CIRCLE_API_KEY: z.string().optional(),
  // Circle API base URL — use sandbox for non-production environments
  CIRCLE_API_URL: z
    .string()
    .url()
    .default("https://api.circle.com"),
  // Request timeout for Circle API calls (ms)
  CIRCLE_API_TIMEOUT_MS: z.coerce.number().default(5000),
  // Redis TTL for cached Circle price responses (seconds)
  CIRCLE_CACHE_TTL_SEC: z.coerce.number().default(60),
  // Circle API rate limiting: max requests per window
  CIRCLE_RATE_LIMIT_MAX: z.coerce.number().default(30),
  // Circle API rate limiting: window duration (ms)
  CIRCLE_RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60000),
  COINBASE_API_KEY: z.string().optional(),
  COINBASE_API_SECRET: z.string().optional(),
  API_KEY_BOOTSTRAP_TOKEN: z.string().optional(),

  // JWT / OAuth2 Configuration
  JWT_SECRET: z.string().optional(),
  JWT_ISSUER: z.string().default("bridge-watch-api"),
  JWT_AUDIENCE: z.string().default("bridge-watch-api"),
  JWT_TTL_SECONDS: z.coerce.number().default(3600), // 1 hour access token TTL
  JWT_REFRESH_TTL_SECONDS: z.coerce.number().default(604800), // 7 days refresh token TTL
  JWT_REFRESH_ROTATION: z.coerce.boolean().default(true), // Rotate refresh token on use

  // Logging
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
  LOG_FILE: z.string().optional(),
  LOG_MAX_FILE_SIZE: z.coerce.number().default(100 * 1024 * 1024), // 100MB
  LOG_MAX_FILES: z.coerce.number().default(10),
  LOG_RETENTION_DAYS: z.coerce.number().default(30),
  LOG_REQUEST_BODY: z.coerce.boolean().default(false),
  LOG_RESPONSE_BODY: z.coerce.boolean().default(false),
  LOG_SENSITIVE_DATA: z.coerce.boolean().default(false),
  REQUEST_SLOW_THRESHOLD_MS: z.coerce.number().default(1000),

  // Body size limits (in bytes)
  BODY_LIMIT_DEFAULT: z.coerce.number().default(1048576), // 1MB default
  BODY_LIMIT_UPLOAD: z.coerce.number().default(10485760), // 10MB for uploads
  BODY_LIMIT_BULK_IMPORT: z.coerce.number().default(52428800), // 50MB for bulk imports

  // Rate Limiting
  RATE_LIMIT_MAX: z.coerce.number().default(100),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60000),
  // Burst allowance as a fraction of RATE_LIMIT_MAX (0.1 = 10% extra)
  RATE_LIMIT_BURST_MULTIPLIER: z.coerce.number().min(0).default(0.1),
  // Comma-separated IPs that bypass rate limiting entirely
  RATE_LIMIT_WHITELIST_IPS: z.string().optional(),
  // Comma-separated API keys that bypass rate limiting entirely
  RATE_LIMIT_WHITELIST_KEYS: z.string().optional(),

  // Enhanced Rate Limiting Configuration
  RATE_LIMIT_ENABLE_DYNAMIC: z.coerce.boolean().default(true),
  RATE_LIMIT_GLOBAL_ALERT_THRESHOLD: z.coerce.number().default(0.9),
  RATE_LIMIT_BURST_ALERT_THRESHOLD: z.coerce.number().default(0.8),
  RATE_LIMIT_SUSTAINED_ALERT_THRESHOLD: z.coerce.number().default(0.7),
  RATE_LIMIT_STATS_RETENTION_HOURS: z.coerce.number().default(168), // 7 days
  RATE_LIMIT_ENABLE_MONITORING: z.coerce.boolean().default(true),
  RATE_LIMIT_ADMIN_API_KEY_PREFIX: z.string().default("admin_"),

  // Test helpers
  // When true, enable rate limiting in test environments. Default: false
  ENABLE_RATE_LIMIT_IN_TESTS: z.coerce.boolean().default(false),

  // Per-endpoint rate limits (requests per window)
  RATE_LIMIT_ENDPOINT_ASSETS: z.coerce.number().default(200),
  RATE_LIMIT_ENDPOINT_BRIDGES: z.coerce.number().default(150),
  RATE_LIMIT_ENDPOINT_ALERTS: z.coerce.number().default(50),
  RATE_LIMIT_ENDPOINT_ANALYTICS: z.coerce.number().default(100),
  RATE_LIMIT_ENDPOINT_CONFIG: z.coerce.number().default(30),
  RATE_LIMIT_ENDPOINT_HEALTH: z.coerce.number().default(1000),

  // Alert Thresholds
  PRICE_DEVIATION_THRESHOLD: z.coerce.number().default(0.02),
  BRIDGE_SUPPLY_MISMATCH_THRESHOLD: z.coerce.number().default(0.1),

  // Verification & Retries
  RETRY_MAX: z.coerce.number().default(3),
  BRIDGE_VERIFICATION_INTERVAL_MS: z.coerce.number().default(300000),

  // Price Aggregation
  HORIZON_TIMEOUT_MS: z.coerce.number().default(500),
  REDIS_CACHE_TTL_SEC: z.coerce.number().default(30),
  REDIS_PRICE_CACHE_PREFIX: z.string().default("price:aggregated"),

  // WebSocket
  /**
   * Secret token required to subscribe to private WebSocket channels (e.g.
   * "alerts").  When absent, private-channel authentication is disabled and
   * any token is rejected.  Set this to a strong random string in production.
   */
  WS_AUTH_SECRET: z.string().optional(),
  // Interval between heartbeat pings sent to connected clients (ms)
  WS_HEARTBEAT_INTERVAL_MS: z.coerce.number().default(30_000),
  // Grace period after a missed pong before a connection is terminated (ms)
  WS_HEARTBEAT_TIMEOUT_MS: z.coerce.number().default(10_000),
  // How often queued messages are flushed to clients (ms)
  WS_BATCH_INTERVAL_MS: z.coerce.number().default(120),
  // Max messages delivered per batch / replay
  WS_MAX_BATCH_SIZE: z.coerce.number().default(20),
  // Sliding window used for per-client outbound rate limiting (ms)
  WS_RATE_LIMIT_WINDOW_MS: z.coerce.number().default(1000),
  // Max messages allowed per client within WS_RATE_LIMIT_WINDOW_MS
  WS_RATE_LIMIT_MAX_MESSAGES: z.coerce.number().default(20),
  // Max messages retained per topic for replay
  WS_MAX_HISTORY_PER_TOPIC: z.coerce.number().default(50),
  // Max age of a retained replay message before it expires (ms)
  WS_MAX_HISTORY_AGE_MS: z.coerce.number().default(5 * 60 * 1000),

  // Health Score Weights
  HEALTH_WEIGHT_LIQUIDITY: z.coerce.number().default(0.25),
  HEALTH_WEIGHT_PRICE: z.coerce.number().default(0.25),
  HEALTH_WEIGHT_BRIDGE: z.coerce.number().default(0.20),
  HEALTH_WEIGHT_RESERVES: z.coerce.number().default(0.20),
  HEALTH_WEIGHT_VOLUME: z.coerce.number().default(0.10),

  // Export Service
  EXPORT_STORAGE_PATH: z.string().default("./exports"),
  EXPORT_DOWNLOAD_URL_EXPIRY_HOURS: z.coerce.number().default(24),
  EXPORT_COMPRESSION_THRESHOLD_BYTES: z.coerce.number().default(1048576), // 1MB
  EXPORT_STREAMING_PAGE_SIZE: z.coerce.number().default(1000),
  EXPORT_QUEUE_CONCURRENCY: z.coerce.number().default(3),
  EXPORT_MAX_DATE_RANGE_DAYS: z.coerce.number().default(90),
  EXPORT_STREAMING_MAX_ROWS: z.coerce.number().default(0),

  // Worker Queue Concurrency Configuration
  // High-throughput queues
  QUEUE_CONCURRENCY_BRIDGE_TRANSACTION: z.coerce.number().default(10),
  QUEUE_CONCURRENCY_PRICE_AGGREGATOR: z.coerce.number().default(10),
  // CPU-intensive queues
  QUEUE_CONCURRENCY_ANALYTICS_AGGREGATION: z.coerce.number().default(2),
  // I/O-bound queues
  QUEUE_CONCURRENCY_WEBHOOK_DELIVERY: z.coerce.number().default(20),
  // Default for other queues
  QUEUE_CONCURRENCY_DEFAULT: z.coerce.number().default(5),

  // Email Configuration
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: z.coerce.boolean().default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM_ADDRESS: z.string().default("noreply@bridgewatch.io"),
  SMTP_FROM_NAME: z.string().default("Bridge Watch"),

  // Discord Bot Configuration
  DISCORD_BOT_TOKEN: z.string().optional(),
  DISCORD_CLIENT_ID: z.string().optional(),

  // Telegram Bot Configuration
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_WEBHOOK_URL: z.string().url().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),
  TELEGRAM_RATE_LIMIT_OUTBOUND_GLOBAL_PER_SEC: z.coerce.number().default(30),
  TELEGRAM_RATE_LIMIT_OUTBOUND_PER_CHAT_PER_SEC: z.coerce.number().default(1),
  TELEGRAM_RATE_LIMIT_INBOUND_COMMANDS_PER_WINDOW: z.coerce.number().default(5),
  TELEGRAM_RATE_LIMIT_INBOUND_WINDOW_SEC: z.coerce.number().default(30),
  TELEGRAM_ADMIN_CHAT_IDS: z.string().optional(),
  TELEGRAM_BOT_ENABLED: z.coerce.boolean().default(true),

  // Health Check Configuration
  HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().default(5000),
  HEALTH_CHECK_INTERVAL_MS: z.coerce.number().default(30000),
  HEALTH_CHECK_MEMORY_THRESHOLD: z.coerce.number().default(90),
  HEALTH_CHECK_DISK_THRESHOLD: z.coerce.number().default(80),
  HEALTH_CHECK_EXTERNAL_APIS: z.string().default("true"),

  // External Source Response Archive (#1162)
  // Captures raw upstream responses (price feeds, RPC providers, attestation
  // APIs) so a disputed data point can be traced back to exactly what the
  // source returned at collection time.
  EXTERNAL_SOURCE_ARCHIVE_ENABLED: z.coerce.boolean().default(true),
  // Default retention window before an archived response is eligible for
  // pruning. Individual sources may override this (see the service).
  EXTERNAL_SOURCE_ARCHIVE_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  // Hard cap on the stored body size, in bytes. Larger bodies are truncated and
  // flagged so the archive cannot be used to exhaust disk.
  EXTERNAL_SOURCE_ARCHIVE_MAX_BODY_BYTES: z.coerce.number().int().positive().default(256 * 1024),
  // Rows deleted per pruning batch, to keep the retention job off long locks.
  EXTERNAL_SOURCE_ARCHIVE_PRUNE_BATCH: z.coerce.number().int().positive().default(500),

  // CORS Configuration
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((val) => 
      val
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    ),

  // Slack Notifications
  SLACK_WEBHOOK_URL: z.string().url().optional(),

  // PagerDuty Notifications
  PAGERDUTY_ROUTING_KEY: z.string().optional(),
  PAGERDUTY_EVENTS_URL: z.string().url().optional(),

  // Data Validation Configuration
  VALIDATION_STRICT_MODE: z.coerce.boolean().default(false),
  VALIDATION_ADMIN_BYPASS: z.coerce.boolean().default(true),
  VALIDATION_BATCH_SIZE: z.coerce.number().default(100),
  VALIDATION_MAX_BATCH_SIZE: z.coerce.number().default(1000),
  VALIDATION_DUPLICATE_CHECK: z.coerce.boolean().default(true),
  VALIDATION_NORMALIZATION: z.coerce.boolean().default(true),
  VALIDATION_CONSISTENCY_CHECKS: z.coerce.boolean().default(true),
  VALIDATION_ERROR_THRESHOLD: z.coerce.number().default(0.1), // 10% error rate threshold
  VALIDATION_WARNING_THRESHOLD: z.coerce.number().default(0.3), // 30% warning threshold
  VALIDATION_DATA_QUALITY_THRESHOLD: z.coerce.number().default(70), // 70% quality score threshold

  // Wormhole multi-chain bridge watcher — lock contract + watched token address per EVM chain.
  WORMHOLE_TOKEN_BRIDGE_ETHEREUM_ADDRESS: z.string().optional(),
  WORMHOLE_TOKEN_BRIDGE_POLYGON_ADDRESS: z.string().optional(),
  WORMHOLE_TOKEN_BRIDGE_BASE_ADDRESS: z.string().optional(),
  WORMHOLE_WATCHED_TOKEN_ETHEREUM_ADDRESS: z.string().optional(),
  WORMHOLE_WATCHED_TOKEN_POLYGON_ADDRESS: z.string().optional(),
  WORMHOLE_WATCHED_TOKEN_BASE_ADDRESS: z.string().optional(),
  WORMHOLE_WATCHED_ASSET_SYMBOL: z.string().default("wETH"),
  WORMHOLE_WATCHED_ASSET_STELLAR_ISSUER: z.string().optional(),

  // Maintenance & Status Page
  MAINTENANCE_MODE: z.coerce.boolean().default(false),
  MAINTENANCE_MESSAGE: z.string().default(""),
  MAINTENANCE_SEVERITY: z.enum(["info", "warning", "critical"]).default("info"),
  STATUS_PAGE_URL: z.string().url().optional(),

  // Ingestion Confirmation Settings
  INGESTION_MIN_CONFIRMATIONS_STELLAR: z.coerce.number().default(3),
  INGESTION_MIN_CONFIRMATIONS_ETHEREUM: z.coerce.number().default(12),
  INGESTION_MIN_CONFIRMATIONS_POLYGON: z.coerce.number().default(12),
  INGESTION_MIN_CONFIRMATIONS_BASE: z.coerce.number().default(12),
  INGESTION_REORG_BUFFER_DEPTH: z.coerce.number().default(100),
  INGESTION_REORG_POLL_INTERVAL_MS: z.coerce.number().default(30_000),
  INGESTION_UNCONFIRMED_EVENT_TTL_MINUTES: z.coerce.number().default(60),

  // Privacy / redaction pipeline. Classifies sensitive fields centrally and
  // redacts them at every configured sink before persistence or transmission.
  // When disabled the pipeline passes payloads through untouched.
  REDACTION_ENABLED: z.coerce.boolean().default(true),
  // Hex (or ASCII) salt used to derive deterministic pseudonyms. Keep this
  // secret: it is the only thing that maps a pseudonym back to a candidate.
  // It is intentionally never stored alongside the redacted data.
  REDACTION_PSEUDONYM_SALT: z.string().default("bridge-watch-pseudonym-salt-dev"),
  // Namespace applied to pseudonyms so identical inputs under different
  // payload shapes stay distinct and rotation is scoped.
  REDACTION_PSEUDONYM_NAMESPACE: z.string().default("operational"),
  // Block (throw) instead of silently redacting when a secret is detected in
  // a sink that refuses unsafe payloads. Applies per-sink policy by default.
  REDACTION_BLOCK_ON_SECRET: z.coerce.boolean().default(false),
  // Persist redaction decisions to the audit table for post-hoc review.
  REDACTION_DECISION_LOG_ENABLED: z.coerce.boolean().default(true),
});

export type EnvConfig = z.infer<typeof envSchema>;

export interface StellarAssetConfig {
  code: string;
  issuer: string;
}

function validateIssuerAddress(asset: StellarAssetConfig): void {
  if (asset.issuer !== "native" && asset.issuer.length !== 56) {
    throw new Error(
      `[config] Invalid issuer for ${asset.code}: expected 56 chars, got ${asset.issuer.length}`
    );
  }
}

export const SUPPORTED_ASSETS: StellarAssetConfig[] = [
  { code: "XLM", issuer: "native" },
  { code: "USDC", issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" },
  { code: "PYUSD", issuer: "GBHZAE5IQTOPQZ66TFWZYIYCHQ6T3GMWHDKFEXAKYWJ2BHLZQ227KRYE" },
  { code: "EURC", issuer: "GDQOE23CFSUMSVZZ4YRVXGW7PCFNIAHLMRAHDE4Z32DIBQGH4KZZK2KZ" },
  { code: "FOBXX", issuer: "GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5" },
];

SUPPORTED_ASSETS.forEach(validateIssuerAddress);

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:", parsed.error.format());
  process.exit(1);
}

export const config: EnvConfig = parsed.data;

export const BRIDGE_MISMATCH_THRESHOLD = process.env.BRIDGE_MISMATCH_THRESHOLD
  ? parseFloat(process.env.BRIDGE_MISMATCH_THRESHOLD)
  : 0.01;

export const HEALTH_SCORE_THRESHOLD = process.env.HEALTH_SCORE_THRESHOLD
  ? parseFloat(process.env.HEALTH_SCORE_THRESHOLD)
  : 0.5;
