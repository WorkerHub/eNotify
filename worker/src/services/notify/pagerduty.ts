import type { Env } from "../../types";
import type { NotifyMessage } from "./index";
import { safeErrorText } from "./safe-fetch";

interface PagerDutyConfig {
  routing_key: string;
}

const PAGERDUTY_ENDPOINT = "https://events.pagerduty.com/v2/enqueue";
const SUMMARY_LIMIT = 1024;

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function sendPagerDuty(
  configJson: string,
  message: NotifyMessage,
  _env: Env,
): Promise<{ success: boolean; error?: string }> {
  const config: PagerDutyConfig = JSON.parse(configJson);
  if (!config.routing_key) {
    return { success: false, error: "PagerDuty routing key required" };
  }

  const summary = Array.from(message.title).slice(0, SUMMARY_LIMIT).join("");
  const dedupKey = await sha256Hex(
    `${message.title}\n${message.body}\n${message.url ?? ""}`,
  );

  const customDetails: Record<string, string> = { body: message.body };
  if (message.url) customDetails.url = message.url;

  const body: Record<string, unknown> = {
    routing_key: config.routing_key,
    event_action: "trigger",
    dedup_key: dedupKey,
    payload: {
      summary,
      severity: "critical",
      source: "eNotify",
      timestamp: new Date().toISOString(),
      custom_details: customDetails,
    },
  };

  if (message.url) {
    body.links = [{ href: message.url, text: "Open" }];
  }

  const response = await fetch(PAGERDUTY_ENDPOINT, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (response.status !== 202) {
    const err = await safeErrorText(response);
    return {
      success: false,
      error: `PagerDuty error (${response.status}): ${err}`,
    };
  }

  return { success: true };
}
