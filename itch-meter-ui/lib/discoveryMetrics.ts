import type { ProblemStatement, RawPost } from "./supabaseClient";
import { extractReferencedPostIds } from "./problemData";

export type ScoreStatusFilter = "all" | "scored" | "unscored";

export type ExploreSortOption =
  | "score-desc"
  | "score-asc"
  | "recent"
  | "sources";

export type ExploreFilterState = {
  search: string;
  domain: string;
  confidence: string;
  scope: string;
  scoreStatus: ScoreStatusFilter;
  minScore: number;
  sortBy: ExploreSortOption;
};

export type DistributionBucket = {
  key: string;
  label: string;
  count: number;
  percentage: number;
};

export type DiscoverySummaryMetrics = {
  totalProblems: number;
  scoredProblems: number;
  unscoredProblems: number;
  distinctDomains: number;
  referencedPostCount: number;
  sourcePlatforms: string[];
  domainDistribution: DistributionBucket[];
  confidenceDistribution: DistributionBucket[];
  scopeDistribution: DistributionBucket[];
  scoreAvailabilityDistribution: DistributionBucket[];
};

const SCOPE_LABELS: Record<string, string> = {
  weekend: "Weekend build",
  semester: "Semester-length",
  "funded-team": "Needs a funded team",
  unknown: "Scope unclear",
};

const CONFIDENCE_ORDER = ["high", "medium", "low"];
const SCOPE_ORDER = ["weekend", "semester", "funded-team", "unknown"];

export function hasNumericItchScore(item: Pick<ProblemStatement, "itch_score">): boolean {
  return (
    typeof item.itch_score === "number" &&
    Number.isFinite(item.itch_score)
  );
}

export function formatScopeLabel(scope: string | null | undefined): string {
  const key = (scope ?? "").trim() || "unknown";
  return SCOPE_LABELS[key] ?? key;
}

