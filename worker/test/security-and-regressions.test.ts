import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { convertAmount, getExchangeRates } from "../src/core/currency";
import { solarToLunar } from "../src/core/lunar";
import {
  claimSchedulerTick,
  completeSchedulerTick,
  schedulerTickKey,
} from "../src/db/queries/scheduler-ticks";
import { runSetup } from "../src/lib/setup";
import { authMiddleware } from "../src/middleware/auth";
import { rateLimit } from "../src/middleware/ratelimit";
import { revokeAllSessions } from "../src/routes/auth";
import { sendBark } from "../src/services/notify/bark";
import { sendNotifyEmail } from "../src/services/notify/email-notify";
import { isPrivateHostname } from "../src/services/notify/safe-fetch";
import { sendTelegram } from "../src/services/notify/telegram";
import { sendWebhook } from "../src/services/notify/webhook";
import { sendWechatBot } from "../src/services/notify/wechatbot";
import { handleScheduled } from "../src/services/scheduler";
import { runSchedulerTick } from "../src/services/scheduler-tick";
import type { Env, HonoEnv } from "../src/types";
import { MockKV, cookieHeader, makeToken, seedSession } from "./helpers";
import { SqliteD1 } from "./support/sqlite-d1";
import {
  ADMIN,
  BOB,
  SqliteD1 as BackupSqliteD1,
  callWorker,
  jsonPost,
  makeBackupEnv,
  seedInstance,
} from "./support/backup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("rateLimit window reset", () => {
  it("resets count once expiresAt has elapsed even while the KV entry still exists", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-01T00:00:00Z"));

    const kv = new MockKV();
    const app = new Hono<HonoEnv>();
    app.use("*", rateLimit({ max: 2, window: 60, keyPrefix: "test" }));
    app.get("/ping", (c) => c.json({ ok: true }));

    const env = { KV: kv } as unknown as Env;
    const req = () =>
      app.fetch(
        new Request("https://enotify.test/ping", {
          headers: { "cf-connecting-ip": "203.0.113.10" },
        }),
        env,
      );

    expect((await req()).status).toBe(200);
    expect((await req()).status).toBe(200);
    expect((await req()).status).toBe(429);

    // Advance past the 60s window while MockKV still retains the key.
    vi.advanceTimersByTime(61_000);
    expect((await req()).status).toBe(200);
  });
});

describe("backup router middleware isolation", () => {
  it("does not apply backupLimiter (20/min) to regular /api/me routes", async () => {
    const db = new BackupSqliteD1();
    seedInstance(db);
    const env = makeBackupEnv(db);
    const token = await makeToken("user", { sub: BOB.id, sid: "sess-bob" });
    await seedSession(env, BOB.id, "sess-bob");
    const headers = cookieHeader(token);

    for (let i = 0; i < 25; i++) {
      const res = await callWorker(env, "/api/me", { method: "GET", headers });
      expect(res.status).toBe(200);
    }
  });
});

