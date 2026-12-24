import { Redis } from "ioredis";
import { config } from "../common/config.js";

export const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 1 });
redis.on("error", (err) => console.error("[redis]", err.message));
