import { connect } from "cloudflare:sockets";
import { isPrivateHostname } from "./notify/safe-fetch";

// Low-level SMTP transport shared by the system mail path (`services/email.ts`,
// configured globally in the settings table) and the per-user Email
// notification channel (`services/notify/email-notify.ts`). The caller decides
// where host/port/credentials come from; this module only speaks SMTP.

const MAX_RESPONSE_BYTES = 16_384;
const HEADER_INJECTION_RE = /[\r\n<>]/;

export interface SmtpTransportConfig {
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export interface SmtpMessage {
  to: string;
  subject: string;
  html: string;
  /** Envelope/header sender address. */
  from: string;
  /** Display name for the From header (optional). */
  fromName?: string;
}

export async function sendSmtpMessage(
  config: SmtpTransportConfig,
  message: SmtpMessage,
): Promise<{ success: boolean; error?: string }> {
  if (isPrivateHostname(config.host)) {
    return {
      success: false,
      error: "SMTP error: private/internal hosts are not allowed",
    };
  }
  const from = (message.from || "noreply@example.com").trim();
  const to = message.to.trim();
  if (HEADER_INJECTION_RE.test(from) || HEADER_INJECTION_RE.test(to)) {
    return {
      success: false,
      error: "SMTP error: invalid envelope address",
    };
  }
  const fromName = (message.fromName || "eNotify").replace(/[\r\n<>"]/g, "");
  const isImplicitTls = config.port === 465;

  const socket: any = connect({ hostname: config.host, port: config.port }, {
    secureTransport: isImplicitTls ? "on" : "starttls",
  } as any);
  const session = new SmtpSession(socket);

  try {
    await session.expect(220);
    await session.cmd("EHLO enotify");
    await session.expect(250);

    if (!isImplicitTls) {
      const upgraded = await session.tryStartTls();
      if (!upgraded && config.username && config.password) {
        throw new Error(
          "Server does not support STARTTLS; refusing to send credentials in plaintext",
        );
      }
    }

    if (config.username && config.password) {
      await session.authLogin(config.username, config.password);
    }

    await session.sendMessage(
      from,
      fromName,
      to,
      message.subject,
      message.html,
    );
    await session.quit();

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: `SMTP error: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    await session.close();
  }
}

export class SmtpSession {
  private buf = "";
  private readonly dec = new TextDecoder();
  private socket: any;
  private reader: ReadableStreamDefaultReader<any>;
  private writer: WritableStreamDefaultWriter<any>;

  constructor(socket: any) {
    this.socket = socket;
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  async tryStartTls(): Promise<boolean> {
    await this.cmd("STARTTLS");
    const resp = await this.readResponse();
    if (resp.code !== 220) return false;

    this.reader.releaseLock();
    this.writer.releaseLock();

    const tls = this.socket.startTls();
    this.socket = tls;
    this.reader = tls.readable.getReader();
    this.writer = tls.writable.getWriter();
    this.buf = "";

    await this.cmd("EHLO enotify");
    await this.expect(250);
    return true;
  }

  async authLogin(user: string, pass: string): Promise<void> {
    await this.cmd("AUTH LOGIN");
    await this.expect(334);
    await this.cmd(encodeUtf8Base64(user));
    await this.expect(334);
    await this.cmd(encodeUtf8Base64(pass));
    await this.expect(235);
  }

  async close(): Promise<void> {
    await this.socket?.close?.().catch(() => {});
  }

  async sendMessage(
    from: string,
    fromName: string,
    to: string,
    subject: string,
    html: string,
  ): Promise<void> {
    await this.cmd(`MAIL FROM:<${from}>`);
    await this.expect(250);
    await this.cmd(`RCPT TO:<${to}>`);
    await this.expect(250);
    await this.cmd("DATA");
    await this.expect(354);

    const date = new Date().toUTCString();
    const msgId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@enotify>`;
    const b64Body = wrapBase64(encodeUtf8Base64(html));
    const encodedSubject = `=?UTF-8?B?${encodeUtf8Base64(subject)}?=`;

    const encodedFromName = /^[\x20-\x7e]*$/.test(fromName)
      ? fromName
      : `=?UTF-8?B?${encodeUtf8Base64(fromName)}?=`;

    const message =
      `From: ${encodedFromName} <${from}>\r\n` +
      `To: ${to}\r\n` +
      `Subject: ${encodedSubject}\r\n` +
      `Date: ${date}\r\n` +
      `Message-ID: ${msgId}\r\n` +
      `MIME-Version: 1.0\r\n` +
      `Content-Type: text/html; charset=UTF-8\r\n` +
      `Content-Transfer-Encoding: base64\r\n` +
      `\r\n` +
      `${b64Body}\r\n` +
      `.\r\n`;

    await this.writer.write(new TextEncoder().encode(message));
    await this.expect(250);
  }

  async quit(): Promise<void> {
    await this.cmd("QUIT").catch(() => {});
  }

  async cmd(text: string): Promise<void> {
    await this.writer.write(new TextEncoder().encode(text + "\r\n"));
  }

  async expect(code: number): Promise<void> {
    const resp = await this.readResponse();
    if (resp.code !== code) {
      throw new Error(
        `SMTP: expected ${code}, got ${resp.code} — ${resp.message}`,
      );
    }
  }

  async readResponse(): Promise<{ code: number; message: string }> {
    const lines: string[] = [];
    let totalBytes = 0;
    for (;;) {
      while (!this.buf.includes("\r\n")) {
        const { value, done } = await this.reader.read();
        if (done) throw new Error("SMTP: connection closed unexpectedly");
        totalBytes += value?.byteLength ?? 0;
        if (
          totalBytes > MAX_RESPONSE_BYTES ||
          this.buf.length > MAX_RESPONSE_BYTES
        ) {
          throw new Error("SMTP: response exceeded maximum allowed size");
        }
        this.buf += this.dec.decode(value);
      }

      const eol = this.buf.indexOf("\r\n");
      const line = this.buf.slice(0, eol);
      this.buf = this.buf.slice(eol + 2);
      lines.push(line);

      // RFC 5321: last line has space at position 3; continuation lines have '-'
      if (line.length <= 3 || line[3] === " ") {
        const code = Number.parseInt(line.slice(0, 3), 10);
        if (Number.isNaN(code))
          throw new Error(`SMTP: invalid response line: ${line.slice(0, 120)}`);
        const msg = lines
          .map((l) => l.slice(4))
          .join("\n")
          .slice(0, 200);
        return { code, message: msg };
      }
    }
  }
}

export function encodeUtf8Base64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function wrapBase64(b64: string): string {
  return b64.match(/.{1,76}/g)?.join("\r\n") ?? b64;
}
