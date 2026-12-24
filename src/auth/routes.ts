import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../common/config.js";
import * as docs from "../common/docs.js";
import { AppError } from "../common/error.js";
import { rateLimit } from "../common/rateLimit.js";
import { latLng } from "../common/schema.js";
import { pool, tx } from "../db/pool.js";
import { checkPassword, hashPassword } from "./password.js";
import { type Role, signToken } from "./tokens.js";

const email = z.email().transform((e) => e.toLowerCase());
const password = z.string().min(8).max(200);
const name = z.string().min(1).max(100);

const registerBody = z.discriminatedUnion("role", [
  z.object({ role: z.literal("customer"), email, password, name: name.optional() }),
  z.object({ role: z.literal("restaurant"), email, password, name, ...latLng.shape }),
  z.object({ role: z.literal("rider"), email, password, capacity: z.int().min(1).max(5).default(2) }),
]);
const loginBody = z.object({ email, password: z.string().max(200) });

export async function authRoutes(app: FastifyInstance) {
  const limit = rateLimit("auth", config.loginRateLimit);

  app.post("/api/auth/register", { schema: { tags: ["auth"], summary: "Create a customer, restaurant or rider", body: registerBody,
    response: docs.responses(201, docs.session, 409, 422, 429) }, preHandler: limit }, async (req, reply) => {
    const body = req.body as z.infer<typeof registerBody>;
    const id = randomUUID();
    const hash = await hashPassword(body.password);
    await tx(async (db) => {
      const inserted = await db.query(
        `INSERT INTO users (id, role, email, password_hash) VALUES ($1,$2,$3,$4)
         ON CONFLICT (email) DO NOTHING`,
        [id, body.role, body.email, hash],
      );
      if (!inserted.rowCount) throw new AppError(409, "EMAIL_TAKEN", "Email is already registered");

      if (body.role === "customer") {
        await db.query("INSERT INTO customers (id, name) VALUES ($1,$2)", [id, body.name ?? null]);
      } else if (body.role === "restaurant") {
        await db.query("INSERT INTO restaurants (id, name, lat, lng) VALUES ($1,$2,$3,$4)",
          [id, body.name, body.lat, body.lng]);
      } else {
        await db.query("INSERT INTO riders (id, capacity) VALUES ($1,$2)", [id, body.capacity]);
      }
    });
    return reply.code(201).send({ id, role: body.role, token: signToken({ id, role: body.role }) });
  });

  app.post("/api/auth/login", { schema: { tags: ["auth"], summary: "Get a token", body: loginBody,
    response: docs.responses(200, docs.session, 401, 422, 429) }, preHandler: limit }, async (req) => {
    const body = req.body as z.infer<typeof loginBody>;
    const { rows } = await pool.query<{ id: string; role: Role; password_hash: string }>(
      "SELECT id, role, password_hash FROM users WHERE email = $1", [body.email]);
    const user = rows[0];
    if (!user?.password_hash || !(await checkPassword(body.password, user.password_hash))) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Wrong email or password");
    }
    return { id: user.id, role: user.role, token: signToken(user) };
  });
}

// admins cannot self-register; one is created from ADMIN_EMAIL / ADMIN_PASSWORD
export async function ensureAdmin() {
  if (!config.adminEmail || !config.adminPassword) return;
  await pool.query(
    `INSERT INTO users (id, role, email, password_hash) VALUES ($1,'admin',$2,$3)
     ON CONFLICT (email) DO NOTHING`,
    [randomUUID(), config.adminEmail.toLowerCase(), await hashPassword(config.adminPassword)],
  );
}
