import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyError } from "fastify";
import { authRoutes } from "./auth/routes.js";
import { config } from "./common/config.js";
import { docsTransform, validatorCompiler } from "./common/schema.js";
import { ok } from "./common/docs.js";
import { pool } from "./db/pool.js";
import { redis } from "./db/redis.js";
import { riderRoutes } from "./dispatch/routes.js";
import { evalRoutes } from "./eval/routes.js";
import { orderRoutes } from "./orders/routes.js";
import { paymentRoutes } from "./payments/routes.js";
import { supportRoutes } from "./support/routes.js";
import { trackingRoutes } from "./tracking/routes.js";

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // never write stream tokens from the query string into logs
      serializers: {
        req: (req) => ({ method: req.method, url: req.url.replace(/access_token=[^&]+/, "access_token=***") }),
      },
    },
    bodyLimit: 1_048_576,
    trustProxy: (_address, hop) => hop < 1, // trust only the host's load balancer, so clients cannot spoof their IP
    forceCloseConnections: true,
  });

  // keep the raw bytes: the webhook signature is computed over them
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    const raw = body as Buffer;
    req.rawBody = raw;
    try {
      done(null, raw.length ? JSON.parse(raw.toString("utf8")) : {});
    } catch {
      const err = new Error("Invalid JSON body") as Error & { statusCode?: number; code?: string };
      err.statusCode = 400;
      err.code = "INVALID_JSON";
      done(err, undefined);
    }
  });
  app.setValidatorCompiler(validatorCompiler);
  // response schemas are for the docs page only; send plain JSON
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));

  // one error format for everything
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({
      error: {
        code: status >= 500 ? "INTERNAL" : (err.code ?? "ERROR"),
        message: status >= 500 ? "Internal server error" : err.message,
        request_id: req.id,
      },
    });
  });
  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({ error: { code: "NOT_FOUND", message: "Route not found", request_id: req.id } }));

  await app.register(swagger, {
    openapi: {
      info: {
        title: "Tomato dispatch API",
        version: "1.0.0",
        description: [
          "Order dispatch and live tracking. All errors are `{error: {code, message, request_id}}`.",
          "Order flow: create, pay (webhook), restaurant ACCEPTED then READY, rider accepts an offer,",
          "PICKED_UP, DELIVERED. To try it: call `POST /api/eval/actors` (if enabled) or register,",
          "then press **Authorize** and paste a token.",
        ].join(" "),
      },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
    },
    transform: docsTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  app.get("/health", {
    schema: { tags: ["health"], summary: "Postgres and Redis reachable", response: { 200: ok, 503: ok } },
  }, async (req, reply) => {
    try {
      await pool.query("SELECT 1");
      await redis.ping();
      return { ok: true };
    } catch (err) {
      req.log.error(err);
      return reply.code(503).send({ ok: false });
    }
  });

  await app.register(authRoutes);
  await app.register(orderRoutes);
  await app.register(riderRoutes);
  await app.register(trackingRoutes);
  await app.register(paymentRoutes);
  await app.register(supportRoutes);
  if (config.enableEval) await app.register(evalRoutes);

  return app;
}
