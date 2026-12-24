// Zod schemas are used for both request validation and the OpenAPI docs.
import type { FastifySchema, FastifySchemaCompiler } from "fastify";
import { z } from "zod";
import { AppError } from "./error.js";

export const uuid = z.uuid();
export const idParams = z.object({ id: uuid });
export const latLng = z.object({
  lat: z.number().min(-85).max(85), // Redis GEO does not accept latitudes beyond ~85
  lng: z.number().min(-180).max(180),
});

export const validatorCompiler: FastifySchemaCompiler<z.ZodType> =
  ({ schema, httpPart }) =>
  (data) => {
    const result = schema.safeParse(data ?? {});
    if (result.success) return { value: result.data };
    const message = result.error.issues
      .map((i) => `${[httpPart, ...i.path].join(".")}: ${i.message}`)
      .join("; ");
    return { error: new AppError(422, "VALIDATION_ERROR", message) };
  };

const toOpenApi = (schema: unknown) =>
  schema instanceof z.ZodType
    ? z.toJSONSchema(schema, { target: "openapi-3.0", io: "input", unrepresentable: "any" })
    : schema;

// route config.docs adds body/headers to the page WITHOUT validating them (the webhook needs this)
type Extra = { body?: z.ZodType; headers?: z.ZodType };

export function docsTransform({ schema, url, route }: { schema: FastifySchema; url: string; route?: unknown }) {
  const extra = (route as { config?: { docs?: Extra } } | undefined)?.config?.docs;
  const out: Record<string, unknown> = { ...(schema ?? {}), ...extra };
  for (const part of ["body", "params", "querystring", "headers"]) {
    if (out[part]) out[part] = toOpenApi(out[part]);
  }
  if (out.response) {
    out.response = Object.fromEntries(
      Object.entries(out.response as object).map(([code, s]) => [code, toOpenApi(s)]));
  }
  return { schema: out as FastifySchema, url };
}
