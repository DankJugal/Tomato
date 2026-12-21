import Fastify, { type FastifyError } from "fastify";
import { config } from "./common/config.js";
import { pool } from "./db/pool.js";

const app = Fastify({ logger: true, bodyLimit: 1_048_576 });

app.addContentTypeParser(
  "application/json",
  { parseAs: "buffer" },
  (req, body, done) => {
    const raw = Buffer.isBuffer(body) ? body : Buffer.from(body);
    req.rawBody = raw;

    try {
      done(null, raw.length ? JSON.parse(raw.toString("utf8")) : {});
    } catch {
      const err = new Error("Invalid JSON body") as Error & { statusCode?: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  }
);

app.setErrorHandler((err: FastifyError, req, reply) => {
  const requestId = req.id;

  if ("validation" in err && err.validation) {
    return reply.code(422).send({
      error: { code: "VALIDATION_ERROR", message: err.message, request_id: requestId },
    });
  }

  const status = err.statusCode ?? 500;
  const code = err.code ?? (status >= 500 ? "INTERNAL" : "ERROR");

  if (status >= 500) req.log.error(err);

  return reply.code(status).send({
    error: {
      code,
      message: status >= 500 ? "Internal server error" : err.message,
      request_id: requestId,
    },
  });
});

app.get("/health", async () => ({ ok: true }));

// await app.register(authRoutes);
// await app.register(orderRoutes);
// await app.register(locationRoutes);
// await app.register(offerRoutes);
// await app.register(trackingRoutes);
// await app.register(paymentRoutes);
// await app.register(supportRoutes);
// if (config.enableEval) await app.register(evalRoutes);

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

async function main() {
  await app.listen({ port: config.port, host: "0.0.0.0" });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});