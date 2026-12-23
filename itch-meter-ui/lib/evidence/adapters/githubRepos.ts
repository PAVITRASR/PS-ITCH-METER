import type { RawCandidate, SourceDefinition } from "../types";
import {
  compactKeywordQuery,
  dedupeCompactedQueries,
  fetchJsonWithTimeout,
  settleQueryTasks,
  stripHtml,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const GITHUB_REPOS_URL = "https://api.github.com/search/repositories";

const GITHUB_FILLER_WORDS = new Set([
  "open",
  "source",
  "opensource",
  "free",
  "best",
  "top",
  "tool",
  "tools",
  "software",
  "platform",
  "app",
  "apps",
  "system",
  "solution",
  "solutions",
  "assistant",
  "alternative",
  "alternatives",
  "workaround",
  "workarounds",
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
 * Compacts verbose natural-language expansion queries into 2-3 core keywords so
 * GitHub's strict AND repository search does not over-filter to zero/off-domain repos.
 */
export function compactGitHubRepoQuery(rawQuery: string): string {
  return compactKeywordQuery(rawQuery, GITHUB_FILLER_WORDS, 3);
}

type GHRepo = {
  full_name: string;
  html_url: string;
  description?: string | null;
  stargazers_count?: number;
  updated_at?: string;
  language?: string | null;
};

/**
 * Searches public GitHub repositories for existing open-source tools/solutions
 * using compacted 2-3 word queries derived from direct and adjacent buckets.
 * Uses GITHUB_TOKEN when configured.
 */
export async function executeGitHubRepos(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  const dispatched = dedupeCompactedQueries(queries, compactGitHubRepoQuery, 2);
  if (dispatched.length === 0) {
    return { candidates: [], executed_queries: [], partial_errors: [] };
  }

  const token = process.env.GITHUB_TOKEN?.trim();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const tasks = dispatched.map((query) => async () => {
    const data = await fetchJsonWithTimeout<{ items?: GHRepo[] }>(
      `${GITHUB_REPOS_URL}?${new URLSearchParams({
        q: query,
        sort: "stars",
        order: "desc",
        per_page: "5",
      })}`,
      { headers }
    );
    return data.items ?? [];
  });

  const { results, errors } = await settleQueryTasks(
    tasks,
    source.name,
    dispatched
  );

  const candidates: RawCandidate[] = [];
  const seenRepos = new Set<string>();

  for (const repos of results) {
    for (const repo of repos) {
      if (!repo?.full_name || !repo?.html_url) continue;
      const repoKey = repo.full_name.toLowerCase();
      if (seenRepos.has(repoKey)) continue;
      seenRepos.add(repoKey);

      const desc = stripHtml(repo.description);
      const stars = repo.stargazers_count ?? 0;
      const updatedIso = toIsoDateOrNull(repo.updated_at);
      const updatedLabel = updatedIso ? updatedIso.slice(0, 10) : "unknown";
      const hasDesc = desc.length > 0;

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: repo.html_url,
        original_url: repo.html_url,
        title: `${repo.full_name} (${stars} stars)`,
        excerpt: hasDesc
          ? truncateExcerpt(
              `${desc} [GitHub repo: ${stars} stars, updated ${updatedLabel}${repo.language ? `, ${repo.language}` : ""}]`
            )
          : `Metadata-only GitHub repository (${stars} stars, updated ${updatedLabel}). No repository description provided.`,
        excerpt_kind: hasDesc ? "structured_record" : "metadata_only",
        content_limitation: hasDesc
          ? null
          : "Metadata-only record: GitHub repository has no description text.",
        published_at: updatedIso,
        points: stars,
        metadata: {
          native_id: repoKey,
          repo_name: repo.full_name,
          stars,
          updated_at: updatedIso,
          original_url: repo.html_url,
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
