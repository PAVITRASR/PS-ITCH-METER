import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const DEFAULT_RPC_TIMEOUT_MS = 5000;

let cachedServerClient: { cacheKey: string; client: SupabaseClient } | null =
  null;

function assertServerOnly() {
  if (typeof window !== "undefined") {
    throw new Error("supabaseServer must only be used in server-side code.");
  }
}

function createTimedFetch(timeoutMs: number): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    if (init?.signal) {
      if (init.signal.aborted) {
        controller.abort();
      } else {
        init.signal.addEventListener("abort", () => controller.abort(), {
          once: true,
        });
      }
    }

    try {
      return await fetch(input, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
}

export type ServerSupabaseResult =
  | { client: SupabaseClient; error: null }
  | { client: null; error: string };

/**
 * Returns a server-only Supabase client authenticated with SUPABASE_SERVICE_ROLE_KEY.
 * Never imports or falls back to SUPABASE_ANON_KEY, and enforces a bounded request timeout.
 */
export function getServerSupabaseClient(
  timeoutMs = DEFAULT_RPC_TIMEOUT_MS
): ServerSupabaseResult {
  assertServerOnly();

  const url =
    process.env.SUPABASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    return {
      client: null,
      error: "Missing server-side Supabase configuration.",
    };
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return {
        client: null,
        error: "Invalid server-side Supabase URL.",
      };
    }
  } catch {
    return {
      client: null,
      error: "Invalid server-side Supabase URL.",
    };
  }

  const cacheKey = `${url}::${serviceRoleKey}::${timeoutMs}`;
  if (cachedServerClient && cachedServerClient.cacheKey === cacheKey) {
    return { client: cachedServerClient.client, error: null };
  }

  const client = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      fetch: createTimedFetch(timeoutMs),
    },
  });

  cachedServerClient = { cacheKey, client };
  return { client, error: null };
}
