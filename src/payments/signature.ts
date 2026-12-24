import { createHmac, timingSafeEqual } from "node:crypto";

export const sign = (secret: string, t: number, body: Buffer | string) =>
  createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex");

// header: t=<unix seconds>,v1=<hex hmac>
export function verifySignature(
  header: string | undefined,
  body: Buffer,
  secret: string,
  toleranceSec: number,
  now = Math.floor(Date.now() / 1000),
): boolean {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!match) return false;
  const t = Number(match[1]);
  if (Math.abs(now - t) > toleranceSec) return false; // old captured request
  const expected = Buffer.from(sign(secret, t, body), "hex");
  return timingSafeEqual(expected, Buffer.from(match[2], "hex")); // constant time
}
