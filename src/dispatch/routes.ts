import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { assertSelf, requireRole } from "../auth/guard.js";
import * as docs from "../common/docs.js";
import { idParams, latLng, uuid } from "../common/schema.js";
import { pool } from "../db/pool.js";
import { recordPing } from "../location/store.js";
import { orderJson } from "../orders/model.js";
import { acceptOffer } from "./accept.js";

const acceptParams = z.object({ id: uuid, offerId: uuid });

export async function riderRoutes(app: FastifyInstance) {
  app.post("/api/riders/:id/location", {
    schema: { tags: ["riders"], summary: "Location ping (every 5 s; silent for 60 s = offline)", security: [{ bearer: [] }],
      params: idParams, body: latLng, response: docs.responses(200, docs.ok, 401, 403, 422) },
    onRequest: requireRole("rider"),
  }, async (req) => {
    const { id } = req.params as z.infer<typeof idParams>;
    assertSelf(req, id);
    await recordPing(id, req.body as z.infer<typeof latLng>);
    return { ok: true };
  });

  app.get("/api/riders/:id/offers", {
    schema: { tags: ["riders"], summary: "Open offers for this rider", security: [{ bearer: [] }],
      params: idParams, response: docs.responses(200, docs.offers, 401, 403, 422) },
    onRequest: requireRole("rider", "admin"),
  }, async (req) => {
    const { id } = req.params as z.infer<typeof idParams>;
    assertSelf(req, id);
    const { rows } = await pool.query(
      `SELECT id AS offer_id, order_id, distance_m, expires_at FROM offers
        WHERE rider_id = $1 AND status = 'pending' AND expires_at > clock_timestamp()`, [id]);
    return { offers: rows };
  });

  app.post("/api/riders/:id/offers/:offerId/accept", {
    schema: { tags: ["riders"], summary: "Accept an offer within 30 s", security: [{ bearer: [] }],
      description: "409 codes: OFFER_EXPIRED, ORDER_UNAVAILABLE, CAPACITY_FULL.",
      params: acceptParams, response: docs.responses(200, docs.accepted, 401, 403, 404, 409, 422) },
    onRequest: requireRole("rider"),
  }, async (req) => {
    const { id, offerId } = req.params as z.infer<typeof acceptParams>;
    assertSelf(req, id);
    const order = await acceptOffer(id, offerId);
    return { offer_id: offerId, order_id: order.id, status: "accepted", order: orderJson(order) };
  });
}
