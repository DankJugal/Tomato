import { randomUUID } from "node:crypto";
import { config } from "../common/config.js";
import { pool, tx } from "../db/pool.js";
import { nearbyRiders } from "../location/store.js";
import { dropoff, pickup, type OrderRow } from "../orders/model.js";
import { distanceM } from "../common/geo.js";
import { enqueueDispatch } from "./queue.js";

const RETRY_MS = 2000;

type Candidate = { id: string; distanceM: number; active: number };

async function eligible(order: OrderRow): Promise<Candidate[]> {
  const near = await nearbyRiders(pickup(order));
  if (!near.length) return [];
  const { rows } = await pool.query<{ id: string; active_orders: number }>(
    `SELECT r.id, r.active_orders FROM riders r
      WHERE r.id = ANY($1::uuid[]) AND r.active_orders < r.capacity
        AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.rider_id = r.id AND f.status = 'pending')
        AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id = $2 AND f.rider_id = r.id
                          AND f.created_at > now() - make_interval(secs => $3))`,
    [near.map((r) => r.id), order.id, config.reofferAfterMs / 1000]);
  const active = new Map(rows.map((r) => [r.id, r.active_orders]));
  return near.filter((r) => active.has(r.id)).map((r) => ({ ...r, active: active.get(r.id)! }));
}

// Batching: if a rider already carries a similar trip and is nearly as close, try them first.
async function preferBatch(order: OrderRow, candidates: Candidate[]) {
  const limit = (candidates[0]?.distanceM ?? 0) + config.batchExtraM;
  const busy = candidates.filter((c) => c.active > 0 && c.distanceM <= limit);
  if (!busy.length) return candidates;
  const { rows } = await pool.query<OrderRow>(
    "SELECT * FROM orders WHERE rider_id = ANY($1::uuid[]) AND status IN ('ACCEPTED','READY')",
    [busy.map((c) => c.id)]);
  const match = busy.find((c) => rows.some((o) => o.rider_id === c.id &&
    distanceM(pickup(o), pickup(order)) <= config.batchPickupM &&
    distanceM(dropoff(o), dropoff(order)) <= config.batchDropoffM));
  return match ? [match, ...candidates.filter((c) => c !== match)] : candidates;
}

// Returns the offered rider id, or null. Safe to run in many workers at once.
export async function dispatchOrder(orderId: string): Promise<string | null> {
  const order = (await pool.query<OrderRow>(
    "SELECT * FROM orders WHERE id = $1 AND status = 'READY' AND rider_id IS NULL", [orderId])).rows[0];
  if (!order) return null;

  for (const candidate of await preferBatch(order, await eligible(order))) {
    const outcome = await tx(async (db) => {
      // lock order, then rider; re-check everything under the locks
      const open = await db.query(
        `SELECT 1 FROM orders WHERE id = $1 AND status = 'READY' AND rider_id IS NULL FOR UPDATE`, [orderId]);
      if (!open.rowCount) return "stop";
      const pending = await db.query(
        "SELECT 1 FROM offers WHERE order_id = $1 AND status = 'pending'", [orderId]);
      if (pending.rowCount) return "stop";
      const free = await db.query(
        "SELECT 1 FROM riders WHERE id = $1 AND active_orders < capacity FOR UPDATE SKIP LOCKED",
        [candidate.id]);
      if (!free.rowCount) return "next";
      // the partial unique indexes are the last line of defence
      const made = await db.query(
        `INSERT INTO offers (id, order_id, rider_id, status, distance_m, expires_at)
         VALUES ($1,$2,$3,'pending',$4, clock_timestamp() + make_interval(secs => $5))
         ON CONFLICT DO NOTHING`,
        [randomUUID(), orderId, candidate.id, candidate.distanceM, config.offerTtlMs / 1000]);
      return made.rowCount ? "offered" : "next";
    });

    if (outcome === "stop") return null;
    if (outcome === "offered") {
      await enqueueDispatch(orderId, config.offerTtlMs + 100);
      return candidate.id;
    }
  }
  await enqueueDispatch(orderId, RETRY_MS); // nobody free right now
  return null;
}
