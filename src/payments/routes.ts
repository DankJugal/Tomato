import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../common/config.js";
import * as docs from "../common/docs.js";
import { AppError } from "../common/error.js";
import { uuid } from "../common/schema.js";
import { tx } from "../db/pool.js";
import { getOrder } from "../orders/model.js";
import { publishStatus } from "../tracking/events.js";
import { verifySignature } from "./signature.js";

const event = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  data: z.object({ order_id: uuid, amount: z.number().positive() }),
});

export async function paymentRoutes(app: FastifyInstance) {
  app.post("/api/payments/webhook", {
    schema: {
      tags: ["payments"],
      summary: "Payment provider webhook",
      description: "X-Signature is `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, \"<t>.<raw body>\")>`. " +
        "Timestamps older than 5 minutes are rejected. A repeated event id returns `duplicate`.",
      response: docs.responses(200, docs.webhookResult, 401, 404, 422),
    },
    // shown in the docs, but not validated by Fastify: the signature must be checked first
    config: { docs: { body: event, headers: z.object({ "x-signature": z.string() }) } },
  }, async (req) => {
    if (!config.webhookSecret) throw new AppError(500, "INTERNAL", "Webhook secret not configured");
    // signature first, over the exact bytes received; only then look at the content
    const ok = verifySignature(req.headers["x-signature"] as string | undefined,
      req.rawBody ?? Buffer.alloc(0), config.webhookSecret, config.webhookToleranceSec);
    if (!ok) throw new AppError(401, "INVALID_SIGNATURE", "Signature is missing, wrong or expired");

    const parsed = event.safeParse(req.body);
    if (!parsed.success) throw new AppError(422, "VALIDATION_ERROR", "Unrecognised event body");
    const { id, type, data } = parsed.data;
    if (type !== "payment.succeeded") return { status: "ignored" };

    const result = await tx(async (db) => {
      const order = await getOrder(data.order_id, db, true);
      // primary key on the event id: a replay inserts nothing
      const inserted = await db.query(
        `INSERT INTO payment_events (provider_event_id, type, order_id, amount, payload)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (provider_event_id) DO NOTHING`,
        [id, type, order.id, data.amount, req.body]);
      if (!inserted.rowCount) return { status: "duplicate" as const, order };

      if (Math.round(data.amount * 100) !== Math.round(Number(order.total) * 100)) {
        throw new AppError(422, "AMOUNT_MISMATCH", "Paid amount does not match the order total");
      }
      await db.query(
        "UPDATE orders SET payment_status = 'succeeded', updated_at = now() WHERE id = $1", [order.id]);
      return { status: "processed" as const, order: { ...order, payment_status: "succeeded" as const } };
    });

    if (result.status === "processed") await publishStatus(result.order);
    return { status: result.status };
  });
}
