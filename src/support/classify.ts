// Delay reasons come from timestamps and rules, never from a language model.
import { travelSeconds } from "../common/geo.js";
import { pool } from "../db/pool.js";
import { dropoff, getOrder, pickup } from "../orders/model.js";

export type DelayReason = "RESTAURANT_SLOW" | "NO_RIDER" | "RIDER_PICKUP_WAIT" | "TRAFFIC" | "NONE";

const LIMITS = { prepSec: 20 * 60, riderSec: 2 * 60, pickupSec: 10 * 60, travelGraceSec: 5 * 60 };

export async function timeline(orderId: string) {
  const { rows } = await pool.query<{ status: string; at: Date }>(
    "SELECT to_status AS status, created_at AS at FROM order_events WHERE order_id = $1 ORDER BY created_at, id",
    [orderId]);
  return rows;
}

export async function classifyDelay(orderId: string) {
  const order = await getOrder(orderId);
  const events = await timeline(orderId);
  const at = (status: string) => events.find((e) => e.status === status)?.at.getTime();
  const assigned = (await pool.query<{ at: Date }>(
    "SELECT responded_at AS at FROM offers WHERE order_id = $1 AND status = 'accepted'",
    [orderId])).rows[0]?.at.getTime();

  const end = at("DELIVERED") ?? at("CANCELLED") ?? Date.now();
  const sec = (from?: number, to?: number) => (from ? ((to ?? end) - from) / 1000 : 0);

  const ready = at("READY");
  const picked = at("PICKED_UP");
  const measured = {
    prep_seconds: Math.round(sec(at("ACCEPTED"), ready)),
    rider_search_seconds: Math.round(sec(ready, assigned)),
    pickup_wait_seconds: Math.round(assigned && ready ? sec(Math.max(assigned, ready), picked) : 0),
    travel_seconds: Math.round(sec(picked, at("DELIVERED"))),
    expected_travel_seconds: Math.round(travelSeconds(pickup(order), dropoff(order))),
  };

  // how far each stage ran over its limit; the worst one wins
  const excess: [DelayReason, number][] = [
    ["RESTAURANT_SLOW", measured.prep_seconds - LIMITS.prepSec],
    ["NO_RIDER", measured.rider_search_seconds - LIMITS.riderSec],
    ["RIDER_PICKUP_WAIT", measured.pickup_wait_seconds - LIMITS.pickupSec],
    ["TRAFFIC", measured.travel_seconds - measured.expected_travel_seconds * 1.5 - LIMITS.travelGraceSec],
  ];
  const [worst, over] = excess.sort((a, b) => b[1] - a[1])[0];
  const reason: DelayReason = over > 0 ? worst : "NONE";

  return { order_id: orderId, reason, late: reason !== "NONE", measured };
}

export async function recordDelay(report: Awaited<ReturnType<typeof classifyDelay>>) {
  await pool.query("INSERT INTO delay_reports (order_id, reason, details) VALUES ($1,$2,$3)",
    [report.order_id, report.reason, report.measured]);
}
