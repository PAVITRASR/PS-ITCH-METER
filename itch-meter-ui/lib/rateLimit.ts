import { createHmac } from "node:crypto";
import { getServerSupabaseClient } from "./supabaseServer";

export type RateLimitScope = "analyze" | "business-ideas";

export type RateLimitConfig = {
  ipLimit: number;
  globalLimit: number;
  windowSeconds: number;
};

export type RpcConsumeResult = {
  allowed: boolean;
  current_count: number;
  remaining: number;
  retry_after_seconds: number;
  reset_at: string;
};

export type RateLimitDecision =
  | {
      allowed: true;
      headers: Record<string, string>;
    }
  | {
      allowed: false;
      status: 429 | 503;
      error: string;
      headers: Record<string, string>;
    };

export type RateLimitRpcRunner = (params: {
  bucketKey: string;
  limit: number;
  windowSeconds: number;
}) => Promise<{ data: RpcConsumeResult | null; error: string | null }>;

function assertServerOnly() {
  if (typeof window !== "undefined") {
    throw new Error("rateLimit must only be used in server-side code.");
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

export function getRateLimitConfig(scope: RateLimitScope): RateLimitConfig {
  const windowSeconds = parsePositiveInt(
    process.env.RATE_LIMIT_WINDOW_SECONDS,
    60
  );

  if (scope === "analyze") {
    return {
      ipLimit: parsePositiveInt(process.env.RATE_LIMIT_ANALYZE_PER_IP, 5),
      globalLimit: parsePositiveInt(process.env.RATE_LIMIT_ANALYZE_GLOBAL, 30),
      windowSeconds,
    };
  }

  return {
    ipLimit: parsePositiveInt(process.env.RATE_LIMIT_BUSINESS_IDEAS_PER_IP, 10),
    globalLimit: parsePositiveInt(
      process.env.RATE_LIMIT_BUSINESS_IDEAS_GLOBAL,
      60
    ),
    windowSeconds,
  };
}

/**
 * Extracts client IP from Vercel-populated proxy headers first (`x-vercel-forwarded-for`),
 * falling back to `x-real-ip` and `x-forwarded-for` for local dev / generic proxies.
 * Note: outside trusted reverse proxies (e.g., direct Node without Vercel), `x-forwarded-for`
 * index 0 is client-controlled; deploy behind a trusted edge proxy that overwrites it.
 */
export function extractClientIp(headers: Headers): string {
  const vercelForwarded = headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const first = vercelForwarded.split(",")[0]?.trim();
    if (first) return normalizeIp(first);
  }

  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return normalizeIp(realIp);

  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return normalizeIp(first);
  }

  return "unknown";
}

function normalizeIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  // Strip port suffix from IPv4:port if present
  const ipv4Port = trimmed.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4Port) return ipv4Port[1];
  return trimmed.slice(0, 64) || "unknown";
}

/**
 * Produces a fixed-length keyed HMAC-SHA256 digest of the client IP so
 * plaintext IP addresses are never stored in Supabase.
 */
export function hashClientIp(ip: string): string {
  const hmacKey =
    process.env.RATE_LIMIT_SALT?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    "ps-itch-meter-rate-limit";
  return createHmac("sha256", hmacKey).update(ip).digest("hex").slice(0, 32);
}

async function defaultRpcRunner(params: {
  bucketKey: string;
  limit: number;
  windowSeconds: number;
}): Promise<{ data: RpcConsumeResult | null; error: string | null }> {
  const { client, error: configError } = getServerSupabaseClient();
  if (!client || configError) {
    return {
      data: null,
      error: configError ?? "Server-side Supabase client unavailable.",
    };
  }

  try {
    const { data, error } = await client.rpc("consume_rate_limit", {
      p_bucket_key: params.bucketKey,
      p_limit: params.limit,
      p_window_seconds: params.windowSeconds,
    });

    if (error) {
      return { data: null, error: error.message || "RPC failure" };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (
      !row ||
      typeof row.allowed !== "boolean" ||
      typeof row.remaining !== "number" ||
      typeof row.retry_after_seconds !== "number" ||
      typeof row.reset_at !== "string" ||
      row.reset_at.trim().length === 0
    ) {
      return { data: null, error: "Invalid rate-limit RPC payload" };
    }

    return { data: row as RpcConsumeResult, error: null };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : "Rate-limit RPC failed",
    };
  }
}

