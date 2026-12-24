// Response shapes for the OpenAPI page. Documentation only (nothing is validated against these
// at runtime); tests/docs.test.ts checks that real responses still match them.
import { z } from "zod";
import { ROLES } from "../auth/tokens.js";
import { STATUSES } from "../orders/stateMachine.js";

const id = z.uuid();
const point = z.strictObject({ lat: z.number(), lng: z.number() });
const status = z.enum(STATUSES);
const reason = z.enum(["RESTAURANT_SLOW", "NO_RIDER", "RIDER_PICKUP_WAIT", "TRAFFIC", "NONE"]);

const orderShape = {
  id,
  status,
  total: z.number(),
  payment_status: z.enum(["pending", "succeeded", "failed"]),
  customer_id: id,
  restaurant_id: id,
  rider_id: id.nullable(),
  pickup: point,
  dropoff: point,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
};
export const order = z.strictObject(orderShape);
export const orderDetail = z.strictObject({
  ...orderShape,
  rider_location: point.nullable(),
  eta_seconds: z.int().nullable(),
});

export const error = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string(), request_id: z.string() }),
});

export const session = z.strictObject({ id, role: z.enum(ROLES), token: z.string() });
export const ok = z.strictObject({ ok: z.boolean() });

const actor = z.strictObject({ id, token: z.string() });
export const actors = z.strictObject({
  riders: z.array(z.strictObject({ id, token: z.string(), capacity: z.int() })),
  restaurants: z.array(actor),
  customers: z.array(actor),
});

export const offers = z.strictObject({
  offers: z.array(z.strictObject({
    offer_id: id, order_id: id, distance_m: z.number(), expires_at: z.iso.datetime(),
  })),
});
export const accepted = z.strictObject({
  offer_id: id, order_id: id, status: z.literal("accepted"), order,
});

export const webhookResult = z.strictObject({ status: z.enum(["processed", "duplicate", "ignored"]) });

export const answer = z.strictObject({
  answer: z.string(),
  order_id: id.nullable(),
  status: status.nullable(),
  delay_reason: reason.nullable(),
  tool_calls: z.array(z.string()),
  source: z.enum(["llm", "rules"]),
});
export const delays = z.strictObject({
  checked: z.int(),
  summary: z.record(z.string(), z.int()),
  late: z.array(z.strictObject({
    order_id: id, reason, late: z.boolean(), measured: z.record(z.string(), z.number()),
  })),
});

const ERRORS: Record<number, string> = {
  400: "Body is not valid JSON",
  401: "Missing, invalid or expired token or signature",
  403: "Wrong role, or not your resource",
  404: "Not found",
  409: "Conflicts with the current state",
  422: "Validation failed",
  429: "Rate limited; see the Retry-After header",
};

// responses: ok(200, schema) plus the error codes a route can return
export function responses(code: 200 | 201, schema: z.ZodType, ...errors: number[]) {
  return {
    [code]: schema.describe("Success"),
    ...Object.fromEntries(errors.map((e) => [e, error.describe(ERRORS[e])])),
  };
}
