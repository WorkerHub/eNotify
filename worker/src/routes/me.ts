import { Hono } from "hono";
import type { Context } from "hono";
import { getTablePrefix, VALID_CHANNELS } from "../types";
import type { HonoEnv, JWTPayload, VikunjaIntegration } from "../types";
import { authMiddleware, getEffectiveUserId } from "../middleware/auth";
import { rateLimit } from "../middleware/ratelimit";
import { findUserById, updateUser } from "../db/queries/users";
import {
  getNotificationConfig,
  upsertNotificationConfig,
} from "../db/queries/notifications";
import {
  insertNotificationHistory,
  listNotificationHistory,
  deleteNotificationHistory,
} from "../db/queries/notification-history";
import { get2FAConfig } from "../db/queries/twofa";
import {
  hashPassword,
  verifyPassword,
  generateId,
  generateJti,
  signJWT,
  verifyJWT,
} from "../core/auth";
import {
  getSessionIndex,
  removeSessionIndex,
  addSessionIndex,
  revokeAllSessions,
} from "./auth";
import {
  API_KEY_SCOPES_ALL,
  DEFAULT_API_KEY_DAYS,
  MAX_API_KEYS_PER_USER,
  MAX_API_KEY_DAYS,
  type ApiKeyIndexRecord,
  type ApiKeyRecord,
  apiKeyIndexKey,
  apiKeyIndexPrefix,
  apiKeyKvKey,
  generateApiKey,
  sha256Hex,
} from "../core/apiKey";
import { sendToChannel, type NotifyMessage } from "../services/notify/index";
import {
  generateVikunjaHookToken,
  generateVikunjaSecret,
  normalizeVikunjaBaseUrl,
} from "../services/vikunja-webhook";
import {
  createVikunjaIntegration,
  deleteVikunjaIntegration,
  getVikunjaIntegrationByUser,
  updateVikunjaIntegration,
} from "../db/queries/vikunja-integrations";
import { getCookie, setCookie } from "hono/cookie";

export const meRoutes = new Hono<HonoEnv>();

meRoutes.use("*", authMiddleware);
meRoutes.use(
  "/password",
  rateLimit({ max: 5, window: 300, keyPrefix: "pwd_change" }),
);

meRoutes.get("/", async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);

  const user = await findUserById(c.env.DB, prefix, userId);
  if (!user) return c.json({ error: "User not found" }, 404);

  const twoFA = await get2FAConfig(c.env.DB, prefix, userId);

  return c.json({
    id: user.id,
    email: user.email,
    role: user.role,
    email_verified: !!user.email_verified,
    base_currency: user.base_currency,
    timezone: user.timezone,
    language: user.language,
    theme: user.theme,
    created_at: user.created_at,
    twofa: {
      totp_enabled: !!twoFA?.totp_enabled,
      passkey_enabled: !!twoFA?.passkey_enabled,
      email_otp_enabled: !!twoFA?.email_otp_enabled,
      preferred_method: twoFA?.preferred_method || null,
    },
  });
});

meRoutes.put("/", async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const body = await c.req.json<{
    base_currency?: string;
    timezone?: string;
    language?: string;
    theme?: string;
  }>();

  const updates: Record<string, any> = {};
  if (body.base_currency) {
    const cur = String(body.base_currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur))
      return c.json({ error: "Invalid base_currency" }, 400);
    updates.base_currency = cur;
  }
  if (body.timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: String(body.timezone) });
    } catch {
      return c.json({ error: "Invalid timezone" }, 400);
    }
    updates.timezone = body.timezone;
  }
  if (body.language) {
    if (!["zh", "en"].includes(body.language))
      return c.json({ error: "Invalid language" }, 400);
    updates.language = body.language;
  }
  if (body.theme && ["light", "dark", "system"].includes(body.theme))
    updates.theme = body.theme;
  if (Object.keys(updates).length === 0) {
    return c.json({ error: "No valid fields to update" }, 400);
  }

  await updateUser(c.env.DB, prefix, userId, updates);
  return c.json({ success: true });
});

