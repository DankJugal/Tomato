import { config } from "../common/config.js";
import { pool, tx } from "../db/pool.js";
import { redis } from "../db/redis.js";
import { enqueueDispatch } from "../dispatch/queue.js";
import type { OrderRow } from "../orders/model.js";
import { publishStatus } from "../tracking/events.js";
import { GEO_KEY, SEEN_KEY } from "./store.js";

// atomic: a ping arriving at the same moment cannot be half-removed
const REMOVE_STALE = `
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 500)
local out = {}
for _, id in ipairs(ids) do
  local pos = redis.call('GEOPOS', KEYS[2], id)[1]
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
  if pos then table.insert(out, {id, pos[1], pos[2]}) else table.insert(out, {id}) end
end
return out`;

export async function markOfflineRiders() {
  const cutoff = Date.now() - config.riderStaleMs;
  const gone = (await redis.eval(REMOVE_STALE, 2, SEEN_KEY, GEO_KEY, cutoff)) as string[][];

  for (const [riderId, lng, lat] of gone) {
    if (lat) {
      await pool.query(
        `INSERT INTO rider_locations (rider_id, lat, lng) VALUES ($1,$2,$3)
         ON CONFLICT (rider_id) DO UPDATE SET lat = $2, lng = $3, updated_at = now()`,
        [riderId, Number(lat), Number(lng)]);
    }
    await releaseRider(riderId);
  }
  return gone.length;
}

// orders not yet picked up go back to dispatch
async function releaseRider(riderId: string) {
  const released = await tx(async (db) => {
    // lock order rows before the rider row, the same order as everywhere else
    const { rows } = await db.query<OrderRow>(
      "SELECT * FROM orders WHERE rider_id = $1 AND status = 'READY' ORDER BY id FOR UPDATE", [riderId]);
    await db.query("UPDATE riders SET online = false WHERE id = $1", [riderId]);
    await db.query(
      "UPDATE offers SET status = 'expired', responded_at = now() WHERE rider_id = $1 AND status = 'pending'",
      [riderId]);
    for (const order of rows) {
      await db.query("UPDATE orders SET rider_id = NULL, updated_at = now() WHERE id = $1", [order.id]);
      await db.query(
        "UPDATE offers SET status = 'expired' WHERE order_id = $1 AND status = 'accepted'", [order.id]);
    }
    if (rows.length) {
      await db.query("UPDATE riders SET active_orders = active_orders - $2 WHERE id = $1",
        [riderId, rows.length]);
    }
    return rows;
  });

  for (const order of released) {
    await enqueueDispatch(order.id);
    await publishStatus({ ...order, rider_id: null });
  }
}
