import { getTablePrefix } from "../types";
import type { Env, Item, NotificationConfig } from "../types";
import { listActiveUsersForScheduler } from "../db/queries/users";
import { getActiveItemsByUser } from "../db/queries/items";
import { pruneNotificationHistory } from "../db/queries/notification-history";
import { wakerExecutionsTable } from "../db/queries/scheduler-ticks";
import { getNotificationConfig } from "../db/queries/notifications";
import { prepareCreatePayment } from "../db/queries/payments";
import { sendNotifications, type NotifyMessage } from "./notify/index";
import {
  addPeriod,
  nowISO,
  diffInHours,
  diffInDays,
  nowInTimezone,
} from "../core/time";
import { addLunarMonths, addLunarYears, solarToLunar } from "../core/lunar";
import { generateId } from "../core/auth";

export async function handleScheduled(env: Env): Promise<void> {
  const prefix = getTablePrefix(env);
  const db = env.DB;
  const kv = env.KV;

  if (new Date().getUTCHours() === 3) {
    try {
      await pruneNotificationHistory(db, prefix, 90);
    } catch (err) {
      console.error("Failed to prune notification history:", err);
    }
    try {
      const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
      await db
        .prepare(
          `DELETE FROM ${wakerExecutionsTable(prefix)} WHERE claimed_at < ?`,
        )
        .bind(cutoffMs)
        .run();
    } catch {
      /* table may not exist on pre-schema_v3 databases */
    }
  }

  const activeUsers = await listActiveUsersForScheduler(db, prefix);

  const BATCH_SIZE = 10;
  for (let i = 0; i < activeUsers.length; i += BATCH_SIZE) {
    const batch = activeUsers.slice(i, i + BATCH_SIZE);
    await Promise.allSettled(
      batch.map((user) => processUser(env, prefix, db, kv, user)),
    );
  }
}

async function processUser(
  env: Env,
  prefix: string,
  db: D1Database,
  kv: KVNamespace,
  user: { id: string; timezone?: string; language?: string },
): Promise<void> {
  try {
    const subscriptions = await getActiveItemsByUser(db, prefix, user.id);
    const notifyConfig = await getNotificationConfig(db, prefix, user.id);

    const timezone = user.timezone || "UTC";
    let currentHour = new Date().getUTCHours();
    try {
      currentHour = nowInTimezone(timezone).getHours();
    } catch {
      /* invalid timezone — fall back to UTC */
    }

    let allowedHours: number[] = [];
    if (notifyConfig) {
      try {
        const parsed = JSON.parse(notifyConfig.notification_hours || "[]");
        if (Array.isArray(parsed)) allowedHours = parsed;
      } catch {
        allowedHours = [];
      }
    }

    const lang = user.language || "en";
    for (const sub of subscriptions) {
      // Auto-renewal is independent of notification_configs and notification_hours
      // so expired subscriptions always renew on time even without push channels.
      let renewed = false;
      try {
        renewed = await tryAutoRenew(env, prefix, user.id, sub, kv);
      } catch (err) {
        console.error(`Auto-renew error for item ${sub.id}:`, err);
      }
      if (renewed || !notifyConfig) continue;

      // Per-item notification_hours override (same pattern as channels)
      let itemHours: number[] = [];
      try {
        const parsed = JSON.parse(sub.notification_hours || "[]");
        if (Array.isArray(parsed)) itemHours = parsed;
      } catch {
        itemHours = [];
      }
      const effectiveHours = itemHours.length > 0 ? itemHours : allowedHours;

      if (effectiveHours.length > 0 && !effectiveHours.includes(currentHour))
        continue;

      try {
        await sendSubscriptionReminders(
          env,
          prefix,
          user.id,
          sub,
          notifyConfig,
          kv,
          lang,
          timezone,
        );
      } catch (err) {
        console.error(`Scheduler error for item ${sub.id}:`, err);
      }
    }

    await kv.put(
      `scheduler_status:${user.id}`,
      JSON.stringify({
        lastRun: nowISO(),
        subscriptionsChecked: subscriptions.length,
      }),
      { expirationTtl: 86400 * 7 },
    );
  } catch (err) {
    console.error(`Scheduler error for user ${user.id}:`, err);
  }
}

function lunarLabel(solarDate: string): string | null {
  const [y, m, d] = solarDate.split("-").map(Number);
  const lunar = solarToLunar(y, m, d);
  if (!lunar) return null;
  return `${lunar.monthStr}${lunar.dayStr}`;
}

