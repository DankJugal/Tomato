import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import * as docs from "../src/common/docs.js";
import { pool } from "../src/db/pool.js";
import { redis } from "../src/db/redis.js";
import { dispatchOrder } from "../src/dispatch/dispatch.js";
import { accept, actors, auth, create, HUB, offersFor, ping, readyOrder, reset, webhook } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); });
beforeEach(reset);
afterAll(async () => { await app.close(); await pool.end(); await redis.quit(); });

describe("OpenAPI page", () => {
  it("documents every operation with a summary and a success response", async () => {
    const spec = (await app.inject({ method: "GET", url: "/docs/json" })).json();
    const operations = Object.entries<any>(spec.paths).flatMap(([path, methods]) =>
      Object.entries<any>(methods).map(([method, op]) => ({ name: `${method} ${path}`, op })));
    expect(operations).toHaveLength(14);
    for (const { name, op } of operations) {
      expect(op.summary, name).toBeTruthy();
      const success = op.responses["200"] ?? op.responses["201"];
      expect(success?.content, name).toBeDefined();
    }
    const hook = spec.paths["/api/payments/webhook"].post;
    expect(hook.requestBody.content["application/json"].schema.properties.data).toBeDefined();
    expect(hook.parameters.map((p: any) => p.name)).toContain("x-signature");
  });

  it("matches what the API really returns", async () => {
    const { customer, restaurant, riders: [rider] } = await actors(app);
    await ping(app, rider, HUB);
    docs.order.parse((await create(app, customer, restaurant)).json());
    const id = await readyOrder(app, customer, restaurant);
    await dispatchOrder(id);
    docs.offers.parse((await app.inject({ method: "GET", url: `/api/riders/${rider.id}/offers`,
      headers: auth(rider) })).json());
    docs.accepted.parse((await accept(app, rider, (await offersFor(app, rider))[0].offer_id)).json());
    docs.orderDetail.parse((await app.inject({ method: "GET", url: `/api/orders/${id}`,
      headers: auth(customer) })).json());
    docs.answer.parse((await app.inject({ method: "POST", url: "/api/support/ask", headers: auth(customer),
      payload: { question: "why is it late?", order_id: id } })).json());
    docs.webhookResult.parse((await webhook(app, id)).json());
    docs.error.parse((await app.inject({ method: "GET", url: `/api/orders/${id}` })).json());
  });
});