function buildRateLimitHeaders(
  limit: number,
  row: RpcConsumeResult,
  includeRetryAfter: boolean
): Record<string, string> {
  const resetMs = Date.parse(row.reset_at);
  const resetEpochSec = Number.isNaN(resetMs)
    ? Math.floor(Date.now() / 1000) + Math.max(1, row.retry_after_seconds)
    : Math.ceil(resetMs / 1000);

  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(limit),
    "X-RateLimit-Remaining": String(Math.max(0, row.remaining)),
    "X-RateLimit-Reset": String(resetEpochSec),
  };

  if (includeRetryAfter) {
    headers["Retry-After"] = String(Math.max(1, row.retry_after_seconds));
  }

  return headers;
}

function sanitizeLogMessage(raw: string | null | undefined): string {
  if (!raw) return "Unknown rate-limit error";
  return raw
    .replace(/https?:\/\/[^\s)]+/gi, "[url]")
    .replace(/(key|token|secret|bearer)\s*[=:]\s*\S+/gi, "[redacted]")
    .slice(0, 140);
}

/**
 * Enforces both per-IP and global endpoint rate limits atomically via Supabase RPC.
 * Fails closed with HTTP 503 if credentials are missing or the RPC fails/times out.
 */
export async function enforceRateLimit(
  req: Request,
  scope: RateLimitScope,
  options?: {
    rpcRunner?: RateLimitRpcRunner;
    config?: RateLimitConfig;
  }
): Promise<RateLimitDecision> {
  assertServerOnly();

  const cfg = options?.config ?? getRateLimitConfig(scope);
  const runRpc = options?.rpcRunner ?? defaultRpcRunner;

  const ip = extractClientIp(req.headers);
  const hashedIp = hashClientIp(ip);
  const ipBucketKey = `${scope}:ip:${hashedIp}`;
  const globalBucketKey = `${scope}:global`;

  // 1. Check per-IP bucket first so one abusive IP cannot exhaust the global quota
  const ipResult = await runRpc({
    bucketKey: ipBucketKey,
    limit: cfg.ipLimit,
    windowSeconds: cfg.windowSeconds,
  });

  if (ipResult.error || !ipResult.data) {
    console.error(
      `Rate-limit service failure (${scope}):`,
      sanitizeLogMessage(ipResult.error)
    );
    return {
      allowed: false,
      status: 503,
      error: "Rate limiting service is temporarily unavailable. Please try again later.",
      headers: {},
    };
  }

  if (!ipResult.data.allowed) {
    return {
      allowed: false,
      status: 429,
      error: "Too many requests from your network. Please wait before trying again.",
      headers: buildRateLimitHeaders(cfg.ipLimit, ipResult.data, true),
    };
  }

  // 2. Check global endpoint safety cap
  const globalResult = await runRpc({
    bucketKey: globalBucketKey,
    limit: cfg.globalLimit,
    windowSeconds: cfg.windowSeconds,
  });

  if (globalResult.error || !globalResult.data) {
    console.error(
      `Global rate-limit service failure (${scope}):`,
      sanitizeLogMessage(globalResult.error)
    );
    return {
      allowed: false,
      status: 503,
      error: "Rate limiting service is temporarily unavailable. Please try again later.",
      headers: {},
    };
  }

  if (!globalResult.data.allowed) {
    return {
      allowed: false,
      status: 429,
      error: "The analysis service is currently busy. Please wait before trying again.",
      headers: buildRateLimitHeaders(cfg.globalLimit, globalResult.data, true),
    };
  }

  const effectiveRow: RpcConsumeResult = {
    ...ipResult.data,
    remaining: Math.min(ipResult.data.remaining, globalResult.data.remaining),
  };

  return {
    allowed: true,
    headers: buildRateLimitHeaders(cfg.ipLimit, effectiveRow, false),
  };
}
