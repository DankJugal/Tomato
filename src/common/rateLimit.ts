import type { FastifyReply, FastifyRequest } from "fastify";
import { redis } from "../db/redis.js";
import { AppError } from "./error.js";

// Fixed one-minute window, shared by all instances through Redis.
export function rateLimit(name: string, perMinute: number) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const who = req.user?.id ?? req.ip;
    const window = Math.floor(Date.now() / 60_000);
    const key = `rate:${name}:${who}:${window}`;
    const res = await redis.multi().incr(key).expire(key, 60).exec();
    if (Number(res?.[0]?.[1]) > perMinute) {
      reply.header("retry-after", 60 - Math.floor((Date.now() % 60_000) / 1000));
      throw new AppError(429, "RATE_LIMITED", "Too many requests, try again shortly");
    }
  };
}
