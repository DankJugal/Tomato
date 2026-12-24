import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireRole } from "../auth/guard.js";
import * as docs from "../common/docs.js";
import { config } from "../common/config.js";
import { AppError } from "../common/error.js";
import { rateLimit } from "../common/rateLimit.js";
import { idParams, latLng, uuid } from "../common/schema.js";
import { riderPosition } from "../location/store.js";
import { etaSeconds } from "../tracking/eta.js";
import { assertCanSee, getOrder, orderJson } from "./model.js";
import { changeStatus, createOrder, riderHasPendingOffer } from "./service.js";
import { STATUSES } from "./stateMachine.js";

const money = z.number().positive().max(1_000_000);
const createBody = z
  .looseObject({
    restaurant_id: uuid,
    total: money.optional(),
    amount: money.optional(),
    items: z.array(z.looseObject({
      price: money.optional(),
      quantity: z.int().positive().max(100).optional(),
      qty: z.int().positive().max(100).optional(),
    })).min(1).max(100).optional(),
    dropoff: latLng.optional(),
    delivery_location: latLng.optional(),
  })
  .refine((b) => b.total ?? b.amount ?? b.items?.every((i) => i.price), {
    message: "total or priced items required", path: ["total"],
  });

const statusBody = z.object({ status: z.enum(STATUSES) });
const keyHeader = z.looseObject({ "idempotency-key": z.string().min(1).max(200) });

export async function orderRoutes(app: FastifyInstance) {
  app.post("/api/orders", {
    schema: { tags: ["orders"], summary: "Create an order (customer)", security: [{ bearer: [] }],
      description: "Send total, or items that all have a price. The same Idempotency-Key with the same body returns the same order.",
      body: createBody, headers: keyHeader, response: docs.responses(201, docs.order, 401, 403, 404, 422, 429) },
    onRequest: requireRole("customer"),
    preHandler: rateLimit("orders", config.orderRateLimit),
  }, async (req, reply) => {
    const body = req.body as z.infer<typeof createBody>;
    const raw = JSON.parse(req.rawBody!.toString("utf8"));
    const total = body.total ?? body.amount ??
      body.items!.reduce((sum, i) => sum + i.price! * (i.quantity ?? i.qty ?? 1), 0);
    const rounded = Math.round(total * 100) / 100;
    if (rounded <= 0 || rounded > 1_000_000) {
      throw new AppError(422, "VALIDATION_ERROR", "total is out of range");
    }

    const { order, replayed } = await createOrder(
      req.user!.id,
      req.headers["idempotency-key"] as string,
      { restaurant_id: body.restaurant_id, total: rounded, dropoff: body.dropoff ?? body.delivery_location },
      raw,
    );
    if (replayed) reply.header("idempotent-replayed", "true");
    return reply.code(201).send(orderJson(order));
  });

  app.post("/api/orders/:id/status", {
    schema: { tags: ["orders"], summary: "Move an order to its next status", security: [{ bearer: [] }],
      description: "PLACED > ACCEPTED (needs payment) > READY > PICKED_UP > DELIVERED. Restaurant: ACCEPTED, READY. Rider: PICKED_UP, DELIVERED. CANCELLED: customer while PLACED, restaurant up to ACCEPTED, admin up to READY.",
      params: idParams, body: statusBody, response: docs.responses(200, docs.order, 401, 403, 404, 409, 422) },
    onRequest: requireRole("customer", "restaurant", "rider", "admin"),
  }, async (req) => {
    const { id } = req.params as z.infer<typeof idParams>;
    const { status } = req.body as z.infer<typeof statusBody>;
    return orderJson(await changeStatus(id, status, req.user!));
  });

  app.get("/api/orders/:id", {
    schema: { tags: ["orders"], summary: "Order with rider location and ETA", security: [{ bearer: [] }],
      params: idParams, response: docs.responses(200, docs.orderDetail, 401, 403, 404, 422) },
    onRequest: requireRole("customer", "restaurant", "rider", "admin"),
  }, async (req) => {
    const { id } = req.params as z.infer<typeof idParams>;
    const order = await getOrder(id);
    const offered = req.user!.role === "rider" && (await riderHasPendingOffer(id, req.user!.id));
    if (!offered) assertCanSee(order, req.user!);
    const rider = order.rider_id ? await riderPosition(order.rider_id) : null;
    return { ...orderJson(order), rider_location: rider, eta_seconds: etaSeconds(order, rider) };
  });
}
