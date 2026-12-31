export function isPrivateHostname(rawHost: string): boolean {
  const hostname = rawHost
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (!hostname) return true;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (hostname.endsWith(".local") || hostname.endsWith(".internal"))
    return true;

  if (hostname.includes(":")) {
    if (hostname === "::" || hostname === "::1") return true;
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    if (/^f[cd][0-9a-f]{2}:/.test(hostname)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(hostname)) return true;
    if (/^ff[0-9a-f]{2}:/.test(hostname)) return true;
    // Discard-only (100::/64), NAT64 (64:ff9b::/96, 64:ff9b:1::/48), 6to4 (2002::/16), Teredo (2001:0::/32)
    if (/^0*100::/.test(hostname)) return true;
    if (/^0*64:ff9b:/.test(hostname)) return true;
    if (/^2002:/.test(hostname)) return true;
    if (/^2001:0{0,4}:/.test(hostname)) return true;
    // IPv4-mapped (::ffff:a.b.c.d / ::ffff:xxxx:xxxx), SIIT (::ffff:0:...), IPv4-compatible (::a.b.c.d / ::xxxx:xxxx)
    const mapped = hostname.match(/^::(?:ffff:(?:0:)?)?(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateHostname(mapped[1]);
    if (/^::(?:ffff:(?:0:)?)?[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(hostname))
      return true;
    return false;
  }

  const parts = hostname.split(".");
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    const [a, b, c] = parts.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  // Numeric shorthand such as "2130706433" or "0x7f000001"
  if (/^(0x[0-9a-f]+|\d+)$/.test(hostname)) return true;

  return false;
}

export function validateOutboundUrl(
  raw: string,
  opts: { allowPrivate?: boolean } = {},
): { url?: URL; error?: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { error: "Invalid URL" };
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return { error: "Only HTTP(S) URLs are allowed" };
  }
  if (!opts.allowPrivate && isPrivateHostname(parsed.hostname)) {
    return { error: "URL must not point to private/internal addresses" };
  }
  return { url: parsed };
}

export async function safeErrorText(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  return text.slice(0, 200);
}