describe("SSRF & outbound channel hardening", () => {
  it("blocks trailing-dot FQDNs and non-global IPv4/IPv6 ranges", () => {
    for (const host of [
      "localhost.",
      "sub.localhost.",
      "printer.local.",
      "metadata.google.internal.",
      "[::127.0.0.1]",
      "[::ffff:0:127.0.0.1]",
      "[64:ff9b::127.0.0.1]",
      "[2002:7f00:1::]",
      "[2001:0::1]",
      "[ff02::1]",
      "192.0.0.1",
      "198.18.0.1",
      "224.0.0.1",
      "240.0.0.1",
    ]) {
      expect(isPrivateHostname(host), `expected ${host} to be blocked`).toBe(
        true,
      );
    }
    for (const host of [
      "api.day.app",
      "hooks.slack.com",
      "192.0.2.10",
      "[2001:db8::1]",
    ]) {
      expect(isPrivateHostname(host), `expected ${host} to be allowed`).toBe(
        false,
      );
    }
  });

  it("blocks private Bark servers and path-traversal device keys", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const priv = await sendBark(
      JSON.stringify({
        device_key: "abc123",
        server: "http://127.0.0.1:8080",
      }),
      { title: "t", body: "b" },
      {} as Env,
    );
    expect(priv.success).toBe(false);

    const trav = await sendBark(
      JSON.stringify({
        device_key: "../admin?x=1",
        server: "https://api.day.app",
      }),
      { title: "t", body: "b" },
      {} as Env,
    );
    expect(trav.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks private SMTP hosts and non-SMTP ports in email-notify", async () => {
    const priv = await sendNotifyEmail(
      JSON.stringify({
        to: "user@example.com",
        smtp_host: "localhost.",
        smtp_port: "587",
        smtp_from: "notify@example.com",
      }),
      { title: "t", body: "b" },
      {} as Env,
    );
    expect(priv.success).toBe(false);

    const badPort = await sendNotifyEmail(
      JSON.stringify({
        to: "user@example.com",
        smtp_host: "smtp.example.com",
        smtp_port: "6379",
        smtp_from: "notify@example.com",
      }),
      { title: "t", body: "b" },
      {} as Env,
    );
    expect(badPort.success).toBe(false);
  });

  it("rejects Telegram bot_token with path traversal characters", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendTelegram(
      JSON.stringify({ bot_token: "123/../../evil?x=1", chat_id: "1" }),
      { title: "t", body: "b" },
      {} as Env,
    );
    expect(res.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails WeChat Work Bot on HTTP 200 with non-zero errcode and includes url", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ errcode: 45009, errmsg: "rate limit" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendWechatBot(
      JSON.stringify({
        webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc",
      }),
      { title: "Due", body: "Body", url: "https://example.com/task/1" },
      {} as Env,
    );
    expect(res.success).toBe(false);
    expect(res.error).toContain("45009");
    const sent = JSON.parse(String((fetchMock.mock.calls[0] as any)[1].body));
    expect(sent.markdown.content).toContain("https://example.com/task/1");
  });

  it("safely JSON-escapes Webhook template values including newlines and $&", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendWebhook(
      JSON.stringify({
        url: "https://hooks.example.com/notify",
        template: '{"title":"{{title}}","body":"{{body}}","url":"{{url}}"}',
      }),
      {
        title: 'Alert "high" $&',
        body: 'line 1\nline 2 \\ quote"',
        url: "https://example.com/a?x=1",
      },
      {} as Env,
    );
    expect(res.success).toBe(true);
    const parsed = JSON.parse(String((fetchMock.mock.calls[0] as any)[1].body));
    expect(parsed).toEqual({
      title: 'Alert "high" $&',
      body: 'line 1\nline 2 \\ quote"',
      url: "https://example.com/a?x=1",
    });
  });
});

