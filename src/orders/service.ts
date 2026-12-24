import { createHash, randomUUID } from "node:crypto";
import type { AuthUser } from "../auth/tokens.js";
import { AppError, notFound } from "../common/error.js";
import { tx, pool } from "../db/pool.js";
import { enqueueDispatch } from "../dispatch/queue.js";
import { publishStatus } from "../tracking/events.js";
import { assertCanSee, getOrder, type OrderRow } from "./model.js";
import { assertTransition, type Status } from "./stateMachine.js";

// same JSON with keys in a different order must hash the same
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.entries(v).sort(([a], [b]) => a.localeCompare(b))
          .map(([k, val]) => `${JSON.stringify(k)}:${canonical(val)}`).join(",")}}`
      : JSON.stringify(v);

export type NewOrder = {
  restaurant_id: string;
  total: number;
  dropoff?: { lat: number; lng: number };
};

export async function createOrder(customerId: string, key: string, input: NewOrder, rawBody: unknown) {
  const hash = createHash("sha256").update(canonical(rawBody)).digest("hex");

  return tx(async (db) => {
    const restaurant = (await db.query<{ lat: number; lng: number }>(
      "SELECT lat, lng FROM restaurants WHERE id = $1", [input.restaurant_id])).rows[0];
    if (!restaurant) throw notFound("Restaurant");
    // no drop-off given: assume about 1 km from the restaurant
    const to = input.dropoff ?? { lat: restaurant.lat + 0.009, lng: restaurant.lng };

    const id = randomUUID();
    // the unique (customer_id, idempotency_key) makes concurrent retries safe
    const inserted = await db.query<OrderRow>(
      `INSERT INTO orders (id, customer_id, restaurant_id, status, total,
         pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, idempotency_key, request_hash)
       VALUES ($1,$2,$3,'PLACED',$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (customer_id, idempotency_key) DO NOTHING
       RETURNING *`,
      [id, customerId, input.restaurant_id, input.total,
        restaurant.lat, restaurant.lng, to.lat, to.lng, key, hash]);

    if (inserted.rows[0]) {
      await db.query(
        "INSERT INTO order_events (order_id, to_status, actor_id) VALUES ($1,'PLACED',$2)",
        [id, customerId]);
      return { order: inserted.rows[0], replayed: false };
    }

    const existing = (await db.query<OrderRow>(
      "SELECT * FROM orders WHERE customer_id = $1 AND idempotency_key = $2",
      [customerId, key])).rows[0];
    if (existing.request_hash !== hash) {
      throw new AppError(422, "IDEMPOTENCY_KEY_REUSED", "This key was used with a different request");
    }
    return { order: existing, replayed: true };
  });
}

export async function changeStatus(orderId: string, to: Status, user: AuthUser) {
  const order = await tx(async (db) => {
    const current = await getOrder(orderId, db, true); // row lock: one change at a time
    assertCanSee(current, user);
    assertTransition(current.status, to, user.role);

    if (to === "ACCEPTED" && current.payment_status !== "succeeded") {
      throw new AppError(409, "PAYMENT_REQUIRED", "The order has not been paid yet");
    }
    if (to === "PICKED_UP" && !current.rider_id) {
      throw new AppError(409, "NO_RIDER_ASSIGNED", "No rider is assigned to this order");
    }

    const updated = (await db.query<OrderRow>(
      "UPDATE orders SET status = $2, updated_at = now() WHERE id = $1 RETURNING *",
      [orderId, to])).rows[0];
    await db.query(
      "INSERT INTO order_events (order_id, from_status, to_status, actor_id) VALUES ($1,$2,$3,$4)",
      [orderId, current.status, to, user.id]);

    // free the rider's slot exactly once, in the same transaction
    if ((to === "DELIVERED" || to === "CANCELLED") && current.rider_id) {
      await db.query("UPDATE riders SET active_orders = active_orders - 1 WHERE id = $1",
        [current.rider_id]);
    }
    if (to === "CANCELLED") {
      await db.query(
        "UPDATE offers SET status = 'expired', responded_at = now() WHERE order_id = $1 AND status = 'pending'",
        [orderId]);
    }
    return updated;
  });

  // after commit, so nobody is told about a change that rolled back
  if (to === "READY") await enqueueDispatch(orderId);
  await publishStatus(order);
  return order;
}

export async function riderHasPendingOffer(orderId: string, riderId: string) {
  const { rowCount } = await pool.query(
    "SELECT 1 FROM offers WHERE order_id = $1 AND rider_id = $2 AND status = 'pending'",
    [orderId, riderId]);
  return Boolean(rowCount);
}
