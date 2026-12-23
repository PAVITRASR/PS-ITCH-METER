/**
 * Shared HTTP and text-normalization helpers for source adapters.
 */

import type { RawCandidate } from "../types";

export const DEFAULT_FETCH_TIMEOUT_MS = 15000;

export type AdapterExecutionResult = {
  candidates: RawCandidate[];
  executed_queries: string[];
  partial_errors: string[];
};

export class AdapterExecutionError extends Error {
  readonly executed_queries: string[];

  constructor(message: string, executedQueries: string[]) {
    super(message);
    this.name = "AdapterExecutionError";
    this.executed_queries = [...executedQueries];
  }
}

const partialFailuresRegistry = new WeakMap<object, string[]>();

export function recordPartialFailures(target: object, errors: string[]): void {
  if (errors.length > 0) {
    partialFailuresRegistry.set(target, [...errors]);
  }
}

export function getPartialFailures(target: object): string[] {
  return partialFailuresRegistry.get(target) ?? [];
}

export async function settleQueryTasks<T>(
  tasks: Array<() => Promise<T>>,
  sourceLabel: string,
  executedQueries?: string[]
): Promise<{ results: T[]; errors: string[] }> {
  if (tasks.length === 0) {
    return { results: [], errors: [] };
  }

  const settled = await Promise.allSettled(tasks.map((run) => run()));
  const results: T[] = [];
  const errors: string[] = [];

  for (const entry of settled) {
    if (entry.status === "fulfilled") {
      results.push(entry.value);
    } else {
      errors.push(
        entry.reason instanceof Error
          ? entry.reason.message
          : String(entry.reason ?? `${sourceLabel} request failed`)
      );
    }
  }

  if (results.length === 0 && errors.length > 0) {
    const message = `${sourceLabel} failed (${errors[0]})`;
    if (executedQueries) {
      throw new AdapterExecutionError(message, executedQueries);
    }
    throw new Error(message);
  }

  return { results, errors };
}

export async function runSingleQueryWithTelemetry(
  queries: string[],
  runner: (query: string) => Promise<RawCandidate[]>
): Promise<AdapterExecutionResult> {
  const query = queries[0];
  if (!query) {
    return { candidates: [], executed_queries: [], partial_errors: [] };
  }

  try {
    const candidates = await runner(query);
    return { candidates, executed_queries: [query], partial_errors: [] };
  } catch (err) {
    throw new AdapterExecutionError(
      err instanceof Error ? err.message : "Adapter request failed",
      [query]
    );
  }
}

export async function fetchJsonWithTimeout<T>(
  url: string,
  options?: {
    method?: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: options?.method ?? "GET",
      headers: {
        "User-Agent": "PS-Itch-Meter/1.0 (+https://github.com/PAVITRASR/PS-ITCH-METER)",
        ...options?.headers,
      },
      ...(options?.body !== undefined ? { body: options.body } : {}),
      signal: controller.signal,
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
    }

    return (await resp.json()) as T;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

/**
 * Decodes common named and numeric HTML entities in candidate titles/snippets.
 */
export function decodeHtmlEntities(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : _m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : _m;
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => {
      return NAMED_HTML_ENTITIES[name.toLowerCase()] ?? match;
    });
}

export function stripHtml(input: string | null | undefined): string {
  if (!input) return "";
  return decodeHtmlEntities(input.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function truncateExcerpt(text: string, maxLen = 420): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function toIsoDateOrNull(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date =
    typeof value === "number"
      ? new Date(value > 1e12 ? value : value * 1000)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

const DOI_RESOLVER_HOSTS = new Set([
  "doi.org",
  "www.doi.org",
  "dx.doi.org",
  "www.dx.doi.org",
]);

const DOI_BODY_PATTERN = /^10\.\d{4,9}\/[^\s?#]+$/;

/**
 * Normalizes DOI strings and doi.org/dx.doi.org URLs into canonical lowercase "10.xxxx/..." form.
 */
export function normalizeDoi(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      if (!DOI_RESOLVER_HOSTS.has(parsed.hostname.toLowerCase())) {
        return null;
      }
      candidate = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
    } catch {
      return null;
    }
  } else {
    candidate = candidate.replace(/^doi:\s*/i, "").trim();
  }

  candidate = candidate.replace(/\/+$/, "").replace(/[.,;]+$/, "").toLowerCase();
  return DOI_BODY_PATTERN.test(candidate) ? candidate : null;
}

export function extractOpenAlexShortId(rawId: string | null | undefined): string | null {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/openalex\.org\/(W\d+)/i);
  if (match) return match[1].toUpperCase();
  if (/^W\d+$/i.test(trimmed)) return trimmed.toUpperCase();
  return trimmed;
}

/**
 * Compacts verbose natural-language expansion queries into core keywords
 * so strict keyword-AND search backends do not collapse to zero hits.
 */
export function compactKeywordQuery(
  rawQuery: string,
  fillerWords: Set<string>,
  maxWords = 3
): string {
  const words = rawQuery
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length <= maxWords) {
    const filtered = words.filter((w) => !fillerWords.has(w.toLowerCase()));
    return (filtered.length >= 2 ? filtered : words).join(" ");
  }

  const core = words.filter((w) => !fillerWords.has(w.toLowerCase()));
  const selected = (core.length >= 2 ? core : words).slice(0, maxWords);
  return selected.join(" ");
}

/**
 * Compacts and case-insensitively deduplicates queries up to maxQueries.
 */
export function dedupeCompactedQueries(
  queries: string[],
  compactFn: (raw: string) => string,
  maxQueries = 2
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const raw of queries) {
    const q = compactFn(raw);
    if (!q) continue;
    const key = q.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(q);
    if (out.length >= maxQueries) break;
  }

  return out;
}