describe("currency conversion & stale cache", () => {
  it("does not misconvert unsupported currencies as baseCurrency and falls back to stale cache", async () => {
    const rates = { CNY: 1, USD: 0.14 };
    // TWD is absent from rates: should not divide by USD rate to return CNY as TWD.
    expect(convertAmount(100, "USD", "TWD", rates)).toBe(100);
    expect(convertAmount(100, "USD", "CNY", rates)).toBeCloseTo(100 / 0.14, 5);

    const kv = new MockKV();
    await kv.put(
      "exchange_rates:CNY",
      JSON.stringify({
        rates: { USD: 0.14 },
        timestamp: Date.now() - 48 * 60 * 60 * 1000,
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    const fallback = await getExchangeRates(
      kv as unknown as KVNamespace,
      "CNY",
    );
    expect(fallback).toEqual({ USD: 0.14, CNY: 1 });
  });
});

describe("scheduler_tick_claims completed protection", () => {
  it("does not take over a completed waker hour claim after staleClaimMs", async () => {
    const d1 = new SqliteD1();
    const env = {
      DB: d1,
      KV: new MockKV(),
      TABLE_PREFIX: "",
      WAKER_SIGNING_KEY: "test-signing-key-123456",
    } as unknown as Env;
    await runSetup(env);

    const hourTs = Date.UTC(2026, 10, 1, 12, 0, 0);
    const tickKey = schedulerTickKey(hourTs);
    const oldClaim = Date.now() - 60_000;

    await claimSchedulerTick(env.DB, "", tickKey, "waker", oldClaim);
    await completeSchedulerTick(env.DB, "", tickKey, "waker");

    const res = await runSchedulerTick(env, {
      source: "waker",
      scheduledFor: hourTs,
      staleClaimMs: 20_000,
    });
    expect(res.executed).toBe(false);
    expect(res.reason).toBe("duplicate_tick");
  });
});

describe("scheduler auto-renewal & dedupe", () => {
  it("auto-renews solar & lunar independently in 'both' mode even without notification_configs", async () => {
    const d1 = new SqliteD1();
    const kv = new MockKV();
    const env = { DB: d1, KV: kv, TABLE_PREFIX: "" } as unknown as Env;
    await runSetup(env);

    const pastSolar = "2026-01-10";
    const pastLunar = "2026-01-05";
    d1.db
      .prepare(
        `INSERT INTO users (id, email, password_hash, role, is_active, timezone, language, created_at, updated_at)
         VALUES ('u1', 'u1@example.com', 'h', 'user', 1, 'UTC', 'en', '2026-01-01', '2026-01-01')`,
      )
      .run();
    d1.db
      .prepare(
        `INSERT INTO items (id, user_id, name, item_mode, category, expiry_date, lunar_expiry_date, period_value, period_unit, reminder_unit, reminder_value, notes, currency, is_active, auto_renew, calendar_mode, channels, notification_hours, item_kind, created_at, updated_at)
         VALUES ('i1', 'u1', 'Annual', 'cycle', '', ?, ?, 1, 'year', 'day', 7, '', 'CNY', 1, 1, 'both', '[]', '[]', 'subscription', '2026-01-01', '2026-01-01')`,
      )
      .run(pastSolar, pastLunar);

    await handleScheduled(env);

    const updated = d1.db
      .prepare(
        "SELECT expiry_date, lunar_expiry_date FROM items WHERE id = 'i1'",
      )
      .get() as { expiry_date: string; lunar_expiry_date: string };
    expect(updated.expiry_date).toBe("2027-01-10");
    expect(updated.lunar_expiry_date).not.toBe(updated.expiry_date);
    expect(updated.lunar_expiry_date > "2026-12-31").toBe(true);
  });

  it("does not write 48h notify_dedupe when all notification channels fail", async () => {
    const d1 = new SqliteD1();
    const kv = new MockKV();
    const env = { DB: d1, KV: kv, TABLE_PREFIX: "" } as unknown as Env;
    await runSetup(env);

    const tomorrow = new Date(Date.now() + 86_400_000)
      .toISOString()
      .slice(0, 10);
    d1.db
      .prepare(
        `INSERT INTO users (id, email, password_hash, role, is_active, timezone, language, created_at, updated_at)
         VALUES ('u1', 'u1@example.com', 'h', 'user', 1, 'UTC', 'en', '2026-01-01', '2026-01-01')`,
      )
      .run();
    d1.db
      .prepare(
        `INSERT INTO notification_configs (user_id, enabled_channels, default_channel, telegram_config, notification_hours, updated_at)
         VALUES ('u1', '["telegram"]', 'telegram', '{"bot_token":"123:abc","chat_id":"1"}', '[]', '2026-01-01')`,
      )
      .run();
    d1.db
      .prepare(
        `INSERT INTO items (id, user_id, name, item_mode, category, expiry_date, period_value, period_unit, reminder_unit, reminder_value, notes, currency, is_active, auto_renew, calendar_mode, channels, notification_hours, item_kind, created_at, updated_at)
         VALUES ('i1', 'u1', 'Due', 'cycle', '', ?, 1, 'month', 'day', 7, '', 'CNY', 1, 0, 'solar', '[]', '[]', 'subscription', '2026-01-01', '2026-01-01')`,
      )
      .run(tomorrow);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("upstream down", { status: 500 })),
    );

    await handleScheduled(env);

    const dedupeKeys = [...kv.store.keys()].filter((k) =>
      k.startsWith("notify_dedupe:"),
    );
    expect(dedupeKeys).toHaveLength(0);
  });
});

describe("session revocation floor & lunar bounds", () => {
  it("rejects tokens issued before revokeAllSessions even if ss:<sid> survived", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-01T00:00:00Z"));

    const kv = new MockKV();
    const env = {
      KV: kv,
      JWT_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      TABLE_PREFIX: "",
    } as unknown as Env;

    const token = await makeToken("user", { sub: "u1", sid: "orphan-sid" });
    await seedSession(
      env as unknown as Record<string, unknown>,
      "u1",
      "orphan-sid",
    );

    vi.advanceTimersByTime(5_000);
    await revokeAllSessions(kv as unknown as KVNamespace, "u1");
    // Simulate orphan session whose ss:<sid> was missed by sessions:u1 race.
    await kv.put("ss:orphan-sid", "u1");

    const app = new Hono<HonoEnv>();
    app.use("*", authMiddleware);
    app.get("/check", (c) => c.json({ ok: true }));

    const res = await app.fetch(
      new Request("https://enotify.test/check", {
        headers: cookieHeader(token),
      }),
      env,
    );
    expect(res.status).toBe(401);
  });

  it("returns null for dates before 1900-01-31 and matches calibrated 2052/2057-2100 lunar dates", () => {
    expect(solarToLunar(1900, 1, 15)).toBeNull();
    expect(solarToLunar(1900, 1, 31)).not.toBeNull();

    // Verify calibrated 2057-2100 entries (previously corrupted / copy-pasted).
    expect(solarToLunar(2057, 2, 4)).toMatchObject({
      year: 2057,
      month: 1,
      day: 1,
      isLeap: false,
    });
    expect(solarToLunar(2058, 1, 24)).toMatchObject({
      year: 2058,
      month: 1,
      day: 1,
      isLeap: false,
    });
    expect(solarToLunar(2067, 2, 14)).toMatchObject({
      year: 2067,
      month: 1,
      day: 1,
      isLeap: false,
    });
    expect(solarToLunar(2099, 1, 21)).toMatchObject({
      year: 2099,
      month: 1,
      day: 1,
      isLeap: false,
    });
    expect(solarToLunar(2100, 2, 9)).toMatchObject({
      year: 2100,
      month: 1,
      day: 1,
      isLeap: false,
    });
  });
});

