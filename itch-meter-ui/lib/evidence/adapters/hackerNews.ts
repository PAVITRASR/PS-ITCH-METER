import type { RawCandidate, SourceDefinition } from "../types";
import {
  compactKeywordQuery,
  dedupeCompactedQueries,
  fetchJsonWithTimeout,
  recordPartialFailures,
  settleQueryTasks,
  stripHtml,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const HN_SEARCH_URL = "https://hn.algolia.com/api/v1/search";

const HN_FILLER_WORDS = new Set([
  "review",
  "reviews",
  "complaint",
  "complaints",
  "lag",
  "tool",
  "tools",
  "assistant",
  "software",
  "platform",
  "app",
  "apps",
  "system",
  "solution",
  "solutions",
  "alternative",
  "alternatives",
  "workaround",
  "workarounds",
  "frustrating",
  "frustration",
  "problem",
  "problems",
  "issue",
  "issues",
  "reddit",
  "forum",
  "g2",
  "trustpilot",
  "capterra",
  "open",
  "source",
  "opensource",
  "best",
  "top",
  "for",
  "with",
  "using",
  "how",
  "to",
  "and",
  "or",
  "the",
  "a",
  "an",
  "in",
  "on",
  "of",
]);

/**
 * Compacts verbose natural-language complaint phrases into 2-3 core keywords
 * so HN Algolia's strict term matching does not collapse to zero hits.
 */
export function compactHackerNewsQuery(rawQuery: string): string {
  return compactKeywordQuery(rawQuery, HN_FILLER_WORDS, 3);
}

type HNHit = {
  objectID: string;
  title?: string;
  story_title?: string;
  story_text?: string;
  comment_text?: string;
  url?: string;
  story_url?: string;
  story_id?: number | string;
  parent_id?: number | string;
  points?: number;
  num_comments?: number;
  created_at?: string;
};

type HNTaskBatch = {
  itemType: "story" | "comment";
  hits: HNHit[];
};

export async function executeHackerNews(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  const candidates: RawCandidate[] = [];
  const dispatched = dedupeCompactedQueries(queries, compactHackerNewsQuery, 2);
  if (dispatched.length === 0) {
    return { candidates: [], executed_queries: [], partial_errors: [] };
  }

  const tasks = dispatched.flatMap((query) => [
    async (): Promise<HNTaskBatch> => {
      const resp = await fetchJsonWithTimeout<{ hits?: HNHit[] }>(
        `${HN_SEARCH_URL}?${new URLSearchParams({
          query,
          tags: "story",
          hitsPerPage: "6",
        })}`
      );
      return { itemType: "story", hits: resp.hits ?? [] };
    },
    async (): Promise<HNTaskBatch> => {
      const resp = await fetchJsonWithTimeout<{ hits?: HNHit[] }>(
        `${HN_SEARCH_URL}?${new URLSearchParams({
          query,
          tags: "comment",
          hitsPerPage: "4",
        })}`
      );
      return { itemType: "comment", hits: resp.hits ?? [] };
    },
  ]);

  const { results, errors } = await settleQueryTasks(
    tasks,
    source.name,
    dispatched
  );

  const seenIds = new Set<string>();
  for (const res of results) {
    for (const hit of res.hits) {
      if (!hit.objectID || seenIds.has(hit.objectID)) continue;
      const title = hit.title ?? hit.story_title;
      if (!title) continue;
      seenIds.add(hit.objectID);

      const isComment =
        res.itemType === "comment" ||
        Boolean(hit.comment_text) ||
        (hit.story_id !== undefined &&
          hit.story_id !== null &&
          String(hit.story_id) !== hit.objectID);
      const itemType: "story" | "comment" = isComment ? "comment" : "story";

      const threadId =
        hit.story_id !== undefined && hit.story_id !== null
          ? String(hit.story_id)
          : itemType === "story"
            ? hit.objectID
            : null;
      const parentId =
        hit.parent_id !== undefined && hit.parent_id !== null
          ? String(hit.parent_id)
          : null;

      const bodyText = stripHtml(hit.comment_text ?? hit.story_text);
      const itemUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
      const candidateUrl = isComment
        ? hit.url ?? itemUrl
        : hit.url ?? hit.story_url ?? itemUrl;

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: candidateUrl,
        original_url: candidateUrl,
        title: stripHtml(title),
        excerpt: bodyText
          ? truncateExcerpt(bodyText)
          : `Metadata-only Hacker News thread header (${hit.points ?? 0} points, ${hit.num_comments ?? 0} comments). External link story without inline post body.`,
        excerpt_kind: bodyText ? "source_body" : "metadata_only",
        content_limitation: bodyText
          ? null
          : "Metadata-only record: Hacker News story has no inline story_text or comment_text.",
        published_at: toIsoDateOrNull(hit.created_at),
        points: hit.points ?? 0,
        num_comments: hit.num_comments ?? 0,
        metadata: {
          native_id: hit.objectID,
          item_type: itemType,
          thread_id: threadId,
          parent_id: parentId,
          story_url: hit.story_url ?? hit.url ?? null,
          hn_discussion_url: itemUrl,
          original_url: candidateUrl,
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

export async function searchHackerNews(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  const result = await executeHackerNews(source, queries);
  recordPartialFailures(result.candidates, result.partial_errors);
  return result.candidates;
}
