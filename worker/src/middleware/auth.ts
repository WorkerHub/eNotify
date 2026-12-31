import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { getTablePrefix } from "../types";
import type { HonoEnv } from "../types";
import { verifyJWT } from "../core/auth";
import { findUserById } from "../db/queries/users";

export async function authMiddleware(c: Context<HonoEnv>, next: Next) {
  const token = getCookie(c, "access_token");

  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const payload = await verifyJWT(token, c.env.JWT_SECRET);
  if (!payload) {
    return c.json({ error: "Invalid or expired token" }, 401);
  }

  if (payload.typ === "refresh") {
    return c.json({ error: "Invalid or expired token" }, 401);
  }

  const blacklisted = await c.env.KV.get(`bl:${payload.jti}`);
  if (blacklisted) {
    return c.json({ error: "Token revoked" }, 401);
  }

  const sessionOwner = await c.env.KV.get(`ss:${payload.sid}`);
  if (!sessionOwner || sessionOwner !== payload.sub) {
    return c.json({ error: "Session revoked" }, 401);
  }

  const revokedBeforeRaw = await c.env.KV.get(`revoked_before:${payload.sub}`);
  if (revokedBeforeRaw) {
    const revokedBefore = Number(revokedBeforeRaw);
    if (
      Number.isFinite(revokedBefore) &&
      typeof payload.iat === "number" &&
      payload.iat < revokedBefore
    ) {
      return c.json({ error: "Session revoked" }, 401);
    }
  }

  c.set("userId", payload.sub);
  c.set("role", payload.role);

  if (payload.needs_2fa_setup) {
    const path = new URL(c.req.url).pathname;
    const isReadMe = path === "/api/me" && c.req.method === "GET";
    const isLogout = path === "/api/auth/logout";
    const prefixPaths = [
      "/api/auth/2fa/totp/",
      "/api/auth/2fa/passkey/",
      "/api/auth/2fa/email-otp/",
    ];
    const allowed =
      isReadMe || isLogout || prefixPaths.some((p) => path.startsWith(p));
    if (!allowed) {
      return c.json({ error: "2FA setup required", needs2faSetup: true }, 403);
    }
  }

  // Handle admin impersonation
  const impersonateHeader = c.req.header("X-Impersonate-User");
  if (impersonateHeader && payload.role === "admin") {
    const prefix = getTablePrefix(c.env);
    const targetUser = await findUserById(c.env.DB, prefix, impersonateHeader);
    if (!targetUser) {
      return c.json({ error: "Impersonation target not found" }, 404);
    }
    c.set("impersonating", impersonateHeader);
    if (c.req.method !== "GET") {
      console.log(
        `[audit] admin ${payload.sub} impersonating ${impersonateHeader}: ${c.req.method} ${new URL(c.req.url).pathname}`,
      );
    }
  }

  await next();
}

export function getEffectiveUserId(c: Context<HonoEnv>): string {
  return c.get("impersonating") || c.get("userId");
}