meRoutes.put("/password", async (c) => {
  const userId = c.get("userId"); // Can't change password via impersonation
  const prefix = getTablePrefix(c.env);
  const { currentPassword, newPassword } = await c.req.json<{
    currentPassword: string;
    newPassword: string;
  }>();

  if (!currentPassword || !newPassword) {
    return c.json({ error: "Current and new password required" }, 400);
  }

  if (newPassword.length < 8) {
    return c.json({ error: "Password must be at least 8 characters" }, 400);
  }

  const user = await findUserById(c.env.DB, prefix, userId);
  if (!user) return c.json({ error: "User not found" }, 404);

  const valid = await verifyPassword(currentPassword, user.password_hash);
  if (!valid) return c.json({ error: "Current password is incorrect" }, 401);

  const hash = await hashPassword(newPassword);
  await updateUser(c.env.DB, prefix, userId, { password_hash: hash });

  // Invalidate current access token
  const accessTokenStr = getCookie(c, "access_token");
  if (accessTokenStr) {
    const payload = await verifyJWT(accessTokenStr, c.env.JWT_SECRET);
    if (payload) {
      const remaining = payload.exp - Math.floor(Date.now() / 1000);
      if (remaining > 0) {
        await c.env.KV.put(`bl:${payload.jti}`, "1", {
          expirationTtl: Math.max(remaining, 60),
        });
      }
    }
  }

  // Invalidate current refresh token
  const refreshTokenStr = getCookie(c, "refresh_token");
  if (refreshTokenStr) {
    const rtPayload = await verifyJWT(refreshTokenStr, c.env.JWT_SECRET);
    if (rtPayload) {
      await c.env.KV.delete(`rt:${rtPayload.jti}`);
      await c.env.KV.delete(`ss:${rtPayload.sid}`);
      await removeSessionIndex(c.env.KV, userId, rtPayload.jti);
    }
  }

  // Issue new tokens
  await revokeAllSessions(c.env.KV, userId);
  const now = Math.floor(Date.now() / 1000);
  const sid = generateId();
  const newAccessJti = generateJti();
  const newRefreshJti = generateJti();

  const accessPayload: JWTPayload = {
    typ: "access",
    sub: userId,
    role: user.role,
    jti: newAccessJti,
    sid,
    iat: now,
    exp: now + 86400,
  };
  const refreshPayload: JWTPayload = {
    typ: "refresh",
    sub: userId,
    role: user.role,
    jti: newRefreshJti,
    sid,
    iat: now,
    exp: now + 604800,
  };

  const newAccessToken = await signJWT(accessPayload, c.env.JWT_SECRET);
  const newRefreshToken = await signJWT(refreshPayload, c.env.JWT_SECRET);

  await c.env.KV.put(`rt:${newRefreshJti}`, userId, { expirationTtl: 604800 });
  await c.env.KV.put(`ss:${sid}`, userId, { expirationTtl: 604800 });
  // Track new session in KV index
  const ip =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const ua = c.req.header("user-agent") || "unknown";
  await addSessionIndex(c.env.KV, userId, {
    jti: newRefreshJti,
    sid,
    iat: now,
    exp: now + 604800,
    ip,
    ua,
  });

  setCookie(c, "access_token", newAccessToken, {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/",
    maxAge: 86400,
  });
  setCookie(c, "refresh_token", newRefreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/",
    maxAge: 604800,
  });

  return c.json({ success: true });
});

meRoutes.get("/notifications", async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);

  const config = await getNotificationConfig(c.env.DB, prefix, userId);
  if (!config) {
    return c.json({
      enabled_channels: [],
      default_channel: "",
      notification_hours: [],
    });
  }

  // Redact sensitive fields - return configured flags instead
  const safeConfig: Record<string, any> = {
    default_channel: config.default_channel || "",
    enabled_channels: (() => {
      try {
        return JSON.parse(config.enabled_channels);
      } catch {
        return [];
      }
    })(),
    notification_hours: (() => {
      try {
        return JSON.parse(config.notification_hours);
      } catch {
        return [];
      }
    })(),
  };

  const channels = VALID_CHANNELS;
  for (const ch of channels) {
    const key = `${ch}_config` as keyof typeof config;
    const raw = config[key] as string;
    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(raw || "{}");
    } catch {
      parsed = {};
    }
    safeConfig[`${ch}_configured`] = Object.entries(parsed).some(
      ([_k, v]) =>
        v !== "" &&
        v !== null &&
        v !== undefined &&
        typeof v === "string" &&
        v.length > 0,
    );
    // Email needs both a recipient and its own SMTP host to be usable, so it
    // gets a dedicated check instead of the "any field is filled" heuristic.
    if (ch === "email") {
      const to = typeof parsed.to === "string" ? parsed.to.trim() : "";
      const host =
        typeof parsed.smtp_host === "string" ? parsed.smtp_host.trim() : "";
      safeConfig[`${ch}_configured`] = Boolean(to && host);
    }
    // Return non-sensitive fields only
    const redacted: Record<string, any> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        [
          "token",
          "bot_token",
          "api_key",
          "sendkey",
          "app_token",
          "password",
          "device_key",
          "headers",
          "webhook_url",
          "webhook",
          "secret",
          "routing_key",
        ].some((s) => k.includes(s))
      ) {
        redacted[k] = v ? "••••••" : "";
      } else {
        redacted[k] = v;
      }
    }
    safeConfig[`${ch}_config`] = redacted;
  }

  return c.json(safeConfig);
});

