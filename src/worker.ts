import { config } from "./common/config.js";
import { pool } from "./db/pool.js";
// import { expireOffers } from "./dispatch/expire.js";
// import { dispatchReadyOrders } from "./dispatch/dispatch.js";
// import { markOfflineRiders } from "./location/offline.js";

let running = true;
let lastOfflineSweep = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runSafely(name: string, job: () => Promise<unknown>) {
  try {
    await job();
  } catch (err) {
    console.error(`[worker] ${name} failed:`, err);
  }
}

async function tick() {
  await runSafely("expire offers", async () => {
    // await expireOffers(pool);
  });

  await runSafely("dispatch", async () => {
    // await dispatchReadyOrders(pool);
  });

  if (Date.now() - lastOfflineSweep >= config.offlineSweepIntervalMs) {
    lastOfflineSweep = Date.now();
    await runSafely("offline sweep", async () => {
      // await markOfflineRiders(pool);
    });
  }
}

async function loop() {
  console.log("[worker] started");
  while (running) {
    const started = Date.now();
    await tick();
    const elapsed = Date.now() - started;
    await sleep(Math.max(0, config.dispatchIntervalMs - elapsed));
  }
}

const shutdown = async () => {
  console.log("[worker] shutting down");
  running = false;
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

async function main() {
  await loop();
}

main().catch((err) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});