import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireRole } from "../auth/guard.js";
import type { Point } from "../common/geo.js";
import * as docs from "../common/docs.js";
import { idParams } from "../common/schema.js";
import { riderPosition } from "../location/store.js";
import { assertCanSee, getOrder } from "../orders/model.js";
import { isFinal } from "../orders/stateMachine.js";
import { etaSeconds } from "./eta.js";
import { createHub } from "./hub.js";

const HEARTBEAT_MS = 10_000;

export async function trackingRoutes(app: FastifyInstance) {
  const hub = createHub();
  const open = new Set<() => void>();
  app.addHook("preClose", async () => [...open].forEach((close) => close()));
  app.addHook("onClose", async () => hub.close());

  app.get("/api/orders/:id/track", {
    schema: {
      tags: ["tracking"],
      summary: "Live status, rider location and ETA (Server-Sent Events)",
      security: [{ bearer: [] }],
      description: [
        "A `text/event-stream` that stays open until DELIVERED or CANCELLED. Browsers may pass `?access_token=`.",
        "",
        "- `snapshot` (on connect), `status`, `eta` (every 10 s): `{order_id, status, rider_id, rider_location, eta_seconds}`",
        "- `location` (each rider ping): `{lat, lng, eta_seconds}`",
        "",
        "Swagger UI cannot show a live stream; use `curl -N`.",
      ].join("\n"),
      params: idParams,
      querystring: z.object({ access_token: z.string().optional() }),
      response: {
        200: { description: "Event stream", content: { "text/event-stream": { schema: { type: "string" } } } },
        401: docs.error, 403: docs.error, 404: docs.error, 422: docs.error,
      },
    },
    onRequest: requireRole("customer", "restaurant", "rider", "admin"),
  }, async (req, reply) => {
    const { id } = req.params as z.infer<typeof idParams>;
    let order = await getOrder(id);
    assertCanSee(order, req.user!); // fail with normal JSON before streaming starts

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (event: string, data: object) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    let rider: Point | null = null;
    let riderId: string | null = null;
    let stopOrder: (() => void) | undefined;
    let stopRider: (() => void) | undefined;
    let heartbeat: NodeJS.Timeout | undefined;
    let closed = false;

    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      stopOrder?.();
      stopRider?.();
      open.delete(close);
      res.end();
    };
    open.add(close);
    res.on("close", close);

    // handle events one at a time so they reach the client in order
    let chain: Promise<unknown> = Promise.resolve();
    const inTurn = (job: () => Promise<unknown> | unknown) => {
      chain = chain.then(() => (closed ? null : job())).catch((err) => {
        req.log.error(err);
        close();
      });
    };

    const follow = async (next: string | null) => {
      if (next === riderId) return;
      stopRider?.();
      stopRider = undefined;
      riderId = next;
      rider = null;
      if (!next) return;
      const stop = await hub.subscribe(`rider:${next}`, (msg) => inTurn(() => {
        const { lat, lng } = JSON.parse(msg);
        rider = { lat, lng };
        send("location", { lat, lng, eta_seconds: etaSeconds(order, rider) });
      }));
      if (closed) return stop();
      stopRider = stop;
      rider = await riderPosition(next);
    };

    const view = () => ({
      order_id: order.id, status: order.status, rider_id: order.rider_id,
      rider_location: rider, eta_seconds: etaSeconds(order, rider),
    });

    const refresh = async (event: string) => {
      order = await getOrder(id);
      await follow(order.rider_id);
      send(event, view());
      if (isFinal(order.status)) close();
    };

    try {
      // subscribe BEFORE reading the snapshot, so no change can slip between them
      const stop = await hub.subscribe(`order:${id}`, () => inTurn(() => refresh("status")));
      if (closed) return stop();
      stopOrder = stop;
      inTurn(() => refresh("snapshot"));
      heartbeat = setInterval(() => inTurn(() => send("eta", view())), HEARTBEAT_MS);
    } catch (err) {
      req.log.error(err);
      close();
    }
  });
}
