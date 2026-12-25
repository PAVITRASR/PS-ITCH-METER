import type { RawCandidate, SourceDefinition } from "../types";
import {
  AdapterExecutionError,
  extractOpenAlexShortId,
  fetchJsonWithTimeout,
  normalizeDoi,
  recordPartialFailures,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const OPENALEX_URL = "https://api.openalex.org/works";

type OpenAlexWork = {
  id: string;
  title?: string;
  publication_date?: string;
  doi?: string | null;
  primary_location?: {
    landing_page_url?: string | null;
    source?: { display_name?: string | null } | null;
  } | null;
  abstract_inverted_index?: Record<string, number[]> | null;
};

function reconstructAbstract(
  inverted: Record<string, number[]> | null | undefined
): string {
  if (!inverted) return "";
  const words: string[] = [];
  for (const [token, positions] of Object.entries(inverted)) {
    for (const pos of positions) {
      words[pos] = token;
    }
  }
  return words.filter(Boolean).join(" ");
}

export function buildOpenAlexUrl(query: string, apiKey?: string): string {
  const params = new URLSearchParams({
    search: query,
    "per-page": "6",
    select:
      "id,title,publication_date,doi,primary_location,abstract_inverted_index",
  });
  const resolvedKey =
    apiKey !== undefined ? apiKey.trim() : process.env.OPENALEX_API_KEY?.trim();
  if (resolvedKey) {
    params.set("api_key", resolvedKey);
  }
  return `${OPENALEX_URL}?${params}`;
}

async function fetchOpenAlexQuery(query: string): Promise<OpenAlexWork[]> {
  const url = buildOpenAlexUrl(query);
  const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(url);
  if (!data || typeof data !== "object" || !Array.isArray(data.results)) {
    throw new Error(
      "OpenAlex returned unexpected response shape (missing results array)"
    );
  }
  return data.results;
}

export async function executeOpenAlex(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  const primaryQuery = queries[0];
  if (!primaryQuery) {
    return { candidates: [], executed_queries: [], partial_errors: [] };
  }

  const hasApiKey = Boolean(process.env.OPENALEX_API_KEY?.trim());
  const seenIds = new Set<string>();
  const works: OpenAlexWork[] = [];
  const executedQueries: string[] = [primaryQuery];
  const partialErrors: string[] = [];

  let primaryWorks: OpenAlexWork[];
  try {
    primaryWorks = await fetchOpenAlexQuery(primaryQuery);
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : "OpenAlex primary query failed";
    const annotatedMsg =
      !hasApiKey && /\b429\b/.test(rawMsg)
        ? `${rawMsg} (OPENALEX_API_KEY is unset; configure OPENALEX_API_KEY to raise quota)`
        : rawMsg;
    throw new AdapterExecutionError(annotatedMsg, executedQueries);
  }

  for (const w of primaryWorks) {
    if (w.id && !seenIds.has(w.id)) {
      seenIds.add(w.id);
      works.push(w);
    }
  }

  // Only invoke the secondary query when primary results are sparse, conserving IP quota.
  // Preserve successful first-query works if the fallback query fails.
  if (works.length < 3 && queries[1]) {
    executedQueries.push(queries[1]);
    try {
      for (const w of await fetchOpenAlexQuery(queries[1])) {
        if (w.id && !seenIds.has(w.id)) {
          seenIds.add(w.id);
          works.push(w);
        }
      }
    } catch (err) {
      partialErrors.push(
        err instanceof Error ? err.message : "OpenAlex fallback query failed"
      );
    }
  }

  const candidates: RawCandidate[] = [];
  for (const work of works.slice(0, 6)) {
    if (!work.title) continue;
    const url =
      work.primary_location?.landing_page_url ?? work.doi ?? work.id;
    const abstract = reconstructAbstract(work.abstract_inverted_index);
    const venue = work.primary_location?.source?.display_name;
    const openAlexId = extractOpenAlexShortId(work.id);
    const normalizedDoi = normalizeDoi(work.doi);

    candidates.push({
      source_id: source.id,
      source_name: source.name,
      source_type: source.source_type,
      evidence_category: source.evidence_category,
      credibility: source.credibility,
      url,
      original_url: url,
      title: work.title.trim(),
      excerpt: abstract
        ? truncateExcerpt(abstract)
        : `Metadata-only scholarly record${venue ? ` (${venue})` : ""}. No abstract text indexed.`,
      excerpt_kind: abstract ? "abstract" : "metadata_only",
      content_limitation: abstract
        ? null
        : "Metadata-only record: OpenAlex work has no indexed abstract text.",
      published_at: toIsoDateOrNull(work.publication_date),
      metadata: {
        native_id: openAlexId,
        openalex_id: openAlexId,
        openalex_uri: work.id,
        doi: normalizedDoi,
        original_url: url,
      },
    });
  }

  return {
    candidates,
    executed_queries: executedQueries,
    partial_errors: partialErrors,
  };
}

export async function searchOpenAlex(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  const result = await executeOpenAlex(source, queries);
  recordPartialFailures(result.candidates, result.partial_errors);
  return result.candidates;
}
