/**
 * Validates external URLs for safe rendering in anchor tags.
 * Permits only http: and https: protocols and rejects embedded credentials.
 */
export function safeHttpUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function isPrivateOrReservedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this host")
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const nums = [m[1], m[2], m[3], m[4]].map((part) => Number.parseInt(part, 10));
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

function isDisallowedIpv6Host(host: string): boolean {
  const clean = host.toLowerCase();
  if (
    clean === "::" ||
    clean === "::1" ||
    clean === "0:0:0:0:0:0:0:0" ||
    clean === "0:0:0:0:0:0:0:1"
  ) {
    return true;
  }

  // IPv4-mapped IPv6 in either dotted (::ffff:127.0.0.1) or hex (::ffff:7f00:1) form
  const mappedDotted = clean.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (mappedDotted) {
    const octets = parseIpv4Octets(mappedDotted[1]);
    return octets ? isPrivateOrReservedIpv4(octets) : true;
  }
  const mappedHex = clean.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    return isPrivateOrReservedIpv4([
      (hi >> 8) & 0xff,
      hi & 0xff,
      (lo >> 8) & 0xff,
      lo & 0xff,
    ]);
  }

  // Unique local addresses (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
  if (/^f[cd][0-9a-f]{2}:/i.test(clean)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(clean)) return true;
  if (/^ff[0-9a-f]{2}:/i.test(clean)) return true;

  return false;
}

/**
 * Validates and canonicalizes a public web URL safe for server-assisted reading (e.g., Jina Reader).
 * Rejects credentials, non-standard ports, loopback/private/link-local/metadata IPs, and .local/.internal hosts.
 */
export function toSafePublicFetchUrl(rawUrl: string | null | undefined): string | null {
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return null;

  try {
    const parsed = new URL(safe);
    // Non-empty port means a non-default port (URL omits 80 on http and 443 on https)
    if (parsed.port !== "") {
      return null;
    }

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return null;

    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.endsWith(".arpa") ||
      host === "r.jina.ai" ||
      host.endsWith(".jina.ai")
    ) {
      return null;
    }

    if (host.includes(":")) {
      if (isDisallowedIpv6Host(host)) return null;
      return parsed.toString();
    }

    const ipv4 = parseIpv4Octets(host);
    if (ipv4) {
      if (isPrivateOrReservedIpv4(ipv4)) return null;
      return parsed.toString();
    }

    // Require a qualified public domain name (reject single-label internal hostnames like http://redis)
    if (!host.includes(".")) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export function isSafePublicFetchUrl(rawUrl: string | null | undefined): boolean {
  return toSafePublicFetchUrl(rawUrl) !== null;
}

/**
 * Returns a Google S2 favicon endpoint URL (sz=32) for a validated public HTTP(S) URL,
 * or null if the URL is invalid or lacks a public hostname.
 */
export function getFaviconUrl(rawUrl: string | null | undefined): string | null {
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return null;
  try {
    const host = new URL(safe).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || !host.includes(".")) {
      return null;
    }
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32`;
  } catch {
    return null;
  }
}

/**
 * Formats a safe HTTP(S) URL into a concise display hostname (e.g., "reddit.com")
 * suitable for compact domain link chips instead of full wrapped URLs.
 */
export function formatDisplayHost(rawUrl: string | null | undefined): string | null {
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return null;
  try {
    const host = new URL(safe).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return null;
    return host.replace(/^www\./, "");
  } catch {
    return null;
  }
}
