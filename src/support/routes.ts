import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireRole } from "../auth/guard.js";
import { config } from "../common/config.js";
import * as docs from "../common/docs.js";
import { notFound } from "../common/error.js";
import { rateLimit } from "../common/rateLimit.js";
import { uuid } from "../common/schema.js";
import { pool } from "../db/pool.js";
import { answerQuestion } from "./agent.js";
import { classifyDelay, recordDelay } from "./classify.js";

const askBody = z.object({ question: z.string().min(1).max(500), order_id: uuid.optional() });

export async function supportRoutes(app: FastifyInstance) {
  app.post("/api/support/ask", {
    schema: { tags: ["support"], summary: "Ask where an order is or why it is late (customer)", security: [{ bearer: [] }],
      description: "Without order_id the latest order is used. source says whether a model (llm) or fixed rules wrote the answer.",
      body: askBody, response: docs.responses(200, docs.answer, 401, 403, 404, 422, 429) },
    onRequest: requireRole("customer"),
    preHandler: rateLimit("support", config.supportRateLimit),
  }, async (req) => {
    const { question, order_id } = req.body as z.infer<typeof askBody>;
    if (order_id) {
      const own = await pool.query("SELECT 1 FROM orders WHERE id = $1 AND customer_id = $2",
        [order_id, req.user!.id]);
      if (!own.rowCount) throw notFound("Order");
    }
    const result = await answerQuestion(req.user!.id, question, order_id,
      (err) => req.log.warn({ err }, "support model failed, using rules"));
    if (result.delay_reason && result.order_id) await recordDelay(await classifyDelay(result.order_id));
    return result;
  });

  // ops view: why are live orders late?
  app.get("/api/admin/delays", {
    schema: { tags: ["support"], summary: "Late orders grouped by delay reason (admin)", security: [{ bearer: [] }],
      response: docs.responses(200, docs.delays, 401, 403) },
    onRequest: requireRole("admin"),
  }, async () => {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') AND payment_status = 'succeeded'
        ORDER BY created_at LIMIT 100`);
    const reports = await Promise.all(rows.map((r) => classifyDelay(r.id)));
    const late = reports.filter((r) => r.late);
    for (const report of late) await recordDelay(report);
    const summary: Record<string, number> = {};
    for (const r of late) summary[r.reason] = (summary[r.reason] ?? 0) + 1;
    return { checked: reports.length, summary, late };
  });
}
