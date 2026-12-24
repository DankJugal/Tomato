import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { pool } from "../src/db/pool.js";
import { redis } from "../src/db/redis.js";
import { sign } from "../src/payments/signature.js";

export const HUB = { lat: 12.9716, lng: 77.5946 };
export type Actor = { id: string; token: string };
export const auth = (a: Actor) => ({ authorization: `Bearer ${a.token}` });

export async function reset() {
  await redis.flushdb();
  await pool.query(`TRUNCATE delay_reports, payment_events, offers, order_events, orders,
    rider_locations, api_tokens, riders, restaurants, customers, users CASCADE`);
}

export async function actors(app: FastifyInstance, riders = 1, customers = 1, capacity = 2) {
  const res = await app.inject({ method: "POST", url: "/api/eval/actors",
    payload: { riders, restaurants: 1, customers, near: HUB, rider_capacity: capacity } });
  expect(res.statusCode).toBe(201);
  const body = res.json() as { riders: Actor[]; restaurants: Actor[]; customers: Actor[] };
  return { ...body, restaurant: body.restaurants[0], customer: body.customers[0] };
}

export const ping = (app: FastifyInstance, rider: Actor, at = HUB) =>
  app.inject({ method: "POST", url: `/api/riders/${rider.id}/location`, headers: auth(rider), payload: at });

export const create = (app: FastifyInstance, customer: Actor, restaurant: Actor,
  key: string = randomUUID(), total = 250) =>
  app.inject({ method: "POST", url: "/api/orders", headers: { ...auth(customer), "idempotency-key": key },
    payload: { restaurant_id: restaurant.id, total } });

export function webhook(app: FastifyInstance, orderId: string,
  opts: { amount?: number; id?: string; secret?: string; t?: number } = {}) {
  const body = JSON.stringify({ id: opts.id ?? `evt_${randomUUID()}`, type: "payment.succeeded",
    data: { order_id: orderId, amount: opts.amount ?? 250 } });
  const t = opts.t ?? Math.floor(Date.now() / 1000);
  return app.inject({ method: "POST", url: "/api/payments/webhook", payload: body, headers: {
    "content-type": "application/json",
    "x-signature": `t=${t},v1=${sign(opts.secret ?? "whsec_aiopen_r2_test", t, body)}` } });
}

export const setStatus = (app: FastifyInstance, who: Actor, orderId: string, status: string) =>
  app.inject({ method: "POST", url: `/api/orders/${orderId}/status`, headers: auth(who), payload: { status } });

export async function readyOrder(app: FastifyInstance, customer: Actor, restaurant: Actor) {
  const id = (await create(app, customer, restaurant)).json().id as string;
  await webhook(app, id);
  await setStatus(app, restaurant, id, "ACCEPTED");
  expect((await setStatus(app, restaurant, id, "READY")).statusCode).toBe(200);
  return id;
}

export const offersFor = async (app: FastifyInstance, rider: Actor) =>
  (await app.inject({ method: "GET", url: `/api/riders/${rider.id}/offers`, headers: auth(rider) }))
    .json().offers as { offer_id: string; order_id: string }[];

export const accept = (app: FastifyInstance, rider: Actor, offerId: string) =>
  app.inject({ method: "POST", url: `/api/riders/${rider.id}/offers/${offerId}/accept`, headers: auth(rider) });

export async function assertInvariants() {
  expect((await pool.query("SELECT * FROM rider_capacity_drift")).rows).toEqual([]);
  expect((await pool.query("SELECT * FROM double_assignment_check")).rows).toEqual([]);
}
