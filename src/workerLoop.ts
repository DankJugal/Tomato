import { config } from "./common/config.js";
import { dispatchOrder } from "./dispatch/dispatch.js";
import { expireOffers } from "./dispatch/expire.js";
import { popDue, reconcileQueue } from "./dispatch/queue.js";
import { markOfflineRiders } from "./location/offline.js";

const CONCURRENCY = 8;

async function runSafely(name: string, job: () => Promise<unknown>) {
  try {
    await job();
  } catch (err) {
    console.error(`[worker] ${name} failed:`, err);
  }
}

async function dispatchDue() {
  const ids = await popDue();
  for (let i = 0; i < ids.length; i += CONCURRENCY) {
    // a failed job is re-added by reconcileQueue
    await Promise.all(ids.slice(i, i + CONCURRENCY).map((id) =>
      runSafely(`dispatch ${id}`, () => dispatchOrder(id))));
  }
}

// returns a function that stops the loop after the current tick
export function startWorker() {
  let running = true;
  let lastSweep = 0;
  let lastReconcile = 0;

  const done = (async () => {
    console.log("[worker] started");
    while (running) {
      const started = Date.now();
      await runSafely("expire offers", expireOffers);
      if (started - lastReconcile >= config.reconcileIntervalMs) {
        lastReconcile = started;
        await runSafely("reconcile", reconcileQueue);
      }
      if (started - lastSweep >= config.offlineSweepIntervalMs) {
        lastSweep = started;
        await runSafely("offline sweep", markOfflineRiders);
      }
      await runSafely("dispatch", dispatchDue);
      await new Promise((r) => setTimeout(r, Math.max(0, config.workerTickMs - (Date.now() - started))));
    }
  })();

  return async () => {
    running = false;
    await done;
  };
}