function formatUserTime(timezone: string): string {
  let d: Date;
  try {
    d = nowInTimezone(timezone);
  } catch {
    d = new Date();
  }
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${mo}-${day} ${h}:${mi}`;
}

function advanceLunarDate(
  date: string,
  periodValue: number,
  periodUnit: Item["period_unit"],
): string {
  return periodUnit === "month"
    ? addLunarMonths(date, periodValue)
    : periodUnit === "year"
      ? addLunarYears(date, periodValue)
      : addPeriod(date, periodValue, periodUnit);
}

async function tryAutoRenew(
  env: Env,
  prefix: string,
  userId: string,
  sub: Item,
  kv: KVNamespace,
): Promise<boolean> {
  if (!sub.auto_renew || !sub.period_value || sub.period_value <= 0) {
    return false;
  }

  const now = new Date();
  const nowISOStr = nowISO();
  const solarExpired = new Date(sub.expiry_date) <= now;
  const lunarExpired =
    sub.calendar_mode === "both" &&
    !!sub.lunar_expiry_date &&
    new Date(sub.lunar_expiry_date) <= now;

  if (!solarExpired && !lunarExpired) return false;

  const renewDedupeKey = `renew_dedupe:${userId}:${sub.id}`;
  const alreadyRenewed = await kv.get(renewDedupeKey);
  if (alreadyRenewed) return true;

  let prevExpiry = sub.expiry_date;
  let newExpiry = sub.expiry_date;
  let newLunarExpiry = sub.lunar_expiry_date ?? sub.expiry_date;
  const maxIterations = 1000;

  if (sub.calendar_mode === "both") {
    // Advance solar and lunar schedules independently so neither overwrites the other.
    if (solarExpired) {
      let iterations = 0;
      while (new Date(newExpiry) <= now && iterations < maxIterations) {
        prevExpiry = newExpiry;
        newExpiry = addPeriod(newExpiry, sub.period_value, sub.period_unit);
        if (newExpiry === prevExpiry) return false;
        iterations++;
      }
      if (new Date(newExpiry) <= now) return false;
    }
    if (lunarExpired) {
      let iterations = 0;
      while (new Date(newLunarExpiry) <= now && iterations < maxIterations) {
        const prevLunar = newLunarExpiry;
        newLunarExpiry = advanceLunarDate(
          newLunarExpiry,
          sub.period_value,
          sub.period_unit,
        );
        if (newLunarExpiry === prevLunar) return false;
        iterations++;
      }
      if (new Date(newLunarExpiry) <= now) return false;
    }
  } else {
    let iterations = 0;
    while (new Date(newExpiry) <= now && iterations < maxIterations) {
      prevExpiry = newExpiry;
      if (sub.calendar_mode === "lunar") {
        newExpiry = advanceLunarDate(
          prevExpiry,
          sub.period_value,
          sub.period_unit,
        );
      } else {
        newExpiry = addPeriod(prevExpiry, sub.period_value, sub.period_unit);
      }
      if (newExpiry === prevExpiry) return false;
      iterations++;
    }
    if (new Date(newExpiry) <= now) return false;
  }

  const renewedAt = nowISOStr;

  const renewStatements: D1PreparedStatement[] = [
    sub.calendar_mode === "both"
      ? env.DB.prepare(
          `UPDATE ${prefix}items SET expiry_date = ?, lunar_expiry_date = ?, last_payment_date = ?, updated_at = ? WHERE id = ?`,
        ).bind(newExpiry, newLunarExpiry, renewedAt, renewedAt, sub.id)
      : env.DB.prepare(
          `UPDATE ${prefix}items SET expiry_date = ?, last_payment_date = ?, updated_at = ? WHERE id = ?`,
        ).bind(newExpiry, renewedAt, renewedAt, sub.id),
  ];
  if (sub.amount) {
    renewStatements.push(
      prepareCreatePayment(env.DB, prefix, {
        id: generateId(),
        item_id: sub.id,
        user_id: userId,
        date: renewedAt,
        amount: sub.amount,
        currency: sub.currency,
        type: "auto",
        note: "Auto-renewal",
        period_start: prevExpiry,
        period_end: newExpiry,
      }),
    );
  }
  await env.DB.batch(renewStatements);

  await kv.put(renewDedupeKey, "1", { expirationTtl: 3600 });

  return true;
}

async function sendSubscriptionReminders(
  env: Env,
  prefix: string,
  userId: string,
  sub: Item,
  notifyConfig: NotificationConfig,
  kv: KVNamespace,
  lang: string,
  timezone: string,
): Promise<void> {
  const now = new Date();
  const nowISOStr = nowISO();

  // ── Reminder logic ──────────────────────────────────────────────────────
  // For 'both' mode, we check both solar and lunar expiry dates independently
  const checkDates: { date: string; label: "solar" | "lunar" }[] = [];

  if (sub.calendar_mode === "both") {
    checkDates.push({ date: sub.expiry_date, label: "solar" });
    if (sub.lunar_expiry_date) {
      checkDates.push({ date: sub.lunar_expiry_date, label: "lunar" });
    }
  } else if (sub.calendar_mode === "lunar") {
    // For lunar-only, the expiry_date is already stored as solar,
    // but the date was computed using lunar arithmetic.
    // We treat the stored expiry_date as the primary date.
    checkDates.push({ date: sub.expiry_date, label: "solar" });
  } else {
    // solar mode
    checkDates.push({ date: sub.expiry_date, label: "solar" });
  }

  // Filter channels if item has specific channels configured
  let itemChannels: string[] | undefined;
  try {
    itemChannels = JSON.parse(sub.channels || "[]");
  } catch {
    itemChannels = [];
  }
  const channels = itemChannels?.length ? itemChannels : undefined;

  for (const { date: checkDate, label } of checkDates) {
    const hoursUntil = diffInHours(nowISOStr, checkDate);
    const daysUntil = diffInDays(nowISOStr, checkDate);

    let shouldNotify = false;
    if (sub.reminder_unit === "hour") {
      shouldNotify = hoursUntil <= sub.reminder_value && hoursUntil > 0;
    } else {
      shouldNotify = daysUntil <= sub.reminder_value && daysUntil > 0;
    }

    if (!shouldNotify) continue;

    // Dedup: one reminder per local day (per hour for hour-based reminders),
    // keyed by expiry date so a renewed item can be reminded again.
    // Label keeps solar and lunar reminders independent in "both" mode.
    const dedupeBucket =
      sub.reminder_unit === "hour"
        ? `h${Math.floor(now.getTime() / 3600000)}`
        : `d${formatUserTime(timezone).slice(0, 10)}`;
    const dedupeKey = `notify_dedupe:${userId}:${sub.id}:${label}:${checkDate}:${dedupeBucket}`;
    const existing = await kv.get(dedupeKey);
    if (existing) continue;

    const isBoth = sub.calendar_mode === "both";
    const lunarSuffix =
      label === "lunar"
        ? lang === "zh"
          ? " (农历)"
          : " (Lunar)"
        : isBoth
          ? lang === "zh"
            ? " (阳历)"
            : " (Solar)"
          : "";

    const sentAt = formatUserTime(timezone);
    const lunarStr =
      sub.calendar_mode !== "solar" ? lunarLabel(checkDate) : null;

    let message: NotifyMessage;
    if (lang === "zh") {
      const modeLabel = sub.item_mode === "cycle" ? "周期" : "重置";
      const autoRenewLabel = sub.auto_renew ? "是" : "否";
      const timeLabel =
        sub.reminder_unit === "hour"
          ? `将在 ${Math.round(hoursUntil)} 小时后到期`
          : `将在 ${Math.round(daysUntil)} 天后到期`;
      const lines = [`名称：${sub.name}`, `模式：${modeLabel}`];
      if (isBoth && label === "lunar" && lunarStr) {
        lines.push(`农历到期：${lunarStr}`);
        lines.push(`对应阳历：${checkDate}`);
      } else if (isBoth && label === "solar") {
        lines.push(`阳历到期：${checkDate}`);
        if (lunarStr) lines.push(`对应农历：${lunarStr}`);
      } else {
        lines.push(`到期日期：${checkDate}`);
        if (lunarStr) lines.push(`农历日期：${lunarStr}`);
      }
      lines.push(`自动续期：${autoRenewLabel}`);
      if (sub.notes) lines.push(`备注：${sub.notes}`);
      lines.push("", timeLabel, `发送时间：${sentAt}`, `当前时区：${timezone}`);
      message = {
        title: `📅 ${sub.name} 即将到期${lunarSuffix}`,
        body: lines.join("\n"),
      };
    } else {
      const modeLabel = sub.item_mode === "cycle" ? "Cycle" : "Reset";
      const autoRenewLabel = sub.auto_renew ? "Yes" : "No";
      const timeLabel =
        sub.reminder_unit === "hour"
          ? `Expires in ${Math.round(hoursUntil)} hours`
          : `Expires in ${Math.round(daysUntil)} days`;
      const lines = [`Name: ${sub.name}`, `Mode: ${modeLabel}`];
      if (isBoth && label === "lunar" && lunarStr) {
        lines.push(`Lunar expiry: ${lunarStr}`);
        lines.push(`Solar equivalent: ${checkDate}`);
      } else if (isBoth && label === "solar") {
        lines.push(`Solar expiry: ${checkDate}`);
        if (lunarStr) lines.push(`Lunar equivalent: ${lunarStr}`);
      } else {
        lines.push(`Expiry date: ${checkDate}`);
        if (lunarStr) lines.push(`Lunar date: ${lunarStr}`);
      }
      lines.push(`Auto-renew: ${autoRenewLabel}`);
      if (sub.notes) lines.push(`Notes: ${sub.notes}`);
      lines.push("", timeLabel, `Sent at: ${sentAt}`, `Timezone: ${timezone}`);
      message = {
        title: `📅 ${sub.name} expiring soon${lunarSuffix}`,
        body: lines.join("\n"),
      };
    }

    let results: Awaited<ReturnType<typeof sendNotifications>>;
    try {
      results = await sendNotifications(
        notifyConfig,
        message,
        env,
        {
          db: env.DB,
          prefix,
          userId,
          itemId: sub.id,
          triggerSource: "item",
        },
        channels,
      );
    } catch (err) {
      console.error(
        `Failed to resolve notification channels for item ${sub.id}:`,
        err instanceof Error ? err.message : String(err),
      );
      continue;
    }
    if (results.some((r) => r.success)) {
      await kv.put(dedupeKey, "1", { expirationTtl: 172800 });
    }
  }
}
