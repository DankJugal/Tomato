// Drives a running deployment over HTTP: moving riders, paid orders, accepts, deliveries.
//   npm run simulate -- --orders 200 --riders 100 --seconds 120
import { createHmac, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  orders: { type: "string", default: "200" },
  riders: { type: "string", default: "100" },
  seconds: { type: "string", default: "60" },
} });
const ORDERS = Number(values.orders);
const RIDERS = Number(values.riders);
const SPREAD_MS = Number(values.seconds) * 1000;
const BASE = process.env.BASE_URL ?? "http://localhost:8000";
const SECRET = process.env.WEBHOOK_SECRET ?? "whsec_aiopen_r2_test";
const CITY = { lat: 12.9716, lng: 77.5946 };

type Actor = { id: string; token: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errors = new Map<string, number>();

async function call(method: string, path: string, who?: Actor, body?: unknown, headers: Record<string, string> = {}) {
  const raw = body === undefined ? undefined : JSON.stringify(body);
  // a dropped connection or a hung request is counted, not fatal
  const res = await fetch(BASE + path, {
    signal: AbortSignal.timeout(30_000),
    method,
    body: raw,
    headers: {
      ...(raw ? { "content-type": "application/json" } : {}),
      ...(who ? { authorization: `Bearer ${who.token}` } : {}),
      ...headers,
    },
  }).catch(() => new Response("{}", { status: 599 })); // 599: no response from the server
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const key = `${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} ${res.status} ${json.error?.code ?? ""}`;
    errors.set(key, (errors.get(key) ?? 0) + 1);
  }
  return { ok: res.ok, status: res.status, json };
}

const actors = (await call("POST", "/api/eval/actors", undefined,
  { riders: RIDERS, restaurants: 20, customers: 50, near: CITY, rider_capacity: 2 })).json as
  { riders: Actor[]; restaurants: Actor[]; customers: Actor[] };
if (!actors.riders) throw new Error("eval actors unavailable: set ENABLE_EVAL=true on the server");

type Order = { id: string; restaurant: Actor; readyAt?: number; assignedAt?: number; riders: Set<string>; done?: boolean };
const orders = new Map<string, Order>();
let running = true;
let maxCarried = 0;

async function rider(actor: Actor) {
  const at = { lat: CITY.lat + (Math.random() - 0.5) * 0.03, lng: CITY.lng + (Math.random() - 0.5) * 0.03 };
  let carried = 0;
  let lastPing = 0;
  while (running) {
    if (Date.now() - lastPing >= 5000) {
      lastPing = Date.now();
      at.lat += (Math.random() - 0.5) * 0.001;
      at.lng += (Math.random() - 0.5) * 0.001;
      await call("POST", `/api/riders/${actor.id}/location`, actor, at);
    }
    const offers = (await call("GET", `/api/riders/${actor.id}/offers`, actor)).json.offers ?? [];
    for (const offer of offers) {
      const res = await call("POST", `/api/riders/${actor.id}/offers/${offer.offer_id}/accept`, actor);
      const order = orders.get(offer.order_id);
      if (!res.ok || !order) continue;
      order.riders.add(actor.id);
      order.assignedAt = Date.now();
      maxCarried = Math.max(maxCarried, ++carried);
      void (async () => {
        await sleep(2000 + Math.random() * 3000);
        await call("POST", `/api/orders/${order.id}/status`, actor, { status: "PICKED_UP" });
        await sleep(2000 + Math.random() * 3000);
        carried--; // the server frees the slot as part of the next call
        order.done = (await call("POST", `/api/orders/${order.id}/status`, actor, { status: "DELIVERED" })).ok;
      })();
    }
    await sleep(1000);
  }
}

async function order(i: number) {
  await sleep((i / ORDERS) * SPREAD_MS);
  const customer = actors.customers[i % actors.customers.length];
  const restaurant = actors.restaurants[i % actors.restaurants.length];
  const created = await call("POST", "/api/orders", customer, { restaurant_id: restaurant.id, total: 250 },
    { "idempotency-key": randomUUID() });
  if (!created.ok) return;
  const id = created.json.id as string;
  const record: Order = { id, restaurant, riders: new Set() };
  orders.set(id, record);

  const event = { id: `evt_${randomUUID()}`, type: "payment.succeeded", data: { order_id: id, amount: 250 } };
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", SECRET).update(`${t}.${JSON.stringify(event)}`).digest("hex");
  await call("POST", "/api/payments/webhook", undefined, event, { "x-signature": `t=${t},v1=${v1}` });
  await call("POST", `/api/orders/${id}/status`, restaurant, { status: "ACCEPTED" });
  if ((await call("POST", `/api/orders/${id}/status`, restaurant, { status: "READY" })).ok) {
    record.readyAt = Date.now();
  }
}

console.log(`simulating ${ORDERS} orders and ${RIDERS} riders against ${BASE}`);
const started = Date.now();
const riderLoops = actors.riders.map(rider);
await sleep(1000);
await Promise.all(Array.from({ length: ORDERS }, (_, i) => order(i)));

const deadline = Date.now() + 120_000;
while ([...orders.values()].some((o) => !o.done) && Date.now() < deadline) await sleep(500);
running = false;
await Promise.all(riderLoops);

const all = [...orders.values()];
const waits = all.filter((o) => o.assignedAt && o.readyAt).map((o) => o.assignedAt! - o.readyAt!).sort((a, b) => a - b);
const pct = (p: number) => waits[Math.min(waits.length - 1, Math.floor(waits.length * p))];
const report = {
  orders: all.length,
  delivered: all.filter((o) => o.done).length,
  double_assigned: all.filter((o) => o.riders.size > 1).length,
  max_orders_on_one_rider: maxCarried,
  ready_to_assigned_ms: { p50: pct(0.5), p95: pct(0.95), max: waits.at(-1) },
  seconds: Math.round((Date.now() - started) / 1000),
  errors: Object.fromEntries(errors),
};
console.log(report);
process.exitCode = report.delivered === ORDERS && !report.double_assigned && maxCarried <= 2 ? 0 : 1;
