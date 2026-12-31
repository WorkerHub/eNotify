import type { Context, Next } from "hono";
import type { HonoEnv } from "../types";

export function rateLimit(opts: {
  max: number;
  window: number;
  keyPrefix: string;
  /** Identify the caller; defaults to the client IP. */
  keyFn?: (c: Context<HonoEnv>) => string;
}) {
  return async (c: Context<HonoEnv>, next: Next) => {
    const forwarded = c.req.header("x-forwarded-for");
    const id =
      opts.keyFn?.(c) ||
      c.req.header("cf-connecting-ip") ||
      (forwarded ? forwarded.split(",")[0].trim() : "") ||
      "unknown";
    const key = `rl:${opts.keyPrefix}:${id}`;

    const now = Math.floor(Date.now() / 1000);
    const current = await c.env.KV.get(key);

    let count = 0;
    let expiresAt = now + opts.window;
    if (current) {
      const parts = current.split(":");
      const parsedCount = Number.parseInt(parts[0], 10);
      const parsedExpiresAt =
        parts.length >= 2 ? Number.parseInt(parts[1], 10) : Number.NaN;
      if (
        Number.isFinite(parsedCount) &&
        Number.isFinite(parsedExpiresAt) &&
        now < parsedExpiresAt
      ) {
        count = parsedCount;
        expiresAt = parsedExpiresAt;
      }
    }

    if (count >= opts.max) {
      return c.json({ error: "Too many requests" }, 429);
    }

    const nextCount = count + 1;
    const remainingTtl = Math.max(expiresAt - now, 60);
    await c.env.KV.put(key, `${nextCount}:${expiresAt}`, {
      expirationTtl: remainingTtl,
    });
    await next();
  };
}
