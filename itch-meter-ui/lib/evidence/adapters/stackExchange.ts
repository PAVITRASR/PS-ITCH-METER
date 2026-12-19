import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  recordPartialFailures,
  settleQueryTasks,
  stripHtml,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const SE_SEARCH_URL = "https://api.stackexchange.com/2.3/search/advanced";

type SEItem = {
  question_id: number;
  title: string;
  body?: string;
  link: string;
  score?: number;
  answer_count?: number;
  creation_date?: number;
  tags?: string[];
};

type SEResponse = {
  items?: SEItem[];
  error_id?: number;
  error_name?: string;
  error_message?: string;
};

export async function executeStackExchange(
  source: SourceDefinition,
  site: string,
  queries: string[]
): Promise<AdapterExecutionResult> {
  const candidates: RawCandidate[] = [];
  const seenQuestionIds = new Set<number>();
  const dispatched = queries.slice(0, 2);

  const tasks = dispatched.map((q) => async () => {
    const data = await fetchJsonWithTimeout<SEResponse>(
      `${SE_SEARCH_URL}?${new URLSearchParams({
        order: "desc",
        sort: "relevance",
        q,
        site,
        pagesize: "6",
        filter: "withbody",
      })}`
    );

    if (
      data &&
      typeof data === "object" &&
      (typeof data.error_id === "number" ||
        typeof data.error_message === "string")
    ) {
      const code = data.error_name ?? String(data.error_id ?? "api_error");
      const msg = data.error_message ?? "Stack Exchange API error";
      throw new Error(`Stack Exchange API error (${code}): ${msg}`);
    }

    if (!data || typeof data !== "object" || !Array.isArray(data.items)) {
      throw new Error(
        "Stack Exchange returned unexpected response shape (missing items array)"
      );
    }

    return data.items;
  });

  const { results, errors } = await settleQueryTasks(
    tasks,
    source.name,
    dispatched
  );

  for (const items of results) {
    for (const item of items) {
      if (typeof item.question_id === "number") {
        if (seenQuestionIds.has(item.question_id)) continue;
        seenQuestionIds.add(item.question_id);
      }

      const cleanTitle = stripHtml(item.title);
      const cleanBody = stripHtml(item.body);
      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: item.link,
        original_url: item.link,
        title: cleanTitle,
        excerpt: cleanBody
          ? truncateExcerpt(cleanBody)
          : `Metadata-only question header on ${source.name} (tags: ${(item.tags ?? []).join(", ") || "none"}). No question body retrieved.`,
        excerpt_kind: cleanBody ? "source_body" : "metadata_only",
        content_limitation: cleanBody
          ? null
          : "Metadata-only record: Stack Exchange question body was empty.",
        published_at: toIsoDateOrNull(item.creation_date),
        points: item.score ?? 0,
        num_comments: item.answer_count ?? 0,
        metadata: {
          native_id:
            typeof item.question_id === "number"
              ? String(item.question_id)
              : null,
          question_id:
            typeof item.question_id === "number" ? item.question_id : null,
          site,
          tags: (item.tags ?? []).join(", "),
          original_url: item.link,
        },
      });
    }
  }

  return {
    candidates,
    executed_queries: dispatched,
    partial_errors: errors,
  };
}

export async function searchStackExchange(
  source: SourceDefinition,
  site: string,
  queries: string[]
): Promise<RawCandidate[]> {
  const result = await executeStackExchange(source, site, queries);
  recordPartialFailures(result.candidates, result.partial_errors);
  return result.candidates;
}
