import { pool } from "./db/pool.js";
import { redis } from "./db/redis.js";
import { startWorker } from "./workerLoop.js";

const stop = startWorker();

const shutdown = async () => {
  console.log("[worker] shutting down");
  await stop();
  await pool.end();
  await redis.quit();
  process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