meRoutes.put("/notifications", async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const body = await c.req.json();

  const updates: Record<string, any> = {};

  if (body.enabled_channels !== undefined) {
    if (!Array.isArray(body.enabled_channels))
      return c.json({ error: "enabled_channels must be an array" }, 400);
    const validChannels = VALID_CHANNELS;
    if (
      body.enabled_channels.some((ch: string) => !validChannels.includes(ch))
    ) {
      return c.json({ error: "Invalid channel name" }, 400);
    }
    updates.enabled_channels = JSON.stringify(body.enabled_channels);
  }
  if (body.default_channel !== undefined) {
    if (
      typeof body.default_channel !== "string" ||
      (body.default_channel !== "" &&
        !VALID_CHANNELS.includes(body.default_channel))
    ) {
      return c.json({ error: "Invalid channel name" }, 400);
    }
    updates.default_channel = body.default_channel;
  }
  if (body.notification_hours !== undefined) {
    if (!Array.isArray(body.notification_hours))
      return c.json({ error: "notification_hours must be an array" }, 400);
    if (
      body.notification_hours.some(
        (h: any) => !Number.isInteger(h) || h < 0 || h > 23,
      )
    ) {
      return c.json(
        { error: "notification_hours must contain integers 0-23" },
        400,
      );
    }
    updates.notification_hours = JSON.stringify(body.notification_hours);
  }

  const channels = VALID_CHANNELS;
  const existing = await getNotificationConfig(c.env.DB, prefix, userId);

  let finalEnabled: string[] = [];
  try {
    finalEnabled =
      body.enabled_channels ?? JSON.parse(existing?.enabled_channels || "[]");
  } catch {
    finalEnabled = [];
  }
  const finalDefault = body.default_channel ?? existing?.default_channel ?? "";
  if (finalDefault !== "" && !finalEnabled.includes(finalDefault)) {
    return c.json({ error: "Default channel must be an enabled channel" }, 400);
  }

  for (const ch of channels) {
    const rawChannelConfig = body[`${ch}_config`];
    if (
      rawChannelConfig &&
      typeof rawChannelConfig === "object" &&
      !Array.isArray(rawChannelConfig)
    ) {
      let existingConfig: Record<string, unknown> = {};
      if (existing) {
        try {
          existingConfig = JSON.parse(
            (existing as any)[`${ch}_config`] || "{}",
          );
        } catch {
          existingConfig = {};
        }
      }
      const newConfig = { ...rawChannelConfig };

      const secretFields = [
        "token",
        "bot_token",
        "api_key",
        "sendkey",
        "app_token",
        "password",
        "device_key",
        "headers",
        "webhook_url",
        "webhook",
        "secret",
        "routing_key",
      ];
      for (const [k, v] of Object.entries(newConfig)) {
        if (secretFields.some((s) => k.includes(s)) && (!v || v === "••••••")) {
          newConfig[k] = existingConfig[k] || "";
        }
      }

      updates[`${ch}_config`] = JSON.stringify(newConfig);
    }
  }

  await upsertNotificationConfig(c.env.DB, prefix, userId, updates);
  return c.json({ success: true });
});

