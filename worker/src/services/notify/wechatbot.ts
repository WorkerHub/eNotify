import type { NotifyMessage } from "./index";
import type { Env } from "../../types";
import { validateOutboundUrl, safeErrorText } from "./safe-fetch";

interface WechatBotConfig {
  webhook: string;
  msg_type?: string;
  at_all?: boolean | string;
}

export async function sendWechatBot(
  configJson: string,
  message: NotifyMessage,
  _env: Env,
): Promise<{ success: boolean; error?: string }> {
  const config: WechatBotConfig = JSON.parse(configJson);
  if (!config.webhook) {
    return { success: false, error: "WeChat Bot webhook URL required" };
  }

  const check = validateOutboundUrl(config.webhook);
  if (check.error) {
    return { success: false, error: `WeChat Bot: ${check.error}` };
  }

  const atAll = config.at_all === true || config.at_all === "true";

  const msgType = config.msg_type || "markdown";
  let body: Record<string, unknown>;

  if (msgType === "markdown") {
    const parts = [`## ${message.title}`, message.body];
    if (message.url) parts.push(message.url);
    body = { msgtype: "markdown", markdown: { content: parts.join("\n\n") } };
  } else {
    const parts = [message.title, message.body];
    if (message.url) parts.push(message.url);
    const mentionedList: string[] = atAll ? ["@all"] : [];
    body = {
      msgtype: "text",
      text: {
        content: parts.join("\n\n"),
        mentioned_mobile_list: mentionedList,
      },
    };
  }

  const response = await fetch(config.webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
  });

  if (!response.ok) {
    const err = await safeErrorText(response);
    return { success: false, error: `WeChat Bot error: ${err}` };
  }

  // WeChat Work returns HTTP 200 with `{ errcode: <nonzero>, errmsg: "..." }`
  // on business/rate-limit/key errors.
  const rawText = await response.text().catch(() => "");
  if (rawText) {
    try {
      const data = JSON.parse(rawText) as {
        errcode?: number;
        errmsg?: string;
      };
      if (typeof data.errcode === "number" && data.errcode !== 0) {
        return {
          success: false,
          error: `WeChat Bot error (${data.errcode}): ${data.errmsg || "unknown error"}`,
        };
      }
    } catch {
      /* non-JSON 200 body — treat as success */
    }
  }

  return { success: true };
}
