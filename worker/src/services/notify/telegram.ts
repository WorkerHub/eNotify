import type { NotifyMessage } from "./index";
import type { Env } from "../../types";
import { safeErrorText } from "./safe-fetch";

interface TelegramConfig {
  bot_token: string;
  chat_id: string;
}

const TELEGRAM_TEXT_LIMIT = 4096;
const BOT_TOKEN_RE = /^[A-Za-z0-9:_-]+$/;

export async function sendTelegram(
  configJson: string,
  message: NotifyMessage,
  _env: Env,
): Promise<{ success: boolean; error?: string }> {
  const config: TelegramConfig = JSON.parse(configJson);
  if (!config.bot_token || !config.chat_id) {
    return { success: false, error: "Telegram bot_token and chat_id required" };
  }
  const botToken = config.bot_token.trim();
  if (!BOT_TOKEN_RE.test(botToken)) {
    return { success: false, error: "Telegram: invalid bot_token format" };
  }

  const parts = [
    `*${escapeMarkdown(message.title)}*`,
    escapeMarkdown(message.body),
  ];
  if (message.url) {
    parts.push(escapeMarkdown(message.url));
  }
  let text = parts.join("\n\n");
  if (text.length > TELEGRAM_TEXT_LIMIT) {
    text = text.slice(0, TELEGRAM_TEXT_LIMIT - 1).replace(/\\$/, "");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${botToken}/sendMessage`,
    {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: config.chat_id,
        text,
        parse_mode: "MarkdownV2",
      }),
    },
  );

  if (!response.ok) {
    const err = await safeErrorText(response);
    return { success: false, error: `Telegram API error: ${err}` };
  }

  return { success: true };
}

function escapeMarkdown(text: string): string {
  return text.replace(/([\\_*[\]()~`>#+\-=|{}.!])/g, "\\$1");
}
