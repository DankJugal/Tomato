// Read-only tools. The customer id comes from the login token, never from the model or the question.
import { pool } from "../db/pool.js";
import { riderPosition } from "../location/store.js";
import type { OrderRow } from "../orders/model.js";
import { etaSeconds } from "../tracking/eta.js";
import { classifyDelay, timeline } from "./classify.js";

export const TOOL_NAMES = ["get_order", "get_order_timeline", "get_delay_analysis"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

async function ownOrder(customerId: string, orderId?: string) {
  const { rows } = await pool.query<OrderRow>(
    orderId
      ? "SELECT * FROM orders WHERE customer_id = $1 AND id = $2"
      : "SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 1",
    orderId ? [customerId, orderId] : [customerId]);
  return rows[0];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// orderId "" means the customer's most recent order
export async function runTool(customerId: string, name: ToolName, orderId?: string) {
  if (orderId && !UUID.test(orderId)) return { error: "No such order" };
  const order = await ownOrder(customerId, orderId || undefined);
  if (!order) return { error: "No such order" };

  if (name === "get_order") {
    const rider = order.rider_id ? await riderPosition(order.rider_id) : null;
    return {
      order_id: order.id,
      status: order.status,
      payment_status: order.payment_status,
      total: Number(order.total),
      rider_assigned: Boolean(order.rider_id),
      eta_minutes: (() => {
        const eta = etaSeconds(order, rider);
        return eta === null ? null : Math.ceil(eta / 60);
      })(),
    };
  }
  if (name === "get_order_timeline") return { order_id: order.id, events: await timeline(order.id) };
  return classifyDelay(order.id);
}
