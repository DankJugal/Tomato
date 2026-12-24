// Redis is the live store: one GEO set for positions, one sorted set for "last seen".
import { config } from "../common/config.js";
import type { Point } from "../common/geo.js";
import { pool } from "../db/pool.js";
import { redis } from "../db/redis.js";

export const GEO_KEY = "riders:geo";
export const SEEN_KEY = "riders:seen";

export async function recordPing(riderId: string, at: Point) {
  const res = await redis.multi()
    .geoadd(GEO_KEY, at.lng, at.lat, riderId)
    .zadd(SEEN_KEY, Date.now(), riderId)
    .publish(`rider:${riderId}`, JSON.stringify({ type: "location", ...at }))
    .exec();
  const cameOnline = res?.[1]?.[1] === 1;
  // Postgres is written only when a rider comes online, never on every ping
  if (cameOnline) await pool.query("UPDATE riders SET online = true WHERE id = $1", [riderId]);
}

export async function riderPosition(riderId: string): Promise<Point | null> {
  const [pos] = await redis.geopos(GEO_KEY, riderId);
  return pos ? { lat: Number(pos[1]), lng: Number(pos[0]) } : null;
}

// nearest first, only riders heard from recently
export async function nearbyRiders(at: Point, radiusM = config.dispatchRadiusM, limit = 100) {
  const found = (await redis.geosearch(
    GEO_KEY, "FROMLONLAT", at.lng, at.lat, "BYRADIUS", radiusM, "m", "ASC", "COUNT", limit, "WITHDIST",
  )) as [string, string][];
  if (!found.length) return [];
  const seen = await redis.zmscore(SEEN_KEY, ...found.map(([id]) => id));
  const cutoff = Date.now() - config.riderStaleMs;
  return found
    .filter((_, i) => Number(seen[i] ?? 0) >= cutoff)
    .map(([id, dist]) => ({ id, distanceM: Number(dist) }));
}
