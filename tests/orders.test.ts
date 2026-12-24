import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { redis } from "../src/db/redis.js";
import { actors, auth, create, reset, setStatus, webhook } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); });
beforeEach(reset);
afterAll(async () => { await app.close(); await pool.end(); await redis.quit(); });

describe("auth and validation", () => {
  it("registers, logs in and rejects bad credentials", async () => {
    const payload = { role: "customer", email: "A@example.com", password: "password123" };
    expect((await app.inject({ method: "POST", url: "/api/auth/register", payload })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: "/api/auth/register", payload })).statusCode).toBe(409);
    const ok = await app.inject({ method: "POST", url: "/api/auth/login",
      payload: { email: "a@example.com", password: "password123" } });
    expect(ok.json().token).toBeTruthy();
    const bad = await app.inject({ method: "POST", url: "/api/auth/login",
      payload: { email: "a@example.com", password: "nope-nope" } });
    expect(bad.statusCode).toBe(401);
  });

  it("uses one error format", async () => {
    const { customer, restaurant, riders } = await actors(app);
    const cases = [
      await app.inject({ method: "GET", url: `/api/orders/${randomUUID()}` }),           // 401
      await create(app, riders[0], restaurant),                                          // 403
      await app.inject({ method: "GET", url: `/api/orders/nope`, headers: auth(customer) }), // 422
      await app.inject({ method: "GET", url: `/api/orders/${randomUUID()}`, headers: auth(customer) }), // 404
      await app.inject({ method: "GET", url: "/missing" }),                              // 404
      await app.inject({ method: "POST", url: "/api/orders", payload: "{bad",
        headers: { ...auth(customer), "content-type": "application/json" } }),            // 400
    ];
    expect(cases.map((c) => c.statusCode)).toEqual([401, 403, 422, 404, 404, 400]);
    for (const c of cases) {
      expect(Object.keys(c.json().error).sort()).toEqual(["code", "message", "request_id"]);
    }
  });

  it("serves OpenAPI docs", async () => {
    const spec = (await app.inject({ method: "GET", url: "/docs/json" })).json();
    for (const path of ["/api/orders", "/api/orders/{id}/status", "/api/riders/{id}/location",
      "/api/riders/{id}/offers/{offerId}/accept", "/api/orders/{id}/track",
      "/api/payments/webhook", "/api/support/ask", "/api/eval/actors"]) {
      expect(spec.paths[path], path).toBeDefined();
    }
  });

  it("hides other people's orders", async () => {
    const { customers, restaurant } = await actors(app, 0, 2);
    const id = (await create(app, customers[0], restaurant)).json().id;
    const res = await app.inject({ method: "GET", url: `/api/orders/${id}`, headers: auth(customers[1]) });
    expect(res.statusCode).toBe(403);
  });
});

describe("idempotency", () => {
  it("makes one order from 20 parallel retries", async () => {
    const { customer, restaurant } = await actors(app);
    const results = await Promise.all(Array.from({ length: 20 }, () => create(app, customer, restaurant, "k1")));
    expect(results.every((r) => r.statusCode === 201)).toBe(true);
    expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
    expect((await pool.query("SELECT count(*) FROM orders")).rows[0].count).toBe("1");
  });

  it("rejects a reused key with a different body, and a missing key", async () => {
    const { customer, restaurant } = await actors(app);
    await create(app, customer, restaurant, "k2", 100);
    expect((await create(app, customer, restaurant, "k2", 200)).statusCode).toBe(422);
    const noKey = await app.inject({ method: "POST", url: "/api/orders", headers: auth(customer),
      payload: { restaurant_id: restaurant.id, total: 10 } });
    expect(noKey.statusCode).toBe(422);
  });
});

describe("order body", () => {
  it("takes a total with unpriced items, or priced items alone, but not neither", async () => {
    const { customer, restaurant } = await actors(app);
    const send = (body: object, key: string) => app.inject({ method: "POST", url: "/api/orders",
      headers: { ...auth(customer), "idempotency-key": key }, payload: { restaurant_id: restaurant.id, ...body } });
    expect((await send({ total: 99, items: [{ name: "dosa", qty: 1 }] }, "a")).json().total).toBe(99);
    expect((await send({ items: [{ price: 40, qty: 2 }] }, "b")).json().total).toBe(80);
    expect((await send({ items: [{ name: "dosa" }] }, "c")).statusCode).toBe(422);
  });
});

describe("state machine", () => {
  it("allows only legal moves by the right role", async () => {
    const { customer, restaurant } = await actors(app);
    const id = (await create(app, customer, restaurant)).json().id;
    expect((await setStatus(app, restaurant, id, "ACCEPTED")).json().error.code).toBe("PAYMENT_REQUIRED");
    await webhook(app, id);
    expect((await setStatus(app, restaurant, id, "DELIVERED")).json().error.code).toBe("ILLEGAL_TRANSITION");
    expect((await setStatus(app, customer, id, "ACCEPTED")).statusCode).toBe(403);
    expect((await setStatus(app, restaurant, id, "ACCEPTED")).json().status).toBe("ACCEPTED");
    expect((await setStatus(app, customer, id, "CANCELLED")).statusCode).toBe(403);
    expect((await setStatus(app, restaurant, id, "CANCELLED")).json().status).toBe("CANCELLED");
    expect((await setStatus(app, restaurant, id, "READY")).statusCode).toBe(409);
  });

  it("applies one of two racing transitions", async () => {
    const { customer, restaurant } = await actors(app);
    const id = (await create(app, customer, restaurant)).json().id;
    await webhook(app, id);
    const [a, b] = await Promise.all([
      setStatus(app, restaurant, id, "ACCEPTED"), setStatus(app, restaurant, id, "ACCEPTED")]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
  });
});

describe("payment webhook", () => {
  it("rejects forged, stale, tampered and wrong-amount events", async () => {
    const { customer, restaurant } = await actors(app);
    const id = (await create(app, customer, restaurant)).json().id;
    expect((await webhook(app, id, { secret: "wrong" })).statusCode).toBe(401);
    expect((await webhook(app, id, { t: Math.floor(Date.now() / 1000) - 3600 })).statusCode).toBe(401);
    const unsigned = await app.inject({ method: "POST", url: "/api/payments/webhook", payload: {} });
    expect(unsigned.statusCode).toBe(401);
    expect((await webhook(app, id, { amount: 1 })).statusCode).toBe(422);
    expect((await pool.query("SELECT payment_status FROM orders")).rows[0].payment_status).toBe("pending");
  });

  it("processes an event once, even when replayed in parallel", async () => {
    const { customer, restaurant } = await actors(app);
    const id = (await create(app, customer, restaurant)).json().id;
    const results = await Promise.all(Array.from({ length: 10 }, () => webhook(app, id, { id: "evt_1" })));
    const statuses = results.map((r) => r.json().status);
    expect(statuses.filter((s) => s === "processed")).toHaveLength(1);
    expect(statuses.filter((s) => s === "duplicate")).toHaveLength(9);
  });
});
