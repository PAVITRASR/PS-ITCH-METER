/**
 * Shared server-side Groq JSON completion client with bounded 429 retry-after
 * backoff and single fallback to a smaller model bucket.
 */

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
export const PRIMARY_GROQ_MODEL = "openai/gpt-oss-120b";
export const FALLBACK_GROQ_MODEL = "openai/gpt-oss-20b";
export const DEFAULT_GROQ_RETRY_WAIT_MS = 1500;
export const MAX_GROQ_RETRY_WAIT_MS = 4000;

class NonRetryableGroqError extends Error {}

const groqFallbackNoteRegistry = new WeakMap<object, string>();

export function getGroqFallbackNote(target: object): string | null {
  return groqFallbackNoteRegistry.get(target) ?? null;
}

export function parseGroqRetryAfterMs(headerValue: string | null): number {
  if (!headerValue) return DEFAULT_GROQ_RETRY_WAIT_MS;
  const trimmed = headerValue.trim();
  if (!trimmed) return DEFAULT_GROQ_RETRY_WAIT_MS;

  const secs = Number.parseFloat(trimmed);
  if (!Number.isFinite(secs) || secs <= 0) {
    return DEFAULT_GROQ_RETRY_WAIT_MS;
  }

  return Math.min(MAX_GROQ_RETRY_WAIT_MS, Math.ceil(secs * 1000));
}

export type GroqCallOptions = {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  onFallback?: (note: string) => void;
};

type GroqAttemptResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      status: number;
      retryAfter: string | null;
      message: string;
    };

async function sendGroqRequest<T>(
  model: string,
  prompt: string,
  apiKey: string,
  options?: GroqCallOptions
): Promise<GroqAttemptResult<T>> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options?.timeoutMs ?? 40000
  );

  try {
    const resp = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: options?.temperature ?? 0.15,
        max_tokens: options?.maxTokens ?? 3200,
        response_format: { type: "json_object" },
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      await resp.text().catch(() => "");
      return {
        ok: false,
        status: resp.status,
        retryAfter: resp.headers.get("retry-after"),
        message: `Groq API error (${resp.status}): ${resp.statusText || "Request failed"}`,
      };
    }

    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("Groq API returned an empty completion.");
    }

    const cleaned = content
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/```$/i, "")
      .trim();

    return { ok: true, value: JSON.parse(cleaned) as T };
  } finally {
    clearTimeout(timeout);
  }
}

export async function callGroqJson<T>(
  prompt: string,
  options?: GroqCallOptions
): Promise<T> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new NonRetryableGroqError(
      "Server configuration error: GROQ_API_KEY is not set."
    );
  }

  const sleep =
    options?.sleepFn ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let attempt: GroqAttemptResult<T>;
  try {
    attempt = await sendGroqRequest<T>(
      PRIMARY_GROQ_MODEL,
      prompt,
      apiKey,
      options
    );
  } catch (err) {
    if (err instanceof NonRetryableGroqError) {
      throw err;
    }
    await sleep(1000);
    const retryAfterNet = await sendGroqRequest<T>(
      PRIMARY_GROQ_MODEL,
      prompt,
      apiKey,
      options
    );
    if (!retryAfterNet.ok) {
      throw new Error(retryAfterNet.message);
    }
    return retryAfterNet.value;
  }

  if (attempt.ok) {
    return attempt.value;
  }

  // Never retry non-429 client errors (400, 401, 403, etc.)
  if (attempt.status >= 400 && attempt.status < 500 && attempt.status !== 429) {
    throw new NonRetryableGroqError(attempt.message);
  }

  if (attempt.status === 429) {
    const waitMs = parseGroqRetryAfterMs(attempt.retryAfter);
    await sleep(waitMs);

    const primaryRetry = await sendGroqRequest<T>(
      PRIMARY_GROQ_MODEL,
      prompt,
      apiKey,
      options
    );
    if (primaryRetry.ok) {
      return primaryRetry.value;
    }

    if (
      primaryRetry.status >= 400 &&
      primaryRetry.status < 500 &&
      primaryRetry.status !== 429
    ) {
      throw new NonRetryableGroqError(primaryRetry.message);
    }

    if (primaryRetry.status === 429) {
      const fallbackNote = `Groq primary model (${PRIMARY_GROQ_MODEL}) returned persistent HTTP 429; fell back to ${FALLBACK_GROQ_MODEL}.`;
      console.warn(fallbackNote);
      options?.onFallback?.(fallbackNote);

      const fallbackAttempt = await sendGroqRequest<T>(
        FALLBACK_GROQ_MODEL,
        prompt,
        apiKey,
        options
      );
      if (fallbackAttempt.ok) {
        if (
          fallbackAttempt.value !== null &&
          typeof fallbackAttempt.value === "object"
        ) {
          groqFallbackNoteRegistry.set(
            fallbackAttempt.value as object,
            fallbackNote
          );
        }
        return fallbackAttempt.value;
      }

      if (
        fallbackAttempt.status >= 400 &&
        fallbackAttempt.status < 500 &&
        fallbackAttempt.status !== 429
      ) {
        throw new NonRetryableGroqError(fallbackAttempt.message);
      }
      throw new Error(fallbackAttempt.message);
    }

    throw new Error(primaryRetry.message);
  }

  // Transient 5xx: single retry on primary model
  if (attempt.status >= 500) {
    await sleep(1000);
    const retry5xx = await sendGroqRequest<T>(
      PRIMARY_GROQ_MODEL,
      prompt,
      apiKey,
      options
    );
    if (retry5xx.ok) {
      return retry5xx.value;
    }
    throw new Error(retry5xx.message);
  }

  throw new Error(attempt.message);
}
