import { Hono, type Context } from "hono";
import { setCookie, deleteCookie, getCookie } from "hono/cookie";
import { getTablePrefix } from "../types";
import type { HonoEnv, JWTPayload } from "../types";
import {
  hashPassword,
  verifyPassword,
  signJWT,
  verifyJWT,
  generateId,
  generateJti,
  safeEqual,
} from "../core/auth";
import {
  createUserFirstIsAdmin,
  findUserByEmail,
  findUserById,
  updateUser,
} from "../db/queries/users";
import { upsertNotificationConfig } from "../db/queries/notifications";
import { getSetting } from "../db/queries/settings";
import { get2FAConfig } from "../db/queries/twofa";
import { getAvailable2FAMethods } from "../services/twofa";
import { isEmailConfigured, sendEmail } from "../services/email";
import { rateLimit } from "../middleware/ratelimit";

export const authRoutes = new Hono<HonoEnv>();

const EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

authRoutes.use(
  "/login",
  rateLimit({ max: 10, window: 300, keyPrefix: "login" }),
);
authRoutes.use(
  "/register",
  rateLimit({ max: 5, window: 300, keyPrefix: "register" }),
);
authRoutes.use(
  "/refresh",
  rateLimit({ max: 20, window: 300, keyPrefix: "refresh" }),
);
authRoutes.use(
  "/email/resend",
  rateLimit({ max: 3, window: 300, keyPrefix: "email_resend" }),
);
authRoutes.use(
  "/password/forgot",
  rateLimit({ max: 3, window: 300, keyPrefix: "pwd_forgot" }),
);
authRoutes.use(
  "/password/reset",
  rateLimit({ max: 5, window: 300, keyPrefix: "pwd_reset" }),
);

authRoutes.post("/register", async (c) => {
  const prefix = getTablePrefix(c.env);
  const body = await c.req.json<{ email: string; password: string }>();
  const email = body.email?.trim().toLowerCase();
  const password = body.password;

  if (!email || !password) {
    return c.json({ error: "Email and password required" }, 400);
  }

  if (!EMAIL_RE.test(email)) {
    return c.json({ error: "Invalid email format" }, 400);
  }

  if (password.length < 8) {
    return c.json({ error: "Password must be at least 8 characters" }, 400);
  }

  const registrationEnabled = await getSetting(
    c.env.DB,
    prefix,
    "registration_enabled",
  );
  if (registrationEnabled === "false") {
    return c.json({ error: "Registration is disabled" }, 403);
  }

  const existing = await findUserByEmail(c.env.DB, prefix, email);
  if (existing) {
    return c.json({ error: "Email already registered" }, 409);
  }

  const id = generateId();
  const passwordHash = await hashPassword(password);

  try {
    await createUserFirstIsAdmin(c.env.DB, prefix, {
      id,
      email,
      password_hash: passwordHash,
    });
  } catch (err) {
    if (err instanceof Error && /UNIQUE/i.test(err.message)) {
      return c.json({ error: "Email already registered" }, 409);
    }
    throw err;
  }
  await upsertNotificationConfig(c.env.DB, prefix, id, {});

  const emailVerificationEnabled = await getSetting(
    c.env.DB,
    prefix,
    "email_verification_enabled",
  );

  if (emailVerificationEnabled === "true") {
    const verifyToken = generateId();
    await c.env.KV.put(`email_verify:${verifyToken}`, id, {
      expirationTtl: 86400,
    });

    await sendEmail(c.env, {
      to: email,
      subject: "Verify your email - eNotify",
      html: `<p>Click <a href="${new URL(c.req.url).origin}/verify-email?token=${verifyToken}">here</a> to verify your email.</p>`,
    });

    return c.json({ success: true, requiresVerification: true });
  }

  await updateUser(c.env.DB, prefix, id, { email_verified: 1 });

  return c.json({ success: true, message: "Registration successful" }, 201);
});

