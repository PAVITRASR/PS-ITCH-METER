"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useDiscovery } from "@/components/DiscoveryProvider";
import {
  DiscoveryErrorState,
  DiscoveryLoadingState,
} from "@/components/DiscoveryStatus";
import ItchMeter from "@/components/ItchMeter";
import {
  computeDiscoverySummary,
  formatConfidenceLabel,
  formatScopeLabel,
  getHighestScoredProblems,
  getRecentProblems,
  type DistributionBucket,
} from "@/lib/discoveryMetrics";

function formatUtcTimestamp(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function MetricCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: number;
  hint: string;
}) {
  return (
    <div
      className="p-6 rounded-xl border border-black/10 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
      style={{
        background: "var(--paper-raised)",
      }}
    >
      <div
        className="text-[13px] uppercase tracking-wide font-medium"
        style={{ color: "var(--ink-soft)" }}
      >
        {label}
      </div>
      <div className="font-display text-3xl font-semibold tabular-nums mt-1.5">
        {value}
      </div>
      <div className="text-[13px] mt-1.5 leading-snug" style={{ color: "var(--ink-soft)" }}>
        {hint}
      </div>
    </div>
  );
}

function DistributionPanel({
  title,
  buckets,
  emptyText,
}: {
  title: string;
  buckets: DistributionBucket[];
  emptyText: string;
}) {
  return (
    <div
      className="p-6 rounded-xl border border-black/10 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
      style={{
        background: "var(--paper-raised)",
      }}
    >
      <h3 className="text-[13px] font-semibold uppercase tracking-wide mb-4" style={{ color: "var(--ink-soft)" }}>
        {title}
      </h3>
      {buckets.length === 0 ? (
        <p className="text-[15px] leading-relaxed" style={{ color: "var(--ink-soft)" }}>
          {emptyText}
        </p>
      ) : (
        <ul className="space-y-3.5">
          {buckets.map((bucket) => (
            <li key={bucket.key}>
              <div className="flex items-baseline justify-between gap-2 text-[15px] mb-1.5">
                <span className="font-medium">{bucket.label}</span>
                <span
                  className="text-[13px] font-mono tabular-nums"
                  style={{ color: "var(--ink-soft)" }}
                >
                  {bucket.count} ({bucket.percentage}%)
                </span>
              </div>
              <div
                aria-hidden="true"
                className="h-2 rounded-full overflow-hidden"
                style={{ background: "var(--line)" }}
              >
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${bucket.percentage}%`,
                    background: "var(--ink)",
                  }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const { items, postsById, loading, error, hasLoaded, ensureLoaded, reload } =
    useDiscovery();

  useEffect(() => {
    void ensureLoaded();
  }, [ensureLoaded]);

  const isLoading = loading || (!hasLoaded && !error);
  const summary = computeDiscoverySummary(items, postsById);
  const highestScored = getHighestScoredProblems(items, 4);
  const recentProblems = getRecentProblems(items, 4);

  const domainsText =
    summary.domainDistribution.map((d) => d.label).join(", ") || "none";
  const platformsText = summary.sourcePlatforms.join(", ") || "none";

  return (
    <main className="max-w-7xl mx-auto px-6 lg:px-8 py-10 space-y-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-5 border-b border-black/10 pb-8">
        <div>
          <p
            className="text-[13px] uppercase tracking-wider font-medium mb-2"
            style={{ color: "var(--ink-soft)" }}
          >
            Stored Discovery Catalog
          </p>
          <h1 className="font-display text-3xl sm:text-4xl leading-tight font-semibold">
            Problem Discovery Dashboard
          </h1>
          <p
            className="text-[15px] sm:text-base leading-relaxed max-w-[70ch] mt-2.5"
            style={{ color: "var(--ink-soft)" }}
          >
            Overview metrics, evidence coverage, and ranked problem statements derived directly from stored database records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <Link
            href="/explore"
            className="px-4 py-2 rounded-full text-sm font-medium border border-black/15 transition-all duration-200 hover:border-black/30 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ color: "var(--ink)", background: "var(--paper-raised)" }}
          >
            Explore Problems ({items.length})
          </Link>
          <Link
            href="/analyze"
            className="px-4 py-2 rounded-full text-sm font-medium transition-all duration-200 hover:opacity-90 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ background: "var(--ink)", color: "var(--paper-raised)" }}
          >
            Analyze a Problem
          </Link>
        </div>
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
          <aside
            aria-label="Catalog coverage notice"
            className="p-6 rounded-xl border border-black/10 text-[15px]"
            style={{
              background: "var(--paper-raised)",
            }}
          >
            <p className="font-semibold text-base">Stored-Catalog Coverage Notice</p>
            <p className="mt-1.5 leading-relaxed max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
              Metrics below summarize stored catalog records ingested by the batch pipeline (domains:{" "}
              <span className="font-mono text-[13px]">{domainsText}</span>; source platform:{" "}
              <span className="font-mono text-[13px]">{platformsText}</span>). Authoritative publications are never counted as UX demand, and this batch catalog is separate from the live open-domain{" "}
              <Link
                href="/analyze"
                className="underline underline-offset-4 decoration-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                style={{ color: "var(--ink)" }}
              >
                Analyze a Problem
              </Link>{" "}
              workflow.
            </p>
          </aside>

          {items.length === 0 ? (
            <div
              className="p-8 rounded-xl border border-black/10 text-[15px] leading-relaxed"
              style={{
                background: "var(--paper-raised)",
                color: "var(--ink-soft)",
              }}
            >
              No stored problem statements were found in the catalog yet.
            </div>
          ) : (
            <>
              <section aria-label="Stored-catalog statistics">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
                  <h2 className="font-display text-2xl font-semibold">
                    Stored-Catalog Statistics
                  </h2>
                  <span className="text-[13px]" style={{ color: "var(--ink-soft)" }}>
                    Derived from {items.length} persisted problem records
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                  <MetricCard
                    label="Total Stored Problems"
                    value={summary.totalProblems}
                    hint="All catalog statements"
                  />
                  <MetricCard
                    label="UX-Scored Problems"
                    value={summary.scoredProblems}
                    hint="Numeric Itch Score available"
                  />
                  <MetricCard
                    label="Unscored (N/A)"
                    value={summary.unscoredProblems}
                    hint="Validated score absent"
                  />
                  <MetricCard
                    label="Distinct Domains"
                    value={summary.distinctDomains}
                    hint={domainsText}
                  />
                  <MetricCard
                    label="Referenced Source Posts"
                    value={summary.referencedPostCount}
                    hint={`Unique posts (${platformsText})`}
                  />
                </div>
              </section>

              <section aria-label="Catalog distributions">
                <h2 className="font-display text-2xl font-semibold mb-4">
                  Domain, Confidence &amp; Scope Distributions
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <DistributionPanel
                    title="Domain"
                    buckets={summary.domainDistribution}
                    emptyText="No domains recorded."
                  />
                  <DistributionPanel
                    title="Score Availability"
                    buckets={summary.scoreAvailabilityDistribution}
                    emptyText="No score availability records."
                  />
                  <DistributionPanel
                    title="Confidence"
                    buckets={summary.confidenceDistribution}
                    emptyText="No confidence labels recorded."
                  />
                  <DistributionPanel
                    title="Scope Estimate"
                    buckets={summary.scopeDistribution}
                    emptyText="No scope estimates recorded."
                  />
                </div>
              </section>

              <section className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-2">
                <div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
                    <h2 className="font-display text-2xl font-semibold">
                      Highest-Scored Problems
                    </h2>
                    <span className="text-[13px]" style={{ color: "var(--ink-soft)" }}>
                      UX-scored only (null excluded)
                    </span>
                  </div>

                  {highestScored.length === 0 ? (
                    <p className="text-[15px]" style={{ color: "var(--ink-soft)" }}>
                      No numerically scored problems exist in the catalog.
                    </p>
                  ) : (
                    <div
                      className="rounded-xl border border-black/10 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
                      style={{
                        background: "var(--paper-raised)",
                      }}
                    >
                      {highestScored.map((item) => {
                        const sourceCount = (item.source_post_ids ?? []).length;
                        return (
                          <article
                            key={item.id}
                            className="p-6 border-b border-black/10 last:border-b-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                          >
                            <div className="min-w-0 flex-1">
                              <div
                                className="text-[13px] flex flex-wrap items-center gap-2 mb-1.5"
                                style={{ color: "var(--ink-soft)" }}
                              >
                                <span className="uppercase tracking-wide font-semibold">
                                  {item.domain}
                                </span>
                                <span>·</span>
                                <span>{formatConfidenceLabel(item.confidence)} confidence</span>
                                <span>·</span>
                                <span>
                                  {sourceCount} source{sourceCount === 1 ? "" : "s"}
                                </span>
                              </div>
                              <h3 className="font-display text-[17px] font-semibold leading-snug">
                                {item.title}
                              </h3>
                            </div>
                            <div className="w-full sm:w-40 shrink-0">
                              <ItchMeter
                                score={item.itch_score}
                                label={`Itch score for ${item.title}`}
                              />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
                    <h2 className="font-display text-2xl font-semibold">
                      Recently Added Problems
                    </h2>
                    <span className="text-[13px]" style={{ color: "var(--ink-soft)" }}>
                      Ordered by created_at
                    </span>
                  </div>

                  <div
                    className="rounded-xl border border-black/10 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
                    style={{
                      background: "var(--paper-raised)",
                    }}
                  >
                    {recentProblems.map((item) => (
                      <article
                        key={item.id}
                        className="p-6 border-b border-black/10 last:border-b-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className="text-[13px] flex flex-wrap items-center gap-2 mb-1.5"
                            style={{ color: "var(--ink-soft)" }}
                          >
                            <span className="font-mono">
                              {formatUtcTimestamp(item.created_at)}
                            </span>
                            <span>·</span>
                            <span className="uppercase tracking-wide font-semibold">
                              {item.domain}
                            </span>
                            <span>·</span>
                            <span>{formatScopeLabel(item.scope_estimate)}</span>
                          </div>
                          <h3 className="font-display text-[17px] font-semibold leading-snug">
                            {item.title}
                          </h3>
                        </div>
                        <div className="w-full sm:w-40 shrink-0">
                          <ItchMeter
                            score={item.itch_score}
                            label={`Itch score for ${item.title}`}
                          />
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              </section>
            </>
          )}
        </>
      )}
    </main>
  );
}
