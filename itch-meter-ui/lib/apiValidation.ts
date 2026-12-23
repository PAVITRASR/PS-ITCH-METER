export const MIN_STATEMENT_LENGTH = 10;
export const MAX_STATEMENT_LENGTH = 2000;
export const MAX_GAP_EXPLANATION_LENGTH = 1500;
export const MAX_CONTEXT_FIELD_LENGTH = 800;
export const MAX_API_BODY_BYTES = 16 * 1024;

export type BoundedJsonResult =
  | { ok: true; body: unknown }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Reads and parses a JSON request body while enforcing a hard byte ceiling
 * before full buffering/JSON.parse to mitigate oversized payload abuse.
 */
export async function parseBoundedJsonBody(
  req: Request,
  maxBytes = MAX_API_BODY_BYTES
): Promise<BoundedJsonResult> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader.trim(), 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Request body exceeds maximum allowed size (${maxBytes} bytes).`,
      };
    }
  }

  let rawText = "";
  if (req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return {
              ok: false,
              status: 413,
              error: `Request body exceeds maximum allowed size (${maxBytes} bytes).`,
            };
          }
          rawText += decoder.decode(value, { stream: true });
        }
      }
      rawText += decoder.decode();
    } catch {
      return { ok: false, status: 400, error: "Could not read request body." };
    }
  } else {
    rawText = await req.text().catch(() => "");
    if (new TextEncoder().encode(rawText).byteLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Request body exceeds maximum allowed size (${maxBytes} bytes).`,
      };
    }
  }

  if (!rawText.trim()) {
    return { ok: false, status: 400, error: "Request body must be a JSON object." };
  }

  try {
    return { ok: true, body: JSON.parse(rawText) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON request body." };
  }
}

export type ValidatedAnalyzeInput =
  | { ok: true; statement: string }
  | { ok: false; error: string };

export type ValidatedBusinessIdeasInput =
  | {
      ok: true;
      statement: string;
      gap_explanation: string;
      existing_solutions: string;
      affected_users: string;
      demand_validated: boolean;
    }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateOptionalText(
  value: unknown,
  fieldName: string,
  maxLength: number
): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    return { ok: true, value: "" };
  }
  if (typeof value !== "string") {
    return { ok: false, error: `Field "${fieldName}" must be a string.` };
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: `Field "${fieldName}" must be at most ${maxLength} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateAnalyzeBody(body: unknown): ValidatedAnalyzeInput {
  if (!isPlainObject(body)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  if (typeof body.statement !== "string") {
    return {
      ok: false,
      error: "Please provide a problem statement string (at least 10 characters).",
    };
  }

  const trimmed = body.statement.trim();
  if (trimmed.length < MIN_STATEMENT_LENGTH) {
    return {
      ok: false,
      error: `Please provide a longer problem statement (at least ${MIN_STATEMENT_LENGTH} characters).`,
    };
  }

  if (trimmed.length > MAX_STATEMENT_LENGTH) {
    return {
      ok: false,
      error: `Problem statement must be at most ${MAX_STATEMENT_LENGTH} characters.`,
    };
  }

  return { ok: true, statement: trimmed };
}

export function validateBusinessIdeasBody(
  body: unknown
): ValidatedBusinessIdeasInput {
  if (!isPlainObject(body)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const stmtCheck = validateAnalyzeBody(body);
  if (!stmtCheck.ok) {
    return { ok: false, error: stmtCheck.error };
  }

  const gapCheck = validateOptionalText(
    body.gap_explanation,
    "gap_explanation",
    MAX_GAP_EXPLANATION_LENGTH
  );
  if (!gapCheck.ok) return { ok: false, error: gapCheck.error };

  const solutionsCheck = validateOptionalText(
    body.existing_solutions,
    "existing_solutions",
    MAX_CONTEXT_FIELD_LENGTH
  );
  if (!solutionsCheck.ok) return { ok: false, error: solutionsCheck.error };

  const usersCheck = validateOptionalText(
    body.affected_users,
    "affected_users",
    MAX_CONTEXT_FIELD_LENGTH
  );
  if (!usersCheck.ok) return { ok: false, error: usersCheck.error };

  if (
    body.demand_validated !== undefined &&
    typeof body.demand_validated !== "boolean"
  ) {
    return {
      ok: false,
      error: 'Field "demand_validated" must be a boolean when provided.',
    };
  }

  return {
    ok: true,
    statement: stmtCheck.statement,
    gap_explanation: gapCheck.value,
    existing_solutions: solutionsCheck.value,
    affected_users: usersCheck.value,
    demand_validated: body.demand_validated === true,
  };
}

/**
 * Maps internal/upstream failures to safe, sanitized HTTP status codes and user-facing messages
 * without exposing API keys, headers, or raw upstream response bodies.
 */
export function mapUpstreamErrorToHttp(
  err: unknown,
  fallbackMessage: string
): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const name = err instanceof Error ? err.name : "";

  if (name === "AbortError" || /\b(abort(ed)?|timed?\s*out)\b/i.test(msg)) {
    return {
      status: 504,
      message: "Upstream service timed out. Please try again.",
    };
  }

  if (/Groq API error \(429\)/i.test(msg)) {
    return {
      status: 429,
      message: "Analysis service rate limit reached. Please wait a moment and try again.",
    };
  }

  if (
    /GROQ_API_KEY is not set/i.test(msg) ||
    /Groq API error \((401|403)\)/i.test(msg)
  ) {
    return {
      status: 503,
      message: "Analysis service is temporarily unavailable.",
    };
  }

  if (/Groq API error \(5\d\d\)/i.test(msg)) {
    return {
      status: 502,
      message: "Upstream AI service returned a temporary error. Please try again.",
    };
  }

  if (err instanceof SyntaxError) {
    return {
      status: 502,
      message: "Upstream AI service returned malformed data. Please try again.",
    };
  }

  return { status: 500, message: fallbackMessage };
}
