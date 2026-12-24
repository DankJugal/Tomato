import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { redis } from "../src/db/redis.js";
import { dispatchOrder } from "../src/dispatch/dispatch.js";
import { accept, actors, auth, create, HUB, offersFor, ping, readyOrder, reset, setStatus, webhook } from "./helpers.js";

let app: FastifyInstance;
let base: string;
beforeAll(async () => {
  app = await buildApp();
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
beforeEach(reset);
afterAll(async () => { await app.close(); await pool.end(); await redis.quit(); });

type Event = { event: string; data: any };

async function stream(url: string) {
  const res = await fetch(url);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: Event[] = [];
  let buffer = "";
  let ended = false;
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const [, event, data] = /event: (.*)\ndata: (.*)/.exec(block)!;
        events.push({ event, data: JSON.parse(data) });
      }
    }
    ended = true;
  })().catch(() => { ended = true; });

  const until = async (match: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!match()) {
      if (Date.now() > deadline) throw new Error(`timed out; got ${JSON.stringify(events)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { res, events, until, isEnded: () => ended, cancel: () => reader.cancel() };
}

describe("tracking", () => {
  it("streams status, rider location and a changing ETA, then closes", async () => {
    const { customer, restaurant, riders: [rider] } = await actors(app);
    await ping(app, rider, { lat: HUB.lat + 0.02, lng: HUB.lng });
    const id = await readyOrder(app, customer, restaurant);
    const s = await stream(`${base}/api/orders/${id}/track?access_token=${customer.token}`);
    expect(s.res.headers.get("content-type")).toBe("text/event-stream");
    await s.until(() => s.events.some((e) => e.event === "snapshot"));

    await dispatchOrder(id);
    await accept(app, rider, (await offersFor(app, rider))[0].offer_id);
    await s.until(() => s.events.some((e) => e.data.rider_id === rider.id));

    const locations = () => s.events.filter((e) => e.event === "location");
    await ping(app, rider, { lat: HUB.lat + 0.015, lng: HUB.lng });
    await s.until(() => locations().length >= 1);
    await ping(app, rider, HUB);
    await s.until(() => locations().length >= 2);
    const [first, second] = locations();
    expect(second.data.eta_seconds).toBeLessThan(first.data.eta_seconds);

    await setStatus(app, rider, id, "PICKED_UP");
    await setStatus(app, rider, id, "DELIVERED");
    await s.until(s.isEnded);
    expect(s.events.at(-1)!.data.status).toBe("DELIVERED");
  });

  it("refuses a stranger", async () => {
    const { customers, restaurant } = await actors(app, 0, 2);
    const id = (await create(app, customers[0], restaurant)).json().id;
    const res = await fetch(`${base}/api/orders/${id}/track`, { headers: auth(customers[1]) });
    expect(res.status).toBe(403);
  });
});

describe("support", () => {
  const ask = (who: { id: string; token: string }, payload: object) =>
    app.inject({ method: "POST", url: "/api/support/ask", headers: auth(who), payload });

  it("answers from the real order state", async () => {
    const { customer, restaurant } = await actors(app);
    const id = (await create(app, customer, restaurant)).json().id;
    const unpaid = (await ask(customer, { question: "where is my order?" })).json();
    expect(unpaid.status).toBe("PLACED");
    expect(unpaid.answer).toMatch(/payment has not been confirmed/);

    await webhook(app, id);
    await setStatus(app, restaurant, id, "ACCEPTED");
    await pool.query("UPDATE order_events SET created_at = now() - interval '40 minutes' WHERE to_status = 'ACCEPTED'");
    const late = (await ask(customer, { question: "why is it late?", order_id: id })).json();
    expect(late.status).toBe("ACCEPTED");
    expect(late.delay_reason).toBe("RESTAURANT_SLOW");
    expect(late.tool_calls).toContain("get_delay_analysis");
    expect((await pool.query("SELECT reason FROM delay_reports")).rows[0].reason).toBe("RESTAURANT_SLOW");
  });

  it("never reveals someone else's order", async () => {
    const { customers, restaurant } = await actors(app, 0, 2);
    const id = (await create(app, customers[0], restaurant)).json().id;
    expect((await ask(customers[1], { question: "where is it?", order_id: id })).statusCode).toBe(404);
    const none = (await ask(customers[1], { question: "where is my order?" })).json();
    expect(none.order_id).toBeNull();
  });
});
