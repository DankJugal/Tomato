export const config = {
  port: Number(process.env.PORT ?? 8000),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/tomato",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  enableEval: process.env.ENABLE_EVAL === "true",
  webhookSecret: process.env.WEBHOOK_SECRET ?? "",
  dispatchIntervalMs: 1000,
  offlineSweepIntervalMs: 10_000,
};