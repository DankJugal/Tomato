import { AppError, notFound } from "../common/error.js";
import { pool, tx } from "../db/pool.js";
import { riderPosition } from "../location/store.js";
import { getOrder, type OrderRow } from "../orders/model.js";
import { publishStatus } from "../tracking/events.js";

export async function acceptOffer(riderId: string, offerId: string) {
  const found = (await pool.query<{ order_id: string }>(
    "SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2", [offerId, riderId])).rows[0];
  if (!found) throw notFound("Offer");

  const { order, fresh } = await tx(async (db) => {
    // lock order, then rider, then offer; everything below sees a frozen state
    const current = await getOrder(found.order_id, db, true);
    const rider = (await db.query<{ active_orders: number; capacity: number }>(
      "SELECT active_orders, capacity FROM riders WHERE id = $1 FOR UPDATE", [riderId])).rows[0];
    // clock_timestamp(), not now(): time may have passed while waiting for the locks
    const offer = (await db.query<{ status: string; live: boolean }>(
      "SELECT status, expires_at > clock_timestamp() AS live FROM offers WHERE id = $1 FOR UPDATE",
      [offerId])).rows[0];

    if (offer.status === "accepted" && current.rider_id === riderId) {
      return { order: current, fresh: false }; // a retried request
    }
    if (offer.status !== "pending" || !offer.live) {
      throw new AppError(409, "OFFER_EXPIRED", "This offer is no longer open");
    }
    if (current.status !== "READY" || current.rider_id) {
      throw new AppError(409, "ORDER_UNAVAILABLE", "This order is no longer available");
    }
    if (rider.active_orders >= rider.capacity) {
      throw new AppError(409, "CAPACITY_FULL", "You cannot carry more orders");
    }

    await db.query("UPDATE offers SET status = 'accepted', responded_at = now() WHERE id = $1", [offerId]);
    const updated = (await db.query<OrderRow>(
      "UPDATE orders SET rider_id = $2, updated_at = now() WHERE id = $1 RETURNING *",
      [current.id, riderId])).rows[0];
    await db.query("UPDATE riders SET active_orders = active_orders + 1 WHERE id = $1", [riderId]);
    return { order: updated, fresh: true };
  });

  if (fresh) {
    const at = await riderPosition(riderId);
    if (at) {
      await pool.query(
        `INSERT INTO rider_locations (rider_id, lat, lng) VALUES ($1,$2,$3)
         ON CONFLICT (rider_id) DO UPDATE SET lat = $2, lng = $3, updated_at = now()`,
        [riderId, at.lat, at.lng]);
    }
    await publishStatus(order);
  }
  return order;
}
