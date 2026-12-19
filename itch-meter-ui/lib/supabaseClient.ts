import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type PublicSupabaseConfig =
  | { ok: true; url: string; anonKey: string }
  | { ok: false; error: string };

/**
 * Validates browser-safe NEXT_PUBLIC_SUPABASE_* configuration without throwing
 * at module load time, so callers can render a controlled error state.
 */
export function validatePublicSupabaseEnv(
  url = process.env.NEXT_PUBLIC_SUPABASE_URL,
  anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
): PublicSupabaseConfig {
  const trimmedUrl = url?.trim();
  const trimmedKey = anonKey?.trim();

  if (!trimmedUrl || !trimmedKey) {
    const missing = [
      !trimmedUrl && "NEXT_PUBLIC_SUPABASE_URL",
      !trimmedKey && "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    ]
      .filter(Boolean)
      .join(", ");

    return {
      ok: false,
      error: `Missing required public Supabase environment variable(s): ${missing}. Check itch-meter-ui/.env.local or your deployment environment.`,
    };
  }

  try {
    const parsed = new URL(trimmedUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return {
        ok: false,
        error: "Invalid NEXT_PUBLIC_SUPABASE_URL: expected a valid http(s) URL.",
      };
    }
  } catch {
    return {
      ok: false,
      error: "Invalid NEXT_PUBLIC_SUPABASE_URL: expected a valid http(s) URL.",
    };
  }

  return { ok: true, url: trimmedUrl, anonKey: trimmedKey };
}

let cachedClient: SupabaseClient | null = null;

/**
 * Lazily initializes the browser-side public Supabase client using only
 * NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.
 */
export function getSupabaseClient(): {
  client: SupabaseClient | null;
  error: string | null;
} {
  if (cachedClient) {
    return { client: cachedClient, error: null };
  }

  const config = validatePublicSupabaseEnv();
  if (config.ok === false) {
    return { client: null, error: config.error };
  }

  cachedClient = createClient(config.url, config.anonKey);
  return { client: cachedClient, error: null };
}

export type ProblemStatement = {
  id: string;
  domain: string;
  title: string;
  summary: string;
  gap: string | null;
  existing_solutions: string | null;
  affected_users: string | null;
  scope_estimate: string | null;
  itch_score: number | null;
  confidence: string | null;
  source_post_ids: string[] | null;
  created_at: string;
};

export type RawPost = {
  id: string;
  title: string;
  url: string;
  points: number;
  num_comments: number;
  source: string;
};
