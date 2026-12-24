import jwt from "jsonwebtoken";
import { config } from "../common/config.js";

export const ROLES = ["customer", "restaurant", "rider", "admin"] as const;
export type Role = (typeof ROLES)[number];
export type AuthUser = { id: string; role: Role };

export const signToken = (user: AuthUser) =>
  jwt.sign({ role: user.role }, config.jwtSecret, {
    algorithm: "HS256",
    subject: user.id,
    expiresIn: "7d",
  });

export function verifyToken(token: string): AuthUser {
  const payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
  if (!payload.sub || !ROLES.includes(payload.role)) throw new Error("bad claims");
  return { id: payload.sub, role: payload.role };
}