authRoutes.post("/login", async (c) => {
  const prefix = getTablePrefix(c.env);
  const { email, password } = await c.req.json<{
    email: string;
    password: string;
  }>();

  if (!email || !password) {
    return c.json({ error: "Email and password required" }, 400);
  }

  const user = await findUserByEmail(c.env.DB, prefix, email);
  if (!user) {
    await verifyPassword(
      password,
      "0000000000000000000000000000000000000000000000000000000000000000:0000000000000000000000000000000000000000000000000000000000000000",
    );
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  if (!user.is_active) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const emailVerificationEnabled = await getSetting(
    c.env.DB,
    prefix,
    "email_verification_enabled",
  );
  if (emailVerificationEnabled === "true" && !user.email_verified) {
    return c.json(
      { error: "Email not verified", requiresVerification: true },
      403,
    );
  }

  const require2FA = await getSetting(c.env.DB, prefix, "require_2fa");
  const twoFAConfig = await get2FAConfig(c.env.DB, prefix, user.id);
  // What the user actually enabled, and what we may offer right now: an
  // unconfigured instance can never deliver an email code, so email_otp is
  // filtered out of the offer (the switches themselves stay untouched).
  const enabledMethods = getAvailable2FAMethods(twoFAConfig);
  const emailConfigured = await isEmailConfigured(c.env);
  const methods = getAvailable2FAMethods(twoFAConfig, { emailConfigured });

  if (methods.length > 0) {
    const tempToken = generateId();
    await c.env.KV.put(`2fa:${tempToken}`, user.id, { expirationTtl: 300 });
    return c.json({
      requires2fa: true,
      tempToken,
      availableMethods: methods,
    });
  }

  // Fail closed: the user has 2FA enabled, but every method they enabled is
  // unavailable right now (only email_otp, and email delivery is off). Never
  // silently downgrade to password-only — that would let an admin switch off
  // email sending and thereby switch off the user's second factor.
  if (enabledMethods.length > 0) {
    return c.json(
      {
        error:
          "Your enabled two-factor method is currently unavailable (email delivery is not configured on this site). Please contact an administrator.",
        code: "2FA_METHOD_UNAVAILABLE",
      },
      403,
    );
  }

  if (require2FA === "true") {
    await issueTokens(c, user.id, user.role, true);
    return c.json({
      success: true,
      needs2faSetup: true,
      user: { id: user.id, email: user.email, role: user.role },
    });
  }

  await issueTokens(c, user.id, user.role);
  return c.json({
    success: true,
    user: { id: user.id, email: user.email, role: user.role },
  });
});

authRoutes.post("/logout", async (c) => {
  const token = getCookie(c, "access_token");
  if (token) {
    const payload = await verifyJWT(token, c.env.JWT_SECRET);
    if (payload) {
      const remaining = payload.exp - Math.floor(Date.now() / 1000);
      if (remaining > 0) {
        await c.env.KV.put(`bl:${payload.jti}`, "1", {
          expirationTtl: Math.max(remaining, 60),
        });
      }
    }
  }

  const refreshTokenStr = getCookie(c, "refresh_token");
  if (refreshTokenStr) {
    const payload = await verifyJWT(refreshTokenStr, c.env.JWT_SECRET);
    if (payload) {
      await c.env.KV.delete(`rt:${payload.jti}`);
      await c.env.KV.delete(`ss:${payload.sid}`);
      // Remove from session index
      if (payload.sub) {
        await removeSessionIndex(c.env.KV, payload.sub, payload.jti);
      }
    }
  }

  deleteCookie(c, "access_token", { path: "/" });
  deleteCookie(c, "refresh_token", { path: "/" });

  return c.json({ success: true });
});

authRoutes.post("/refresh", async (c) => {
  const refreshTokenStr = getCookie(c, "refresh_token");
  if (!refreshTokenStr) {
    return c.json({ error: "No refresh token" }, 401);
  }

  const payload = await verifyJWT(refreshTokenStr, c.env.JWT_SECRET);
  if (!payload || payload.typ === "access") {
    return c.json({ error: "Invalid refresh token" }, 401);
  }

  const sessionOwner = await c.env.KV.get(`ss:${payload.sid}`);
  if (!sessionOwner || sessionOwner !== payload.sub) {
    return c.json({ error: "Session revoked" }, 401);
  }

  const stored = await c.env.KV.get(`rt:${payload.jti}`);
  if (!stored) {
    return c.json({ error: "Refresh token revoked" }, 401);
  }

  // Short grace period so concurrent refreshes (multiple tabs) don't log the user out.
  await c.env.KV.put(`rt:${payload.jti}`, stored, { expirationTtl: 60 });
  await removeSessionIndex(c.env.KV, payload.sub, payload.jti);

  const prefix = getTablePrefix(c.env);
  const user = await findUserById(c.env.DB, prefix, payload.sub);
  if (!user?.is_active) {
    return c.json({ error: "User not found or disabled" }, 401);
  }

  const require2FA = await getSetting(c.env.DB, prefix, "require_2fa");
  let needs2faSetup = false;
  if (require2FA === "true") {
    const twoFAConfig = await get2FAConfig(c.env.DB, prefix, user.id);
    const emailConfigured = await isEmailConfigured(c.env);
    needs2faSetup =
      getAvailable2FAMethods(twoFAConfig, { emailConfigured }).length === 0;
  }

  await issueTokens(c, user.id, user.role, needs2faSetup, payload.sid);
  return c.json({ success: true });
});

authRoutes.post("/email/verify", async (c) => {
  const { token } = await c.req.json<{ token: string }>();
  if (!token) return c.json({ error: "Token required" }, 400);

  const userId = await c.env.KV.get(`email_verify:${token}`);
  if (!userId) return c.json({ error: "Invalid or expired token" }, 400);

  const prefix = getTablePrefix(c.env);
  await updateUser(c.env.DB, prefix, userId, { email_verified: 1 });
  await c.env.KV.delete(`email_verify:${token}`);

  return c.json({ success: true });
});

authRoutes.post("/email/resend", async (c) => {
  const { email } = await c.req.json<{ email: string }>();
  if (!email) return c.json({ error: "Email required" }, 400);

  const prefix = getTablePrefix(c.env);
  const user = await findUserByEmail(c.env.DB, prefix, email);
  if (!user) return c.json({ success: true }); // Don't reveal whether email exists

  if (user.email_verified || !user.is_active) return c.json({ success: true });

  const verifyToken = generateId();
  await c.env.KV.put(`email_verify:${verifyToken}`, user.id, {
    expirationTtl: 86400,
  });

  await sendEmail(c.env, {
    to: email,
    subject: "Verify your email - eNotify",
    html: `<p>Click <a href="${new URL(c.req.url).origin}/verify-email?token=${verifyToken}">here</a> to verify your email.</p>`,
  });

  return c.json({ success: true });
});

authRoutes.post("/password/forgot", async (c) => {
  const body = await c.req.json<{ email?: string }>();
  const email =
    typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email) return c.json({ error: "Email required" }, 400);

  // Site-level, already-public fact (see /api/system/info): when email
  // delivery is not configured, no reset code can ever reach anyone. Answer
  // identically for registered and unregistered addresses, before the
  // cooldown and the user lookup, and write nothing to KV.
  if (!(await isEmailConfigured(c.env))) {
    return c.json(
      {
        error:
          "Email delivery is not configured on this site, so password recovery by email is unavailable. Please contact an administrator to reset your password.",
        code: "EMAIL_NOT_CONFIGURED",
      },
      503,
    );
  }

  // Per-email cooldown: 60s between resend
  // Check & set cooldown before user lookup to avoid email enumeration
  const cooldownKey = `pwd_reset_cd:${email}`;
  const onCooldown = await c.env.KV.get(cooldownKey);
  if (onCooldown) {
    return c.json({ success: true });
  }
  await c.env.KV.put(cooldownKey, "1", { expirationTtl: 60 });

  const prefix = getTablePrefix(c.env);
  const user = await findUserByEmail(c.env.DB, prefix, email);

  // Always return success to avoid email enumeration
  if (!user?.is_active) return c.json({ success: true });

  const rnd = new Uint32Array(1);
  crypto.getRandomValues(rnd);
  const code = String(100000 + (rnd[0] % 900000));
  await c.env.KV.put(`pwd_reset:${user.id}`, code, { expirationTtl: 900 }); // 15 min
  await c.env.KV.delete(`pwd_reset_fail:${user.id}`);

  const appName = "eNotify";
  await sendEmail(c.env, {
    to: email,
    subject: `Reset your password - ${appName}`,
    html: `<p>Your password reset code is: <strong>${code}</strong></p><p>This code expires in 15 minutes.</p>`,
  });

  return c.json({ success: true });
});