meRoutes.post("/notifications/test", async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const { channel } = await c.req.json<{ channel: string }>();

  if (!channel) return c.json({ error: "Channel required" }, 400);

  const validChannels = VALID_CHANNELS;
  if (!validChannels.includes(channel))
    return c.json({ error: "Invalid channel" }, 400);

  const config = await getNotificationConfig(c.env.DB, prefix, userId);
  if (!config) return c.json({ error: "Notification not configured" }, 400);

  const configKey = `${channel}_config` as keyof typeof config;
  const channelConfig = config[configKey] as string;

  const message: NotifyMessage = {
    title: "🔔 eNotify Test",
    body: "This is a test notification from eNotify.",
  };

  const result = await sendToChannel(channel, channelConfig, message, c.env);

  try {
    await insertNotificationHistory(c.env.DB, prefix, {
      id: generateJti(),
      user_id: userId,
      channel,
      title: message.title,
      success: result.success,
      error: result.error,
      trigger_source: "test",
    });
  } catch (err) {
    console.error("Failed to insert notification history:", err);
  }

  return c.json(result);
});

meRoutes.get("/notification-history", async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const limitParam = c.req.query("limit");
  const limit =
    limitParam === undefined || limitParam.trim() === ""
      ? undefined
      : Number(limitParam);
  const successParam = c.req.query("success");
  const history = await listNotificationHistory(c.env.DB, prefix, userId, {
    limit: Number.isFinite(limit) ? limit : undefined,
    channel: c.req.query("channel") || undefined,
    success:
      successParam === "true"
        ? true
        : successParam === "false"
          ? false
          : undefined,
    triggerSource: c.req.query("trigger_source") || undefined,
  });
  return c.json(history);
});

meRoutes.delete("/notification-history/:id", async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const id = c.req.param("id");

  const deleted = await deleteNotificationHistory(c.env.DB, prefix, userId, id);
  if (!deleted) return c.json({ error: "Not found" }, 404);
  return c.json({ success: true });
});

// Notify tokens are retired in favour of API keys. Both endpoints return 410
// without generating, looking up, or deleting any KV token record.
const NOTIFY_TOKEN_DEPRECATED =
  "Notify tokens are deprecated. Use POST /api/notify with an API key (Authorization: Bearer enk_...) instead; create a key in Settings → API Keys.";

meRoutes.post("/notifications/token", async (c) => {
  return c.json({ error: NOTIFY_TOKEN_DEPRECATED }, 410);
});

meRoutes.delete("/notifications/token/:token", async (c) => {
  return c.json({ error: NOTIFY_TOKEN_DEPRECATED }, 410);
});

// ── API keys ──────────────────────────────────────────────────────────────

async function listApiKeyIndex(kv: KVNamespace, userId: string) {
  const { keys } = await kv.list({ prefix: apiKeyIndexPrefix(userId) });
  const records = await Promise.all(
    keys.map((k) => kv.get<ApiKeyIndexRecord>(k.name, "json")),
  );
  return records.filter((r): r is ApiKeyIndexRecord => r !== null);
}

meRoutes.post("/api-keys", async (c) => {
  const userId = getEffectiveUserId(c);
  const body = await c.req
    .json<{ name?: unknown; expires_in_days?: unknown }>()
    .catch(() => null);
  if (!body) return c.json({ error: "Invalid JSON" }, 400);

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 50) {
    return c.json({ error: "name must be 1-50 characters" }, 400);
  }
  const days = body.expires_in_days ?? DEFAULT_API_KEY_DAYS;
  if (
    typeof days !== "number" ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > MAX_API_KEY_DAYS
  ) {
    return c.json(
      { error: `expires_in_days must be an integer 1-${MAX_API_KEY_DAYS}` },
      400,
    );
  }

  const existing = await c.env.KV.list({ prefix: apiKeyIndexPrefix(userId) });
  if (existing.keys.length >= MAX_API_KEYS_PER_USER) {
    return c.json(
      { error: `At most ${MAX_API_KEYS_PER_USER} API keys per user` },
      400,
    );
  }

  const key = generateApiKey();
  const hash = await sha256Hex(key);
  const id = generateId();
  const now = new Date();
  const created_at = now.toISOString();
  const expiresMs = now.getTime() + days * 86400 * 1000;
  const expires_at = new Date(expiresMs).toISOString();
  const expiration = Math.floor(expiresMs / 1000);

  const record: ApiKeyRecord = {
    id,
    user_id: userId,
    name,
    created_at,
    expires_at,
    scopes: API_KEY_SCOPES_ALL,
  };
  const index: ApiKeyIndexRecord = {
    id,
    hash,
    name,
    created_at,
    expires_at,
    last_used_at: null,
    scopes: API_KEY_SCOPES_ALL,
  };
  await Promise.all([
    c.env.KV.put(apiKeyKvKey(hash), JSON.stringify(record), { expiration }),
    c.env.KV.put(apiKeyIndexKey(userId, id), JSON.stringify(index), {
      expiration,
    }),
  ]);

  // The plaintext key is only ever returned here.
  return c.json({ id, name, key, created_at, expires_at }, 201);
});

