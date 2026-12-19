/**
 * Shared server-side Groq JSON completion client with timeout and error checking.
 */

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

class NonRetryableGroqError extends Error {}

export async function callGroqJson<T>(
  prompt: string,
  options?: {
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  }
): Promise<T> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new NonRetryableGroqError(
      "Server configuration error: GROQ_API_KEY is not set."
    );
  }

  const maxAttempts = 2;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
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
          model: DEFAULT_GROQ_MODEL,
          messages: [{ role: "user", content: prompt }],
          temperature: options?.temperature ?? 0.15,
          max_tokens: options?.maxTokens ?? 3200,
          response_format: { type: "json_object" },
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        await resp.text().catch(() => "");
        const message = `Groq API error (${resp.status}): ${resp.statusText || "Request failed"}`;
        if ((resp.status === 429 || resp.status >= 500) && attempt < maxAttempts) {
          lastError = new Error(message);
          const retryAfterSec = Number.parseFloat(resp.headers.get("retry-after") ?? "");
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(12000, Math.ceil(retryAfterSec * 1000))
              : 4000;
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          throw new NonRetryableGroqError(message);
        }
        throw new Error(message);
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

      return JSON.parse(cleaned) as T;
    } catch (err) {
      if (err instanceof NonRetryableGroqError) {
        throw err;
      }
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Groq request failed.");
}
