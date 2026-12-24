import { redis } from "../db/redis.js";
import type { OrderRow } from "../orders/model.js";

export const publishStatus = (o: Pick<OrderRow, "id" | "status" | "rider_id">) =>
  redis.publish(`order:${o.id}`, JSON.stringify({ type: "status", status: o.status, rider_id: o.rider_id }));