meRoutes.get("/api-keys", async (c) => {
  const userId = getEffectiveUserId(c);
  const records = await listApiKeyIndex(c.env.KV, userId);
  records.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return c.json({
    keys: records.map(({ id, name, created_at, expires_at, last_used_at }) => ({
      id,
      name,
      created_at,
      expires_at,
      last_used_at,
    })),
  });
});

meRoutes.delete("/api-keys/:id", async (c) => {
  const userId = getEffectiveUserId(c);
  const idxKey = apiKeyIndexKey(userId, c.req.param("id"));
  const index = await c.env.KV.get<ApiKeyIndexRecord>(idxKey, "json");
  if (!index) return c.json({ error: "Not found" }, 404);
  await Promise.all([
    c.env.KV.delete(apiKeyKvKey(index.hash)),
    c.env.KV.delete(idxKey),
  ]);
  return c.json({ success: true });
});

// ── Vikunja integration ───────────────────────────────────────────────────

const VIKUNJA_PATH = "/integrations/vikunja";

/** Read a JSON object body; an empty body is `{}`, malformed JSON is null. */
async function readOptionalJsonObject(
  c: Context<HonoEnv>,
): Promise<Record<string, unknown> | null> {
  const raw = await c.req.text();
  if (raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Public view of the integration: the secret is never included. */
function vikunjaIntegrationJson(row: VikunjaIntegration) {
  return {
    configured: true,
    hook_token: row.hook_token,
    base_url: row.base_url ?? "",
    enabled: !!row.enabled,
    secret_configured: true,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

meRoutes.get(VIKUNJA_PATH, async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const row = await getVikunjaIntegrationByUser(c.env.DB, prefix, userId);
  if (!row) return c.json({ configured: false });
  return c.json(vikunjaIntegrationJson(row));
});

meRoutes.post(VIKUNJA_PATH, async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const body = await readOptionalJsonObject(c);
  if (body === null) return c.json({ error: "Invalid JSON" }, 400);

  let baseUrl = "";
  if (body.base_url !== undefined) {
    const normalized = normalizeVikunjaBaseUrl(body.base_url);
    if (normalized === null) return c.json({ error: "Invalid base_url" }, 400);
    baseUrl = normalized;
  }

  const existing = await getVikunjaIntegrationByUser(c.env.DB, prefix, userId);
  if (existing) {
    return c.json({ error: "Integration already exists" }, 409);
  }

  const hookToken = generateVikunjaHookToken();
  const secret = generateVikunjaSecret();
  try {
    await createVikunjaIntegration(c.env.DB, prefix, {
      user_id: userId,
      hook_token: hookToken,
      secret,
      base_url: baseUrl,
    });
  } catch (err) {
    // Two concurrent creates: the primary key decides, the loser sees 409.
    const raced = await getVikunjaIntegrationByUser(c.env.DB, prefix, userId);
    if (raced) return c.json({ error: "Integration already exists" }, 409);
    throw err;
  }

  // The plaintext secret is only ever returned here (and on rotation). The
  // rest of the body is the same view GET returns, so a client can treat the
  // create result as a cached read.
  const created = await getVikunjaIntegrationByUser(c.env.DB, prefix, userId);
  if (created) {
    return c.json({ ...vikunjaIntegrationJson(created), secret }, 201);
  }
  return c.json(
    { hook_token: hookToken, secret, base_url: baseUrl, enabled: true },
    201,
  );
});

meRoutes.put(VIKUNJA_PATH, async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const existing = await getVikunjaIntegrationByUser(c.env.DB, prefix, userId);
  if (!existing) return c.json({ error: "Not found" }, 404);

  const body = await readOptionalJsonObject(c);
  if (body === null) return c.json({ error: "Invalid JSON" }, 400);

  const updates: { enabled?: number; base_url?: string } = {};
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be a boolean" }, 400);
    }
    updates.enabled = body.enabled ? 1 : 0;
  }
  if (body.base_url !== undefined) {
    const normalized = normalizeVikunjaBaseUrl(body.base_url);
    if (normalized === null) return c.json({ error: "Invalid base_url" }, 400);
    updates.base_url = normalized;
  }
  if (Object.keys(updates).length === 0) {
    return c.json({ error: "No valid fields to update" }, 400);
  }

  await updateVikunjaIntegration(c.env.DB, prefix, userId, updates);
  return c.json({
    success: true,
    enabled:
      updates.enabled === undefined
        ? !!existing.enabled
        : updates.enabled === 1,
    base_url: updates.base_url ?? existing.base_url ?? "",
  });
});

