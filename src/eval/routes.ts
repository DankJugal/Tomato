import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { signToken, type Role } from "../auth/tokens.js";
import * as docs from "../common/docs.js";
import { latLng } from "../common/schema.js";
import { tx } from "../db/pool.js";

const count = z.int().min(0).max(1000).default(0);
const body = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: latLng,
  rider_capacity: z.int().min(1).max(10).default(2),
});

export async function evalRoutes(app: FastifyInstance) {
  app.post("/api/eval/actors", { schema: { tags: ["eval"], summary: "Test hook: create riders, restaurants and customers", body,
    response: docs.responses(201, docs.actors, 422) } }, async (req, reply) => {
    const input = req.body as z.infer<typeof body>;
    const make = (n: number, role: Role) =>
      Array.from({ length: n }, () => {
        const id = randomUUID();
        return { id, token: signToken({ id, role }) };
      });
    const riders = make(input.riders, "rider");
    const restaurants = make(input.restaurants, "restaurant");
    const customers = make(input.customers, "customer");
    const ids = (list: { id: string }[]) => list.map((a) => a.id);
    const jitter = () => (Math.random() - 0.5) * 0.006; // about +/- 300 m

    await tx(async (db) => {
      for (const [role, list] of [["rider", riders], ["restaurant", restaurants], ["customer", customers]] as const) {
        await db.query(
          "INSERT INTO users (id, role, is_eval) SELECT unnest($1::uuid[]), $2, true",
          [ids(list), role]);
      }
      await db.query("INSERT INTO riders (id, capacity) SELECT unnest($1::uuid[]), $2", [ids(riders), input.rider_capacity]);
      await db.query("INSERT INTO customers (id) SELECT unnest($1::uuid[])", [ids(customers)]);
      await db.query(
        `INSERT INTO restaurants (id, name, lat, lng)
         SELECT * FROM unnest($1::uuid[], $2::text[], $3::float8[], $4::float8[])`,
        [ids(restaurants), restaurants.map((_, i) => `Eval Kitchen ${i + 1}`),
          restaurants.map(() => input.near.lat + jitter()), restaurants.map(() => input.near.lng + jitter())]);
    });

    return reply.code(201).send({
      riders: riders.map((r) => ({ ...r, capacity: input.rider_capacity })),
      restaurants,
      customers,
    });
  });
}
