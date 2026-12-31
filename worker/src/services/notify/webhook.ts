import type { NotifyMessage } from "./index";
import type { Env } from "../../types";
import { validateOutboundUrl, safeErrorText } from "./safe-fetch";

interface WebhookConfig {
  url: string;
  method?: string;
  headers?: string;
  template?: string;
}

const ALLOWED_METHODS = new Set(["POST", "PUT", "PATCH", "GET"]);
const FORBIDDEN_HEADERS = new Set(["host", "cookie"]);

function escapeJsonStringContent(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

export async function sendWebhook(
  configJson: string,
  message: NotifyMessage,
  _env: Env,
): Promise<{ success: boolean; error?: string }> {
  const config: WebhookConfig = JSON.parse(configJson);
  if (!config.url) {
    return { success: false, error: "Webhook URL required" };
  }

  const check = validateOutboundUrl(config.url);
  if (check.error) {
    return { success: false, error: `Webhook: ${check.error}` };
  }

  const method = (config.method || "POST").toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return {
      success: false,
      error: `Webhook: unsupported HTTP method "${config.method}"`,
    };
  }

  const headers: Record<string, string> = {};
  if (config.headers) {
    try {
      const parsed: unknown = JSON.parse(config.headers);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (FORBIDDEN_HEADERS.has(k.toLowerCase())) continue;
          if (typeof v === "string") headers[k] = v;
        }
      }
    } catch {
      /* ignore invalid headers */
    }
  }

  const hasContentType = Object.keys(headers).some(
    (k) => k.toLowerCase() === "content-type",
  );
  if (!hasContentType && method !== "GET") {
    headers["Content-Type"] = "application/json";
  }

  const contentType =
    Object.entries(headers)
      .find(([k]) => k.toLowerCase() === "content-type")?.[1]
      .toLowerCase() ?? "";
  const isJsonContent = contentType.includes("application/json");

  let body: string | undefined;
  if (method !== "GET") {
    if (config.template) {
      const encode = (val: string) =>
        isJsonContent ? escapeJsonStringContent(val) : val;
      body = config.template
        .replace(/\{\{title\}\}/g, () => encode(message.title))
        .replace(/\{\{body\}\}/g, () => encode(message.body))
        .replace(/\{\{url\}\}/g, () => encode(message.url || ""));
    } else {
      body = JSON.stringify({
        title: message.title,
        body: message.body,
        url: message.url,
      });
    }
  }

  const response = await fetch(config.url, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
    redirect: "manual",
  });

  if (!response.ok) {
    const err = await safeErrorText(response);
    return {
      success: false,
      error: `Webhook error (${response.status}): ${err}`,
    };
  }

  return { success: true };
}
