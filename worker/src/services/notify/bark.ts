import type { NotifyMessage } from "./index";
import type { Env } from "../../types";
import { validateOutboundUrl, safeErrorText } from "./safe-fetch";

interface BarkConfig {
  device_key: string;
  server?: string;
  is_archive?: boolean;
}

export async function sendBark(
  configJson: string,
  message: NotifyMessage,
  _env: Env,
): Promise<{ success: boolean; error?: string }> {
  const config: BarkConfig = JSON.parse(configJson);
  if (!config.device_key) {
    return { success: false, error: "Bark device key required" };
  }

  const deviceKey = config.device_key.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(deviceKey)) {
    return { success: false, error: "Bark: invalid device key" };
  }

  const server = (config.server || "https://api.day.app").trim();
  const url = `${server.replace(/\/+$/, "")}/${encodeURIComponent(deviceKey)}`;

  const check = validateOutboundUrl(url);
  if (check.error) {
    return { success: false, error: `Bark: ${check.error}` };
  }

  const response = await fetch(url, {
    redirect: "manual",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: message.title,
      body: message.body,
      url: message.url,
      isArchive: config.is_archive ? 1 : 0,
    }),
  });

  if (!response.ok) {
    const err = await safeErrorText(response);
    return { success: false, error: `Bark error: ${err}` };
  }

  return { success: true };
}
