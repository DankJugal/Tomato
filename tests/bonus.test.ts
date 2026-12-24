import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { config } from "../src/common/config.js";
import { pool } from "../src/db/pool.js";
import { redis } from "../src/db/redis.js";
import { dispatchOrder } from "../src/dispatch/dispatch.js";
import { accept, actors, auth, HUB, offersFor, ping, reset, setStatus, webhook, type Actor } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => { config.supportRateLimit = 3; app = await buildApp(); });
beforeEach(reset);
afterAll(async () => { await app.close(); await pool.end(); await redis.quit(); });

const north = (metres: number) => ({ lat: HUB.lat + metres / 111_000, lng: HUB.lng });

describe("rate limiting", () => {
  it("returns 429 with Retry-After once the limit is passed", async () => {
    const { customer } = await actors(app);
    const codes: number[] = [];
    let retryAfter: unknown;
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({ method: "POST", url: "/api/support/ask", headers: auth(customer),
        payload: { question: "where is my order?" } });
      codes.push(res.statusCode);
      retryAfter = res.headers["retry-after"];
    }
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });
});

describe("batching", () => {
  async function ready(customer: Actor, restaurant: Actor, dropoff: object, key: string) {
    const res = await app.inject({ method: "POST", url: "/api/orders",
      headers: { ...auth(customer), "idempotency-key": key },
      payload: { restaurant_id: restaurant.id, total: 250, dropoff } });
    const id = res.json().id as string;
    await webhook(app, id);
    await setStatus(app, restaurant, id, "ACCEPTED");
    await setStatus(app, restaurant, id, "READY");
    return id;
  }

  async function setup() {
    const a = await actors(app, 2);
    const [busy, idle] = a.riders;
    await ping(app, busy, north(400));
    const first = await ready(a.customer, a.restaurant, north(3000), "first");
    await dispatchOrder(first);
    await accept(app, busy, (await offersFor(app, busy))[0].offer_id);
    await ping(app, idle, north(100)); // nearer than the busy rider
    return { ...a, busy, idle };
  }

  it("gives a second order on the same route to the rider already carrying one", async () => {
    const { customer, restaurant, busy } = await setup();
    const second = await ready(customer, restaurant, north(3300), "second");
    expect(await dispatchOrder(second)).toBe(busy.id);
  });

  it("uses the nearest rider when the second order goes elsewhere", async () => {
    const { customer, restaurant, idle } = await setup();
    const second = await ready(customer, restaurant, north(-3000), "second");
    expect(await dispatchOrder(second)).toBe(idle.id);
  });
});