authRoutes.post("/password/reset", async (c) => {
  const body = await c.req.json<{
    email?: string;
    code?: string;
    new_password?: string;
  }>();
  const email =
    typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body?.code === "string" ? body.code : "";
  const new_password =
    typeof body?.new_password === "string" ? body.new_password : "";

  if (!email || !code || !new_password) {
    return c.json({ error: "Email, code and new password required" }, 400);
  }
  if (new_password.length < 8) {
    return c.json({ error: "Password must be at least 8 characters" }, 400);
  }

  const prefix = getTablePrefix(c.env);
  const user = await findUserByEmail(c.env.DB, prefix, email);
  if (!user?.is_active) {
    return c.json({ error: "Invalid or expired code" }, 400);
  }

  const stored = await c.env.KV.get(`pwd_reset:${user.id}`);
  if (!stored || !(await safeEqual(stored, code))) {
    if (stored) {
      const failKey = `pwd_reset_fail:${user.id}`;
      const fails = Number((await c.env.KV.get(failKey)) || 0) + 1;
      if (fails >= 5) {
        await c.env.KV.delete(`pwd_reset:${user.id}`);
        await c.env.KV.delete(failKey);
      } else {
        await c.env.KV.put(failKey, String(fails), { expirationTtl: 900 });
      }
    }
    return c.json({ error: "Invalid or expired code" }, 400);
  }

  await c.env.KV.delete(`pwd_reset:${user.id}`);
  await c.env.KV.delete(`pwd_reset_fail:${user.id}`);
  const passwordHash = await hashPassword(new_password);
  await updateUser(c.env.DB, prefix, user.id, { password_hash: passwordHash });
  await revokeAllSessions(c.env.KV, user.id);

  return c.json({ success: true });
});

