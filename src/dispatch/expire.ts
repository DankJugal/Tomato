import { pool } from "../db/pool.js";
import { enqueueDispatch } from "./queue.js";

export async function expireOffers() {
  const { rows } = await pool.query<{ order_id: string }>(
    `UPDATE offers SET status = 'expired', responded_at = now()
      WHERE status = 'pending' AND expires_at <= clock_timestamp()
      RETURNING order_id`);
  for (const { order_id } of rows) await enqueueDispatch(order_id); // next rider
  return rows.length;
}
