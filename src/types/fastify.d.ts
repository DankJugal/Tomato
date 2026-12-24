import "fastify";
import type { AuthUser } from "../auth/tokens.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
    user?: AuthUser;
  }
}
