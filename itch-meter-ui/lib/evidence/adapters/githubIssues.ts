import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  runSingleQueryWithTelemetry,
  stripHtml,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const GITHUB_ISSUES_URL = "https://api.github.com/search/issues";

type GHIssue = {
  html_url: string;
  title: string;
  body?: string | null;
  created_at?: string;
  comments?: number;
  reactions?: { total_count?: number };
  state?: string;
};

export function executeGitHubIssues(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  return runSingleQueryWithTelemetry(queries, async (query) => {
    const candidates: RawCandidate[] = [];
    const data = await fetchJsonWithTimeout<{ items?: GHIssue[] }>(
      `${GITHUB_ISSUES_URL}?${new URLSearchParams({
        q: `${query} is:issue`,
        per_page: "6",
        sort: "reactions-+1",
      })}`,
      {
        headers: { Accept: "application/vnd.github+json" },
      }
    );

    for (const item of data.items ?? []) {
      const body = stripHtml(item.body);
      const issueMatch = item.html_url.match(
        /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i
      );
      const nativeId = issueMatch
        ? `${issueMatch[1].toLowerCase()}#${issueMatch[2]}`
        : null;

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: item.html_url,
        original_url: item.html_url,
        title: stripHtml(item.title),
        excerpt: body
          ? truncateExcerpt(body)
          : `Metadata-only GitHub issue header (state: ${item.state ?? "open"}, ${item.comments ?? 0} comments). No issue body text.`,
        excerpt_kind: body ? "source_body" : "metadata_only",
        content_limitation: body
          ? null
          : "Metadata-only record: GitHub issue has an empty body.",
        published_at: toIsoDateOrNull(item.created_at),
        points: item.reactions?.total_count ?? 0,
        num_comments: item.comments ?? 0,
        metadata: {
          native_id: nativeId,
          original_url: item.html_url,
        },
      });
    }

    return candidates;
  });
}

export async function searchGitHubIssues(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  return (await executeGitHubIssues(source, queries)).candidates;
}