export function formatConfidenceLabel(conf: string | null | undefined): string {
  const key = (conf ?? "").trim();
  if (!key) return "Unspecified";
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function toDistribution(
  counts: Map<string, number>,
  total: number,
  labelFn: (key: string) => string,
  preferredOrder?: string[]
): DistributionBucket[] {
  const keys = Array.from(counts.keys()).sort((a, b) => {
    if (preferredOrder) {
      const idxA = preferredOrder.indexOf(a);
      const idxB = preferredOrder.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
    }
    const diff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  return keys.map((key) => {
    const count = counts.get(key) ?? 0;
    const percentage = total > 0 ? Math.round((count / total) * 100) : 0;
    return {
      key,
      label: labelFn(key),
      count,
      percentage,
    };
  });
}

/**
 * Computes stored-catalog statistics strictly from actual loaded records.
 * Never fabricates categories, scores, or percentages.
 */
export function computeDiscoverySummary(
  items: ProblemStatement[],
  postsById: Record<string, RawPost>
): DiscoverySummaryMetrics {
  const totalProblems = items.length;
  let scoredProblems = 0;

  const domainCounts = new Map<string, number>();
  const confidenceCounts = new Map<string, number>();
  const scopeCounts = new Map<string, number>();

  for (const item of items) {
    if (hasNumericItchScore(item)) {
      scoredProblems += 1;
    }

    const domainKey = item.domain?.trim() || "unspecified";
    domainCounts.set(domainKey, (domainCounts.get(domainKey) ?? 0) + 1);

    const confKey = item.confidence?.trim().toLowerCase() || "unspecified";
    confidenceCounts.set(confKey, (confidenceCounts.get(confKey) ?? 0) + 1);

    const scopeKey = item.scope_estimate?.trim() || "unknown";
    scopeCounts.set(scopeKey, (scopeCounts.get(scopeKey) ?? 0) + 1);
  }

  const unscoredProblems = totalProblems - scoredProblems;
  const referencedPostCount = extractReferencedPostIds(items).length;

  const sourcePlatforms = Array.from(
    new Set(
      Object.values(postsById)
        .map((p) => p.source?.trim())
        .filter((s): s is string => Boolean(s))
    )
  ).sort();

  const scoreAvailabilityCounts = new Map<string, number>();
  if (totalProblems > 0) {
    if (scoredProblems > 0) {
      scoreAvailabilityCounts.set("scored", scoredProblems);
    }
    if (unscoredProblems > 0) {
      scoreAvailabilityCounts.set("unscored", unscoredProblems);
    }
  }

  return {
    totalProblems,
    scoredProblems,
    unscoredProblems,
    distinctDomains: domainCounts.size,
    referencedPostCount,
    sourcePlatforms,
    domainDistribution: toDistribution(domainCounts, totalProblems, (k) => k),
    confidenceDistribution: toDistribution(
      confidenceCounts,
      totalProblems,
      formatConfidenceLabel,
      CONFIDENCE_ORDER
    ),
    scopeDistribution: toDistribution(
      scopeCounts,
      totalProblems,
      formatScopeLabel,
      SCOPE_ORDER
    ),
    scoreAvailabilityDistribution: toDistribution(
      scoreAvailabilityCounts,
      totalProblems,
      (k) => (k === "scored" ? "UX-scored" : "Unscored (N/A)"),
      ["scored", "unscored"]
    ),
  };
}

function parseTimestamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Returns up to `limit` numerically scored problem statements sorted descending.
 * Explicitly excludes null-scored problems.
 */
export function getHighestScoredProblems(
  items: ProblemStatement[],
  limit = 4
): ProblemStatement[] {
  return items
    .filter(hasNumericItchScore)
    .slice()
    .sort((a, b) => {
      const scoreDiff = (b.itch_score as number) - (a.itch_score as number);
      if (scoreDiff !== 0) return scoreDiff;
      return parseTimestamp(b.created_at) - parseTimestamp(a.created_at);
    })
    .slice(0, limit);
}

/**
 * Returns up to `limit` problem statements ordered by most recent `created_at`.
 */
export function getRecentProblems(
  items: ProblemStatement[],
  limit = 4
): ProblemStatement[] {
  return items
    .slice()
    .sort((a, b) => {
      const timeDiff = parseTimestamp(b.created_at) - parseTimestamp(a.created_at);
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    })
    .slice(0, limit);
}

/**
 * Filters and sorts problem statements without converting null Itch Scores to zero.
 * In score sorts ("score-desc" and "score-asc"), null scores always trail numeric records.
 */
export function filterAndSortProblems(
  items: ProblemStatement[],
  filters: ExploreFilterState
): ProblemStatement[] {
  const query = filters.search.trim().toLowerCase();

  const filtered = items.filter((item) => {
    if (filters.domain !== "all" && item.domain !== filters.domain) {
      return false;
    }

    const itemConf = item.confidence?.trim().toLowerCase() || "unspecified";
    if (filters.confidence !== "all" && itemConf !== filters.confidence) {
      return false;
    }

    const itemScope = item.scope_estimate?.trim() || "unknown";
    if (filters.scope !== "all" && itemScope !== filters.scope) {
      return false;
    }

    const isScored = hasNumericItchScore(item);
    if (filters.scoreStatus === "scored") {
      if (!isScored || (item.itch_score as number) < filters.minScore) {
        return false;
      }
    } else if (filters.scoreStatus === "unscored") {
      if (isScored) {
        return false;
      }
    } else if (isScored && (item.itch_score as number) < filters.minScore) {
      // In "all" mode, preserve null-scored items even when minScore > 0
      return false;
    }

    if (query) {
      const haystack = [
        item.title,
        item.summary,
        item.gap ?? "",
        item.affected_users ?? "",
      ]
        .join("\n")
        .toLowerCase();

      if (!haystack.includes(query)) {
        return false;
      }
    }

    return true;
  });

  return filtered.slice().sort((a, b) => {
    const aScored = hasNumericItchScore(a);
    const bScored = hasNumericItchScore(b);

    if (filters.sortBy === "score-desc" || filters.sortBy === "score-asc") {
      if (aScored && !bScored) return -1;
      if (!aScored && bScored) return 1;
      if (aScored && bScored) {
        const diff =
          filters.sortBy === "score-desc"
            ? (b.itch_score as number) - (a.itch_score as number)
            : (a.itch_score as number) - (b.itch_score as number);
        if (diff !== 0) return diff;
      }
      return parseTimestamp(b.created_at) - parseTimestamp(a.created_at);
    }

    if (filters.sortBy === "recent") {
      const timeDiff = parseTimestamp(b.created_at) - parseTimestamp(a.created_at);
      if (timeDiff !== 0) return timeDiff;
      if (aScored && !bScored) return -1;
      if (!aScored && bScored) return 1;
      return (b.itch_score ?? 0) - (a.itch_score ?? 0);
    }

    // "sources": most referenced source_post_ids first
    const sourceDiff =
      (b.source_post_ids?.length ?? 0) - (a.source_post_ids?.length ?? 0);
    if (sourceDiff !== 0) return sourceDiff;
    if (aScored && !bScored) return -1;
    if (!aScored && bScored) return 1;
    if (aScored && bScored) {
      const scoreDiff = (b.itch_score as number) - (a.itch_score as number);
      if (scoreDiff !== 0) return scoreDiff;
    }
    return parseTimestamp(b.created_at) - parseTimestamp(a.created_at);
  });
}
