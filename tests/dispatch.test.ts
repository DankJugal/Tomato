import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import { redis } from "../src/db/redis.js";
import { dispatchOrder } from "../src/dispatch/dispatch.js";
import { expireOffers } from "../src/dispatch/expire.js";
import { popDue } from "../src/dispatch/queue.js";
import { markOfflineRiders } from "../src/location/offline.js";
import { SEEN_KEY } from "../src/location/store.js";
import { accept, actors, assertInvariants, HUB, offersFor, ping, readyOrder, reset, setStatus } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); });
beforeEach(reset);
afterAll(async () => { await app.close(); await pool.end(); await redis.quit(); });

const north = (metres: number) => ({ lat: HUB.lat + metres / 111_000, lng: HUB.lng });
const expireNow = () => pool.query("UPDATE offers SET expires_at = now() - interval '1 second' WHERE status = 'pending'");

describe("dispatch", () => {
  it("offers the nearest rider first and moves on after the timeout", async () => {
    const { customer, restaurant, riders: [near, far, outside] } = await actors(app, 3);
    await ping(app, far, north(2000));
    await ping(app, near, north(500));
    await ping(app, outside, north(20_000));
    const id = await readyOrder(app, customer, restaurant);

    expect(await popDue()).toContain(id); // READY puts it on the queue
    expect(await dispatchOrder(id)).toBe(near.id);
    expect(await offersFor(app, far)).toEqual([]);
    const [offer] = await offersFor(app, near);

    await expireNow();
    const late = await accept(app, near, offer.offer_id);
    expect(late.statusCode).toBe(409);
    expect(late.json().error.code).toBe("OFFER_EXPIRED");

    expect(await expireOffers()).toBe(1);
    expect(await dispatchOrder(id)).toBe(far.id);
    await assertInvariants();
  });

  it("never creates two offers for one order, however many workers run", async () => {
    const { customer, restaurant, riders } = await actors(app, 10);
    await Promise.all(riders.map((r) => ping(app, r)));
    const id = await readyOrder(app, customer, restaurant);
    const winners = (await Promise.all(Array.from({ length: 20 }, () => dispatchOrder(id)))).filter(Boolean);
    expect(winners).toHaveLength(1);
    const { rows } = await pool.query("SELECT * FROM offers WHERE order_id = $1", [id]);
    expect(rows).toHaveLength(1);
  });

  it("accepts once when the same offer is accepted many times at once", async () => {
    const { customer, restaurant, riders: [rider] } = await actors(app);
    await ping(app, rider);
    const id = await readyOrder(app, customer, restaurant);
    await dispatchOrder(id);
    const [offer] = await offersFor(app, rider);
    const results = await Promise.all(Array.from({ length: 10 }, () => accept(app, rider, offer.offer_id)));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    expect((await pool.query("SELECT active_orders FROM riders")).rows[0].active_orders).toBe(1);
    await assertInvariants();
  });

  it("does not let another rider use the offer", async () => {
    const { customer, restaurant, riders: [a, b] } = await actors(app, 2);
    await ping(app, a);
    const id = await readyOrder(app, customer, restaurant);
    await dispatchOrder(id);
    const [offer] = await offersFor(app, a);
    expect((await accept(app, b, offer.offer_id)).statusCode).toBe(404);
  });

  it("never exceeds capacity under load", async () => {
    const { customer, restaurant, riders } = await actors(app, 5, 1, 2);
    await Promise.all(riders.map((r) => ping(app, r)));
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push(await readyOrder(app, customer, restaurant));

    for (let round = 0; round < 6; round++) {
      await Promise.all(ids.map((id) => dispatchOrder(id)));
      const offers = (await Promise.all(riders.map(async (r) =>
        (await offersFor(app, r)).map((o) => [r, o.offer_id] as const)))).flat();
      await Promise.all(offers.map(([r, o]) => accept(app, r, o)));
    }
    const { rows } = await pool.query("SELECT active_orders FROM riders");
    expect(rows.map((r) => r.active_orders)).toEqual([2, 2, 2, 2, 2]);
    const assigned = await pool.query("SELECT count(*) FROM orders WHERE rider_id IS NOT NULL");
    expect(assigned.rows[0].count).toBe("10");
    await assertInvariants();
  });

  it("frees capacity on delivery", async () => {
    const { customer, restaurant, riders: [rider] } = await actors(app, 1, 1, 1);
    await ping(app, rider);
    const id = await readyOrder(app, customer, restaurant);
    await dispatchOrder(id);
    await accept(app, rider, (await offersFor(app, rider))[0].offer_id);
    expect((await setStatus(app, rider, id, "PICKED_UP")).statusCode).toBe(200);
    expect((await setStatus(app, rider, id, "DELIVERED")).statusCode).toBe(200);
    expect((await pool.query("SELECT active_orders FROM riders")).rows[0].active_orders).toBe(0);
    await assertInvariants();
  });

  it("takes silent riders offline and re-dispatches their waiting order", async () => {
    const { customer, restaurant, riders: [rider, backup] } = await actors(app, 2);
    await ping(app, rider);
    const id = await readyOrder(app, customer, restaurant);
    await dispatchOrder(id);
    await accept(app, rider, (await offersFor(app, rider))[0].offer_id);

    await redis.zadd(SEEN_KEY, Date.now() - 61_000, rider.id);
    await ping(app, backup, north(800));
    expect(await markOfflineRiders()).toBe(1);

    const order = (await pool.query("SELECT rider_id FROM orders")).rows[0];
    expect(order.rider_id).toBeNull();
    expect(await dispatchOrder(id)).toBe(backup.id);
    await assertInvariants();
  });
});
