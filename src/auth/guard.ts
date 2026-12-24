import type { FastifyRequest } from "fastify";
import { AppError, forbidden } from "../common/error.js";
import { type Role, verifyToken } from "./tokens.js";

export function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    // EventSource cannot set headers, so streams may pass ?access_token=
    const queryToken = req.routeOptions.url?.endsWith("/track")
      ? (req.query as { access_token?: string }).access_token
      : undefined;
    const token = header?.startsWith("Bearer ") ? header.slice(7) : queryToken;
    if (!token) throw new AppError(401, "UNAUTHORIZED", "Missing bearer token");
    try {
      req.user = verifyToken(token);
    } catch {
      throw new AppError(401, "UNAUTHORIZED", "Invalid or expired token");
    }
    if (!roles.includes(req.user.role)) throw forbidden(`Requires role: ${roles.join(" or ")}`);
  };
}

// riders may only act as themselves
export function assertSelf(req: FastifyRequest, id: string) {
  if (req.user!.role !== "admin" && req.user!.id !== id) throw forbidden("Not your account");
}
