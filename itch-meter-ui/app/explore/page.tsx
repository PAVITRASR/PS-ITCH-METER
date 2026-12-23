"use client";

import { useEffect, useMemo, useState } from "react";
import { useDiscovery } from "@/components/DiscoveryProvider";
import {
  DiscoveryErrorState,
  DiscoveryLoadingState,
} from "@/components/DiscoveryStatus";
import ProblemCard from "@/components/ProblemCard";
import {
  filterAndSortProblems,
  formatConfidenceLabel,
  formatScopeLabel,
  hasNumericItchScore,
  type ExploreFilterState,
  type ExploreSortOption,
  type ScoreStatusFilter,
} from "@/lib/discoveryMetrics";

const DEFAULT_FILTERS: ExploreFilterState = {
  search: "",
  domain: "all",
  confidence: "all",
  scope: "all",
  scoreStatus: "all",
  minScore: 0,
  sortBy: "score-desc",
};

export default function ExplorePage() {
  const { items, postsById, loading, error, hasLoaded, ensureLoaded, reload } =
    useDiscovery();

  const [filters, setFilters] = useState<ExploreFilterState>(DEFAULT_FILTERS);

  useEffect(() => {
    void ensureLoaded();
  }, [ensureLoaded]);

  const isLoading = loading || (!hasLoaded && !error);

  const domains = useMemo(
    () =>
      Array.from(
        new Set(items.map((i) => i.domain?.trim() || "unspecified"))
      ).sort(),
    [items]
  );

  const confidences = useMemo(() => {
    const order = ["high", "medium", "low"];
    const unique = Array.from(
      new Set(
        items.map((i) => i.confidence?.trim().toLowerCase() || "unspecified")
      )
    );
    return unique.sort((a, b) => {
      const idxA = order.indexOf(a);
      const idxB = order.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b);
    });
  }, [items]);

  const scopes = useMemo(() => {
    const order = ["weekend", "semester", "funded-team", "unknown"];
    const unique = Array.from(
      new Set(items.map((i) => i.scope_estimate?.trim() || "unknown"))
    );
    return unique.sort((a, b) => {
      const idxA = order.indexOf(a);
      const idxB = order.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b);
    });
  }, [items]);

  const totalScored = useMemo(
    () => items.filter(hasNumericItchScore).length,
    [items]
  );
  const totalUnscored = items.length - totalScored;

  const filtered = useMemo(
    () => filterAndSortProblems(items, filters),
    [items, filters]
  );

  const filteredScored = useMemo(
    () => filtered.filter(hasNumericItchScore).length,
    [filtered]
  );
  const filteredUnscored = filtered.length - filteredScored;

  const hasActiveFilters =
    filters.search !== "" ||
    filters.domain !== "all" ||
    filters.confidence !== "all" ||
    filters.scope !== "all" ||
    filters.scoreStatus !== "all" ||
    filters.minScore > 0;

  return (
    <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div className="border-b pb-6" style={{ borderColor: "var(--line)" }}>
        <p
          className="text-xs uppercase tracking-wider mb-2"
          style={{ color: "var(--ink-soft)" }}
        >
          Stored Discovery Catalog
        </p>
        <h1 className="font-display text-3xl sm:text-4xl leading-tight">
          Explore Problems
        </h1>
        <p
          className="text-sm sm:text-base max-w-2xl mt-2"
          style={{ color: "var(--ink-soft)" }}
        >
          Search, filter, and sort stored problem statements and inspect their cited source discussions.
        </p>
      </div>

      {isLoading && <DiscoveryLoadingState />}

      {error && (
        <DiscoveryErrorState
          error={error}
          onRetry={() => void reload()}
          retrying={loading}
        />
      )}

      {!isLoading && !error && (
        <>
          <section
            aria-label="Search and filter problem statements"
            className="p-4 sm:p-5 rounded-lg border space-y-4"
            style={{
              borderColor: "var(--line)",
              background: "var(--paper-raised)",
            }}
          >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
              <div className="lg:col-span-5">
                <label
                  htmlFor="explore-search"
                  className="block text-xs uppercase tracking-wide mb-1.5"
                  style={{ color: "var(--ink-soft)" }}
                >
                  Search title, summary, gap, or affected users
                </label>
                <input
                  id="explore-search"
                  type="search"
                  value={filters.search}
                  onChange={(e) =>
                    setFilters((f) => ({ ...f, search: e.target.value }))
                  }
                  placeholder="e.g. Stripe, fees, privacy, billing..."
                  className="w-full px-3.5 py-2 rounded-lg border text-sm bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                  style={{ borderColor: "var(--line)" }}
                />
              </div>

              <div className="lg:col-span-2">
                <label
                  htmlFor="explore-domain"
                  className="block text-xs uppercase tracking-wide mb-1.5"
                  style={{ color: "var(--ink-soft)" }}
                >
                  Domain
                </label>
                <select
                  id="explore-domain"
                  value={filters.domain}
                  onChange={(e) =>
                    setFilters((f) => ({ ...f, domain: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-lg border text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper-raised)",
                    color: "var(--ink)",
                  }}
                >
                  <option value="all">All domains</option>
                  {domains.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-2">
                <label
                  htmlFor="explore-confidence"
                  className="block text-xs uppercase tracking-wide mb-1.5"
                  style={{ color: "var(--ink-soft)" }}
                >
                  Confidence
                </label>
                <select
                  id="explore-confidence"
                  value={filters.confidence}
                  onChange={(e) =>
                    setFilters((f) => ({ ...f, confidence: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-lg border text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper-raised)",
                    color: "var(--ink)",
                  }}
                >
                  <option value="all">All confidence</option>
                  {confidences.map((c) => (
                    <option key={c} value={c}>
                      {formatConfidenceLabel(c)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-3">
                <label
                  htmlFor="explore-scope"
                  className="block text-xs uppercase tracking-wide mb-1.5"
                  style={{ color: "var(--ink-soft)" }}
                >
                  Scope estimate
                </label>
                <select
                  id="explore-scope"
                  value={filters.scope}
                  onChange={(e) =>
                    setFilters((f) => ({ ...f, scope: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-lg border text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper-raised)",
                    color: "var(--ink)",
                  }}
                >
                  <option value="all">All scopes</option>
                  {scopes.map((s) => (
                    <option key={s} value={s}>
                      {formatScopeLabel(s)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div
              className="pt-4 border-t flex flex-wrap items-center justify-between gap-4"
              style={{ borderColor: "var(--line)" }}
            >
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="explore-score-status"
                    className="text-xs uppercase tracking-wide"
                    style={{ color: "var(--ink-soft)" }}
                  >
                    Score status
                  </label>
                  <select
                    id="explore-score-status"
                    value={filters.scoreStatus}
                    onChange={(e) =>
                      setFilters((f) => ({
                        ...f,
                        scoreStatus: e.target.value as ScoreStatusFilter,
                      }))
                    }
                    className="text-sm px-3 py-1.5 rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                    style={{
                      borderColor: "var(--line)",
                      background: "var(--paper-raised)",
                      color: "var(--ink)",
                    }}
                  >
                    <option value="all">All ({items.length})</option>
                    <option value="scored">Scored only ({totalScored})</option>
                    <option value="unscored">
                      Unscored / N/A ({totalUnscored})
                    </option>
                  </select>
                </div>

                <label
                  htmlFor="explore-min-score"
                  className="flex flex-wrap items-center gap-2 text-sm"
                  style={{ color: "var(--ink-soft)" }}
                >
                  <span>Min itch score</span>
                  <input
                    id="explore-min-score"
                    type="range"
                    min={0}
                    max={100}
                    value={filters.minScore}
                    disabled={filters.scoreStatus === "unscored"}
                    onChange={(e) =>
                      setFilters((f) => ({
                        ...f,
                        minScore: Number(e.target.value),
                      }))
                    }
                    className="w-28 sm:w-32 accent-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] disabled:opacity-40 disabled:cursor-not-allowed"
                  />
                  <span className="tabular-nums font-mono text-xs min-w-[2.25rem]">
                    {filters.scoreStatus === "unscored"
                      ? "N/A"
                      : filters.minScore}
                  </span>
                </label>
              </div>

              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="explore-sort"
                    className="text-xs uppercase tracking-wide"
                    style={{ color: "var(--ink-soft)" }}
                  >
                    Sort
                  </label>
                  <select
                    id="explore-sort"
                    value={filters.sortBy}
                    onChange={(e) =>
                      setFilters((f) => ({
                        ...f,
                        sortBy: e.target.value as ExploreSortOption,
                      }))
                    }
                    className="text-sm px-3 py-1.5 rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                    style={{
                      borderColor: "var(--line)",
                      background: "var(--paper-raised)",
                      color: "var(--ink)",
                    }}
                  >
                    <option value="score-desc">Highest Itch Score</option>
                    <option value="score-asc">Lowest Itch Score</option>
                    <option value="recent">Most recent</option>
                    <option value="sources">Most source posts</option>
                  </select>
                </div>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() =>
                      setFilters((f) => ({
                        ...DEFAULT_FILTERS,
                        sortBy: f.sortBy,
                      }))
                    }
                    className="text-xs underline underline-offset-4 decoration-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] rounded-sm"
                    style={{ color: "var(--ink)" }}
                  >
                    Reset filters
                  </button>
                )}
              </div>
            </div>
          </section>

          <div
            className="text-xs flex flex-wrap items-center justify-between gap-2"
            style={{ color: "var(--ink-soft)" }}
          >
            <span>
              Showing {filtered.length} of {items.length} statements (
              {filteredScored} scored · {filteredUnscored} N/A)
              {filters.scoreStatus === "all" &&
                filters.minScore > 0 &&
                filteredUnscored > 0 &&
                " · Unscored (N/A) records remain visible unless “Scored only” is selected."}
            </span>
          </div>

          {items.length === 0 ? (
            <div
              className="p-8 rounded-lg border text-sm"
              style={{
                borderColor: "var(--line)",
                background: "var(--paper-raised)",
                color: "var(--ink-soft)",
              }}
            >
              No problem statements exist in the catalog yet.
            </div>
          ) : filtered.length === 0 ? (
            <div
              className="p-8 rounded-lg border text-sm flex flex-wrap items-center justify-between gap-4"
              style={{
                borderColor: "var(--line)",
                background: "var(--paper-raised)",
              }}
            >
              <p style={{ color: "var(--ink-soft)" }}>
                No stored problem statements match your current search or filters.
              </p>
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_FILTERS)}
                className="px-4 py-1.5 rounded-full text-xs font-medium border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                style={{ borderColor: "var(--ink)", color: "var(--ink)" }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <section aria-label="Filtered problem statements">
              <h2 className="sr-only">Stored Problem Statements</h2>
              {filtered.map((item) => (
                <ProblemCard key={item.id} item={item} postsById={postsById} />
              ))}
            </section>
          )}
        </>
      )}
    </main>
  );
}