describe("backup vikunja_integrations round-trip", () => {
  it("preserves vikunja_integrations through instance export and restore", async () => {
    const source = new BackupSqliteD1();
    seedInstance(source);
    await source
      .prepare(
        `INSERT INTO vikunja_integrations
         (user_id, hook_token, secret, base_url, enabled, created_at, updated_at)
         VALUES (?, 'tok-bob-1', 'sec-bob-1', 'https://vikunja.example.com', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .bind(BOB.id)
      .run();
    const sourceEnv = makeBackupEnv(source);
    const adminToken = await makeToken("admin", {
      sub: ADMIN.id,
      sid: "sess-admin",
    });
    await seedSession(sourceEnv, ADMIN.id, "sess-admin");

    const exported = await callWorker(
      sourceEnv,
      "/api/admin/export",
      jsonPost({ encrypted: false }, cookieHeader(adminToken)),
    );
    expect(exported.status).toBe(200);
    expect(exported.body.data.vikunja_integrations).toHaveLength(1);
    expect(exported.body.data.vikunja_integrations[0].hook_token).toBe(
      "tok-bob-1",
    );

    const target = new BackupSqliteD1();
    const targetEnv = makeBackupEnv(target);
    await seedSession(targetEnv, ADMIN.id, "sess-admin");

    const imported = await callWorker(
      targetEnv,
      "/api/admin/import",
      jsonPost(
        { mode: "restore", file: exported.body },
        cookieHeader(adminToken),
      ),
    );
    expect(imported.status).toBe(200);
    expect(imported.body.written.vikunja_integrations).toBe(1);
    const restored = target.select<any>("SELECT * FROM vikunja_integrations");
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({
      user_id: BOB.id,
      hook_token: "tok-bob-1",
      secret: "sec-bob-1",
      base_url: "https://vikunja.example.com",
    });
  });
});