async function issueTokens(
  c: Context<HonoEnv>,
  userId: string,
  role: string,
  needs2faSetup = false,
  existingSid?: string,
) {
  const now = Math.floor(Date.now() / 1000);
  const sid = existingSid || generateId();
  const accessJti = generateJti();
  const refreshJti = generateJti();

  const accessPayload: JWTPayload = {
    typ: "access",
    sub: userId,
    role,
    jti: accessJti,
    sid,
    iat: now,
    exp: now + 86400, // 24h
    ...(needs2faSetup ? { needs_2fa_setup: true } : {}),
  };

  const refreshPayload: JWTPayload = {
    typ: "refresh",
    sub: userId,
    role,
    jti: refreshJti,
    sid,
    iat: now,
    exp: now + 604800, // 7d
  };

  const accessToken = await signJWT(accessPayload, c.env.JWT_SECRET);
  const refreshTokenStr = await signJWT(refreshPayload, c.env.JWT_SECRET);

  await c.env.KV.put(`rt:${refreshJti}`, userId, { expirationTtl: 604800 });
  await c.env.KV.put(`ss:${sid}`, userId, { expirationTtl: 604800 });

  // Track session in KV index
  const ip =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const ua = c.req.header("user-agent") || "unknown";
  await addSessionIndex(c.env.KV, userId, {
    jti: refreshJti,
    sid,
    iat: now,
    exp: now + 604800,
    ip,
    ua,
  });

  setCookie(c, "access_token", accessToken, {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/",
    maxAge: 86400,
  });

  setCookie(c, "refresh_token", refreshTokenStr, {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/",
    maxAge: 604800,
  });
}

// ── Session index helpers ──────────────────────────────────────────────────

interface SessionEntry {
  jti: string;
  sid: string;
  iat: number;
  exp: number;
  ip?: string;
  ua?: string;
}

export async function addSessionIndex(
  kv: KVNamespace,
  userId: string,
  entry: SessionEntry,
): Promise<void> {
  const key = `sessions:${userId}`;
  const raw = await kv.get(key);
  const sessions: SessionEntry[] = raw ? JSON.parse(raw) : [];
  sessions.push(entry);
  // TTL matches refresh token lifetime
  await kv.put(key, JSON.stringify(sessions), { expirationTtl: 604800 });
}

export async function removeSessionIndex(
  kv: KVNamespace,
  userId: string,
  jti: string,
): Promise<void> {
  const key = `sessions:${userId}`;
  const raw = await kv.get(key);
  if (!raw) return;
  const sessions: SessionEntry[] = JSON.parse(raw);
  const filtered = sessions.filter((s) => s.jti !== jti);
  if (filtered.length === 0) {
    await kv.delete(key);
  } else {
    await kv.put(key, JSON.stringify(filtered), { expirationTtl: 604800 });
  }
}

export async function revokeAllSessions(
  kv: KVNamespace,
  userId: string,
): Promise<void> {
  // Record a global revocation floor so even sessions dropped by concurrent
  // non-atomic updates to `sessions:${userId}` are rejected by authMiddleware.
  await kv.put(
    `revoked_before:${userId}`,
    String(Math.floor(Date.now() / 1000)),
    { expirationTtl: 604800 },
  );
  const key = `sessions:${userId}`;
  const raw = await kv.get(key);
  if (!raw) return;
  const sessions: SessionEntry[] = JSON.parse(raw);
  await Promise.all(
    sessions.flatMap((s) => [
      kv.delete(`rt:${s.jti}`),
      kv.delete(`ss:${s.sid}`),
    ]),
  );
  await kv.delete(key);
}

export async function getSessionIndex(
  kv: KVNamespace,
  userId: string,
): Promise<SessionEntry[]> {
  const key = `sessions:${userId}`;
  const raw = await kv.get(key);
  if (!raw) return [];
  const sessions: SessionEntry[] = JSON.parse(raw);
  const now = Math.floor(Date.now() / 1000);
  // Filter out expired entries
  return sessions.filter((s) => s.exp > now);
}
