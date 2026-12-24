import type pg from "pg";
import type { AuthUser } from "../auth/tokens.js";
import { forbidden, notFound } from "../common/error.js";
import { pool } from "../db/pool.js";
import type { Status } from "./stateMachine.js";

export type OrderRow = {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: Status;
  payment_status: "pending" | "succeeded" | "failed";
  total: string;
  pickup_lat: number;
  pickup_lng: number;
  dropoff_lat: number;
  dropoff_lng: number;
  request_hash: string;
  created_at: Date;
  updated_at: Date;
};

export async function getOrder(id: string, db: pg.Pool | pg.PoolClient = pool, lock = false) {
  const { rows } = await db.query<OrderRow>(
    `SELECT * FROM orders WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id]);
  if (!rows[0]) throw notFound("Order");
  return rows[0];
}

export function assertCanSee(order: OrderRow, user: AuthUser) {
  const mine =
    user.role === "admin" ||
    (user.role === "customer" && order.customer_id === user.id) ||
    (user.role === "restaurant" && order.restaurant_id === user.id) ||
    (user.role === "rider" && order.rider_id === user.id);
  if (!mine) throw forbidden("This order is not yours");
}

export const pickup = (o: OrderRow) => ({ lat: o.pickup_lat, lng: o.pickup_lng });
export const dropoff = (o: OrderRow) => ({ lat: o.dropoff_lat, lng: o.dropoff_lng });

export const orderJson = (o: OrderRow) => ({
  id: o.id,
  status: o.status,
  total: Number(o.total),
  payment_status: o.payment_status,
  customer_id: o.customer_id,
  restaurant_id: o.restaurant_id,
  rider_id: o.rider_id,
  pickup: pickup(o),
  dropoff: dropoff(o),
  created_at: o.created_at,
  updated_at: o.updated_at,
});
