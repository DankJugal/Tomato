// A delayed queue: a Redis sorted set of order ids, scored by when they are due.
import { pool } from "../db/pool.js";
import { redis } from "../db/redis.js";

export const QUEUE_KEY = "dispatch:queue";

export const enqueueDispatch = (orderId: string, delayMs = 0) =>
  redis.zadd(QUEUE_KEY, Date.now() + delayMs, orderId);

// read and remove in one step, so two workers never take the same job
const POP_DUE = `
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
if #ids > 0 then redis.call('ZREM', KEYS[1], unpack(ids)) end
return ids`;

export const popDue = async (limit = 100) =>
  (await redis.eval(POP_DUE, 1, QUEUE_KEY, Date.now(), limit)) as string[];

// safety net: Postgres is the truth, so a lost job (crash, Redis restart) is re-added
export async function reconcileQueue() {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT o.id FROM orders o
      WHERE o.status = 'READY' AND o.rider_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.status = 'pending')
      ORDER BY o.updated_at LIMIT 1000`);
  for (const { id } of rows) await redis.zadd(QUEUE_KEY, "NX", Date.now(), id);
}
