const num = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

const production = process.env.NODE_ENV === "production";
if (production && !process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET must be set in production");
}

export const config = {
  port: num("PORT", 8000),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/tomato",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6380",
  logLevel: process.env.LOG_LEVEL ?? "info",

  jwtSecret: process.env.JWT_SECRET ?? "dev-only-secret",
  webhookSecret: process.env.WEBHOOK_SECRET ?? "",
  webhookToleranceSec: 300,
  enableEval: process.env.ENABLE_EVAL === "true",
  adminEmail: process.env.ADMIN_EMAIL,
  adminPassword: process.env.ADMIN_PASSWORD,

  // one deployable: run the dispatch loop beside the API (still never inside a request)
  runWorkerInApi: process.env.RUN_WORKER_IN_API === "true",
  workerTickMs: num("WORKER_TICK_MS", 200),
  dispatchRadiusM: num("DISPATCH_RADIUS_M", 5000),
  offerTtlMs: num("OFFER_TTL_MS", 30_000),
  reofferAfterMs: num("REOFFER_AFTER_MS", 120_000),
  riderStaleMs: num("RIDER_STALE_MS", 60_000),
  offlineSweepIntervalMs: 5_000,
  reconcileIntervalMs: 5_000,

  // batching: a busy rider is preferred only for a similar trip, and only if nearly as close
  batchPickupM: 500,
  batchDropoffM: 2000,
  batchExtraM: 500,

  orderRateLimit: num("ORDER_RATE_LIMIT", 600),     // per customer per minute
  supportRateLimit: num("SUPPORT_RATE_LIMIT", 20),  // per user per minute
  loginRateLimit: num("LOGIN_RATE_LIMIT", 20),      // per IP per minute

  supportModel: process.env.SUPPORT_MODEL ?? "claude-opus-5-6",
  supportUseLlm: Boolean(
    process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.SUPPORT_LLM === "true",
  ),
};
