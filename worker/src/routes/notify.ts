import { Hono } from "hono";
import { getTablePrefix, VALID_CHANNELS, type HonoEnv } from "../types";
import { getNotificationConfig } from "../db/queries/notifications";
import {
  sendNotifications,
  type NotifyMessage,
} from "../services/notify/index";
import { rateLimit } from "../middleware/ratelimit";
import { apiKeyOrCookieAuth } from "../middleware/apiKey";

export const notifyRoutes = new Hono<HonoEnv>();

const NOTIFY_TOKEN_DEPRECATED =
  "Notify tokens are deprecated. Use POST /api/notify with an API key (Authorization: Bearer enk_...) instead; create a key in Settings → API Keys.";

// API-key or logged-in session trigger — exact POST /api/notify (no :token).
// The enk_... bearer is validated by apiKeyOrCookieAuth (its own 120/min per-key
// limit); the 30/min notify_trigger limit below is the second layer against spam.
notifyRoutes.use("/", apiKeyOrCookieAuth);
notifyRoutes.use(
  "/",
  rateLimit({ max: 30, window: 60, keyPrefix: "notify_trigger" }),
);

notifyRoutes.post("/", async (c) => {
  const userId = c.get("userId");
  const prefix = getTablePrefix(c.env);

  const notifyConfig = await getNotificationConfig(c.env.DB, prefix, userId);
  if (!notifyConfig) {
    return c.json({ error: "No notification channels configured" }, 400);
  }

  const body = await c.req.json<Record<string, unknown>>();
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return c.json({ error: "Invalid request body" }, 400);
  }
  if (body.title !== undefined && typeof body.title !== "string") {
    return c.json({ error: "title must be a string" }, 400);
  }
  if (body.body !== undefined && typeof body.body !== "string") {
    return c.json({ error: "body must be a string" }, 400);
  }
  if (body.url !== undefined && typeof body.url !== "string") {
    return c.json({ error: "url must be a string" }, 400);
  }
  if (typeof body.title === "string" && body.title.length > 500) {
    return c.json({ error: "title too long (max 500 chars)" }, 400);
  }
  if (typeof body.body === "string" && body.body.length > 10000) {
    return c.json({ error: "body too long (max 10000 chars)" }, 400);
  }
  if (typeof body.url === "string" && body.url !== "") {
    if (body.url.length > 2048 || !/^https?:\/\//i.test(body.url)) {
      return c.json({ error: "url must be a valid http(s) URL" }, 400);
    }
  }

  let channels: string[] | undefined;
  if (body.channels !== undefined) {
    if (!Array.isArray(body.channels)) {
      return c.json({ error: "channels must be an array" }, 400);
    }
    channels = body.channels;
    const invalidChannel = channels.find((ch) => !VALID_CHANNELS.includes(ch));
    if (invalidChannel !== undefined) {
      return c.json({ error: `Invalid channel name: ${invalidChannel}` }, 400);
    }
    let enabledChannels: string[];
    try {
      enabledChannels = JSON.parse(notifyConfig.enabled_channels || "[]");
    } catch {
      enabledChannels = [];
    }
    const disabledChannel = channels.find(
      (ch) => !enabledChannels.includes(ch),
    );
    if (disabledChannel) {
      return c.json({ error: `Channel not enabled: ${disabledChannel}` }, 400);
    }
  }

  const message: NotifyMessage = {
    title: (body.title as string | undefined) || "Notification",
    body: (body.body as string | undefined) || "",
    url: (body.url as string | undefined) || undefined,
  };

  try {
    const results = await sendNotifications(
      notifyConfig,
      message,
      c.env,
      {
        db: c.env.DB,
        prefix,
        userId,
        itemId: null,
        triggerSource: "api",
      },
      channels,
    );
    return c.json({ success: true, results });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400,
    );
  }
});

// Third-party token trigger — deprecated in favour of API keys. Return 410
// without touching KV or the DB; legacy clients must migrate to POST /api/notify.
notifyRoutes.post("/:token", async (c) => {
  return c.json({ error: NOTIFY_TOKEN_DEPRECATED }, 410);
});