meRoutes.post(`${VIKUNJA_PATH}/regenerate-secret`, async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const existing = await getVikunjaIntegrationByUser(c.env.DB, prefix, userId);
  if (!existing) return c.json({ error: "Not found" }, 404);

  const secret = generateVikunjaSecret();
  await updateVikunjaIntegration(c.env.DB, prefix, userId, { secret });
  // Rotation is the only other time the plaintext secret leaves the server.
  return c.json({ secret });
});

meRoutes.delete(VIKUNJA_PATH, async (c) => {
  const userId = getEffectiveUserId(c);
  const prefix = getTablePrefix(c.env);
  const deleted = await deleteVikunjaIntegration(c.env.DB, prefix, userId);
  if (!deleted) return c.json({ error: "Not found" }, 404);
  return c.json({ success: true });
});

// ── Sessions ──────────────────────────────────────────────────────────────

meRoutes.get("/sessions", async (c) => {
  const userId = c.get("userId"); // Use real user, not impersonated
  const sessions = await getSessionIndex(c.env.KV, userId);

  // Identify current session from refresh token
  let currentJti: string | undefined;
  const refreshTokenStr = getCookie(c, "refresh_token");
  if (refreshTokenStr) {
    const payload = await verifyJWT(refreshTokenStr, c.env.JWT_SECRET);
    if (payload) currentJti = payload.jti;
  }

  // Verify each session's refresh token still exists in KV (may have been revoked)
  const validSessions = [];
  for (const s of sessions) {
    const refreshOwner = await c.env.KV.get(`rt:${s.jti}`);
    const sessionOwner = await c.env.KV.get(`ss:${s.sid}`);
    if (refreshOwner === userId && sessionOwner === userId) {
      validSessions.push({
        jti: s.jti,
        iat: s.iat,
        exp: s.exp,
        ip: s.ip,
        ua: s.ua,
        current: s.jti === currentJti,
      });
    }
  }

  // Clean up stale entries from the index
  const validJtis = new Set(validSessions.map((s) => s.jti));
  const staleJtis = sessions.filter((s) => !validJtis.has(s.jti));
  if (staleJtis.length > 0) {
    const key = `sessions:${userId}`;
    const remaining = sessions.filter((s) => validJtis.has(s.jti));
    if (remaining.length === 0) {
      await c.env.KV.delete(key);
    } else {
      await c.env.KV.put(key, JSON.stringify(remaining), {
        expirationTtl: 604800,
      });
    }
  }

  return c.json(validSessions);
});

meRoutes.delete("/sessions/:jti", async (c) => {
  const userId = c.get("userId");
  const jti = c.req.param("jti");

  // Don't allow revoking current session via this endpoint (use logout instead)
  const refreshTokenStr = getCookie(c, "refresh_token");
  if (refreshTokenStr) {
    const payload = await verifyJWT(refreshTokenStr, c.env.JWT_SECRET);
    if (payload && payload.jti === jti) {
      return c.json({ error: "Use logout to end current session" }, 400);
    }
  }

  // Verify the session belongs to this user
  const sessions = await getSessionIndex(c.env.KV, userId);
  const target = sessions.find((s) => s.jti === jti);
  if (!target) return c.json({ error: "Session not found" }, 404);

  // Revoke: delete refresh token from KV
  await c.env.KV.delete(`rt:${jti}`);
  await c.env.KV.delete(`ss:${target.sid}`);

  // Remove from session index
  await removeSessionIndex(c.env.KV, userId, jti);

  return c.json({ success: true });
});
