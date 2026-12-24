import { buildApp } from "./app.js";
import { ensureAdmin } from "./auth/routes.js";
import { config } from "./common/config.js";
import { pool } from "./db/pool.js";
import { redis } from "./db/redis.js";
import { startWorker } from "./workerLoop.js";

const app = await buildApp();
await ensureAdmin();
await app.listen({ port: config.port, host: "0.0.0.0" });
const stopWorker = config.runWorkerInApi ? startWorker() : undefined;

const shutdown = async () => {
  await stopWorker?.();
  await app.close();
  await pool.end();
  await redis.quit();
  process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
