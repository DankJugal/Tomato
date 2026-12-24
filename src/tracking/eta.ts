import { type Point, travelSeconds } from "../common/geo.js";
import { dropoff, pickup, type OrderRow } from "../orders/model.js";

const PREP_SEC = 15 * 60;

export function etaSeconds(order: OrderRow, rider: Point | null): number | null {
  if (order.status === "CANCELLED") return null;
  if (order.status === "DELIVERED") return 0;
  if (order.status === "PICKED_UP") return Math.round(travelSeconds(rider ?? pickup(order), dropoff(order)));

  const age = (Date.now() - order.created_at.getTime()) / 1000;
  const prep = order.status === "READY" ? 0 : Math.max(60, PREP_SEC - age);
  const toPickup = rider ? travelSeconds(rider, pickup(order)) : 300;
  return Math.round(Math.max(prep, toPickup) + travelSeconds(pickup(order), dropoff(order)));
}
