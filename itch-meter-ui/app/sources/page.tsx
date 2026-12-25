"use client";

import { useState } from "react";
import Link from "next/link";
import { useAnalysis } from "@/components/AnalysisProvider";
import ClassificationBar from "@/components/analyzer/ClassificationBar";
import { ValidatedEvidenceColumn } from "@/components/analyzer/EvidenceColumns";
import DomainFavicon from "@/components/DomainFavicon";
import ItchMeter from "@/components/ItchMeter";
import SourceRegistryView from "@/components/SourceRegistryView";
import { COVERAGE_TIER_LABEL } from "@/lib/analysisUi";
import { getSourceById, SOURCE_REGISTRY } from "@/lib/evidence/registry";
import { safeHttpUrl } from "@/lib/urlUtils";

type ExplorerTab = "accepted" | "rejected" | "audit" | "coverage";

function formatUtcTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

export default function EvidenceExplorerPage() {
  const { result, analyzedStatement, analyzedAt } = useAnalysis();
  const [activeTab, setActiveTab] = useState<ExplorerTab>("accepted");
  const formattedTime = formatUtcTimestamp(analyzedAt);

  const coverage = result?.coverage;
  const diagCoverage = result?.diagnostics.source_coverage;
  const availableAuth =
    coverage?.available_authoritative_sources ??
    diagCoverage?.available_authoritative_sources ??
    [];
  const availableUx =
    coverage?.available_user_experience_sources ??
    diagCoverage?.available_user_experience_sources ??
    [];
  const selectedSources =
    coverage?.selected_sources ?? diagCoverage?.selected_sources ?? [];
  const excludedGeo = coverage?.excluded_geo_sources ?? [];
  const coverageGaps =
    coverage?.coverage_gaps ?? diagCoverage?.coverage_gaps ?? [];
  const secondaryCoverage =
    coverage?.secondary_domain_coverage ??
    diagCoverage?.secondary_domain_coverage;
  const fallbackUsed =
    coverage?.cross_domain_fallback_used ??
    diagCoverage?.cross_domain_fallback_used ??
    false;
  const fallbackSources =
    coverage?.fallback_sources ??
    diagCoverage?.cross_domain_fallback_sources ??
    [];

  return (
    <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-10">
      <div
        className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b pb-6"
        style={{ borderColor: "var(--line)" }}
      >
        <div>
          <p
            className="text-xs uppercase tracking-wider mb-2"
            style={{ color: "var(--ink-soft)" }}
          >
            Session Pipeline Audit &amp; Source Registry
          </p>
          <h1 className="font-display text-3xl sm:text-4xl leading-tight">
            Evidence Explorer
          </h1>
          <p
            className="text-sm sm:text-base max-w-2xl mt-2"
            style={{ color: "var(--ink-soft)" }}
          >
            Inspect accepted evidence, rejected candidate samples, per-source retrieval logs, geographic exclusions, and the active source registry.
          </p>
        </div>

        <Link
          href="/analyze"
          className="px-4 py-2 rounded-full text-sm font-medium shrink-0 self-start md:self-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
          style={{ background: "var(--ink)", color: "var(--paper-raised)" }}
        >
          {result ? "Back to Analyze a Problem" : "Analyze a Problem"}
        </Link>
      </div>

      {!result ? (
        <div className="space-y-10">
          <section
            aria-label="No session analysis available"
            className="p-6 sm:p-8 rounded-lg border space-y-3"
            style={{
              borderColor: "var(--line)",
              background: "var(--paper-raised)",
            }}
          >
            <h2 className="font-display text-2xl">
              No live analysis in this session yet
            </h2>
            <p
              className="text-sm max-w-2xl leading-relaxed"
              style={{ color: "var(--ink-soft)" }}
            >
              Evidence Explorer inspects the latest live analysis without storing results in the database. Run an analysis in{" "}
              <Link
                href="/analyze"
                className="underline underline-offset-4 decoration-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                style={{ color: "var(--ink)" }}
              >
                Analyze a Problem
              </Link>{" "}
              to inspect accepted citations, rejected candidates, retrieval logs, and geographic exclusions, or browse the registered evidence sources below.
            </p>
            <div className="pt-1">
              <Link
                href="/analyze"
                className="inline-block px-4 py-2 rounded-full text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                style={{ background: "var(--ink)", color: "var(--paper-raised)" }}
              >
                Go to Analyze a Problem →
              </Link>
            </div>
          </section>

          <SourceRegistryView />
        </div>
      ) : (
        <div className="space-y-6">
          <section
            aria-label="Latest session analysis context"
            className="p-5 rounded-lg border space-y-4"
            style={{
              borderColor: "var(--line)",
              background: "var(--paper-raised)",
            }}
          >
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
              <div className="space-y-2 flex-1 min-w-0">
                <div
                  className="text-xs font-mono flex flex-wrap items-center gap-2"
                  style={{ color: "var(--ink-soft)" }}
                >
                  <span className="uppercase tracking-wide font-medium">
                    Latest Session Analysis
                  </span>
                  {formattedTime && (
                    <>
                      <span>·</span>
                      <span className="tabular-nums">{formattedTime}</span>
                    </>
                  )}
                </div>
                {analyzedStatement && (
                  <p className="font-display text-lg leading-snug">
                    “{analyzedStatement}”
                  </p>
                )}
              </div>

              <div className="w-full lg:w-64 shrink-0">
                <span
                  className="font-mono text-xs uppercase tracking-wide block mb-1"
                  style={{ color: "var(--ink-soft)" }}
                >
                  UX Itch Score
                </span>
                <ItchMeter
                  score={result.itch_score}
                  label="Session UX Itch Score"
                />
                <p
                  className="text-xs mt-1"
                  style={{ color: "var(--ink-soft)" }}
                >
                  {result.itch_score_note}
                </p>
              </div>
            </div>

            <ClassificationBar result={result} />

            <div
              role="tablist"
              aria-label="Evidence Explorer views"
              className="pt-3 border-t flex items-center gap-2 overflow-x-auto pb-0.5 sm:flex-wrap sm:pb-0"
              style={{ borderColor: "var(--line)" }}
            >
              {[
                {
                  id: "accepted" as const,
                  label: "Accepted Evidence",
                  count:
                    result.authoritative_evidence.length +
                    result.user_experience_evidence.length,
                },
                {
                  id: "rejected" as const,
                  label: "Rejected Samples",
                  count: result.diagnostics.validation.rejected_count,
                },
                {
                  id: "audit" as const,
                  label: "Retrieval Audit",
                  count: result.sources_searched.length,
                },
                {
                  id: "coverage" as const,
                  label: "Geo Exclusions & Source Registry",
                  count: SOURCE_REGISTRY.filter((s) => s.enabled).length,
                },
              ].map((tab) => {
                const isSelected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`explorer-tab-${tab.id}`}
                    aria-selected={isSelected}
                    aria-controls={`explorer-panel-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className="px-3.5 py-1.5 rounded-full text-xs font-medium border inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                    style={
                      isSelected
                        ? {
                            background: "var(--ink)",
                            color: "var(--paper-raised)",
                            borderColor: "var(--ink)",
                          }
                        : {
                            background: "var(--paper)",
                            color: "var(--ink)",
                            borderColor: "var(--line)",
                          }
                    }
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono tabular-nums opacity-80">
                      ({tab.count})
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {activeTab === "accepted" && (
            <section
              id="explorer-panel-accepted"
              role="tabpanel"
              aria-labelledby="explorer-tab-accepted"
              className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start"
            >
              <ValidatedEvidenceColumn
                title={`A. Accepted Authoritative Evidence (${result.authoritative_evidence.length})`}
                subtitle="Provides research, regulatory, or statutory context only — never establishes user frustration or inflates the Itch Score."
                items={result.authoritative_evidence}
                emptyText="No authoritative publications passed validation for this analysis."
              />

              <ValidatedEvidenceColumn
                title={`B. Accepted User-Experience Evidence (${result.user_experience_evidence.length})`}
                subtitle="Validated complaint records, Q&A threads, and user discussions — the sole basis for UX Itch Score calculation."
                items={result.user_experience_evidence}
                emptyText={
                  diagCoverage?.primary_domain_coverage.user_experience === "none"
                    ? `No suitable user-experience source is currently registered for ${result.classification.domain_label || result.classification.domain}.`
                    : "No user-experience discussions passed validation for this analysis."
                }
              />
            </section>
          )}

          {activeTab === "rejected" && (
            <section
              id="explorer-panel-rejected"
              role="tabpanel"
              aria-labelledby="explorer-tab-rejected"
              className="space-y-4"
            >
              <div>
                <h2 className="font-display text-2xl">
                  C. Rejected Samples ({result.rejected_samples.length} shown ·{" "}
                  {result.diagnostics.validation.rejected_count} total rejected)
                </h2>
                <p className="text-sm mt-1" style={{ color: "var(--ink-soft)" }}>
                  Candidates excluded during domain, identity, or problem-relevance validation, shown verbatim from the pipeline&apos;s sample list.
                </p>
              </div>

              {result.diagnostics.validation.rejection_reasons.length > 0 && (
                <div className="flex flex-wrap gap-2 text-xs font-mono tabular-nums">
                  {result.diagnostics.validation.rejection_reasons.map((r, i) => (
                    <span
                      key={i}
                      className="px-2.5 py-1 rounded-full"
                      style={{
                        border: "1px solid var(--line)",
                        background: "var(--paper-raised)",
                        color: "var(--ink-soft)",
                      }}
                    >
                      {r.reason}: {r.count}
                    </span>
                  ))}
                </div>
              )}

              {result.rejected_samples.length === 0 ? (
                <div
                  className="p-5 rounded-lg border text-sm"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper-raised)",
                    color: "var(--ink-soft)",
                  }}
                >
                  No rejected candidate samples were recorded for this analysis.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {result.rejected_samples.map((sample, idx) => {
                    const href = safeHttpUrl(sample.url);
                    const srcMeta = getSourceById(sample.source_id);
                    return (
                      <article
                        key={`${sample.source_id}-${idx}`}
                        className="p-4 rounded-lg border text-sm space-y-1.5"
                        style={{
                          borderColor: "var(--line)",
                          background: "var(--paper-raised)",
                        }}
                      >
                        <div
                          className="text-xs font-mono uppercase tracking-wide"
                          style={{ color: "var(--ink-soft)" }}
                        >
                          {srcMeta?.name ?? sample.source_id}
                        </div>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-start gap-2 underline underline-offset-2 decoration-1 font-medium break-words rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                          >
                            <span className="mt-0.5 shrink-0">
                              <DomainFavicon url={href} />
                            </span>
                            <span>{sample.title}</span>
                          </a>
                        ) : (
                          <div className="font-medium break-words">
                            {sample.title}
                          </div>
                        )}
                        <p className="text-xs" style={{ color: "var(--itch-high)" }}>
                          <span className="font-medium">Rejection reason: </span>
                          {sample.reason}
                        </p>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {activeTab === "audit" && (
            <section
              id="explorer-panel-audit"
              role="tabpanel"
              aria-labelledby="explorer-tab-audit"
              className="space-y-4"
            >
              <div>
                <h2 className="font-display text-2xl">
                  D. Source Retrieval Audit ({result.sources_searched.length} sources)
                </h2>
                <p className="text-sm mt-1" style={{ color: "var(--ink-soft)" }}>
                  Per-source query execution, raw counts, validation outcomes, technical limitations, and sanitized fetch errors.
                </p>
              </div>

              {result.sources_searched.length === 0 ? (
                <div
                  className="p-5 rounded-lg border text-sm"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper-raised)",
                    color: "var(--ink-soft)",
                  }}
                >
                  No external sources were queried for this analysis.
                </div>
              ) : (
                <div className="space-y-3">
                  {result.sources_searched.map((entry) => (
                    <article
                      key={entry.source_id}
                      className="p-4 rounded-lg border text-sm space-y-2"
                      style={{
                        borderColor: "var(--line)",
                        background: "var(--paper-raised)",
                      }}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h3 className="font-medium">
                          {entry.source_name}
                        </h3>
                        <span
                          className="text-xs font-mono uppercase tracking-wide px-2 py-0.5 rounded-full"
                          style={{
                            border: "1px solid var(--line)",
                            color: "var(--ink-soft)",
                          }}
                        >
                          {entry.evidence_category.replace(/_/g, " ")}
                        </span>
                      </div>

                      <div
                        className="text-xs font-mono tabular-nums flex flex-wrap gap-3"
                        style={{ color: "var(--ink)" }}
                      >
                        <span>Raw: {entry.raw_count}</span>
                        <span>Accepted: {entry.accepted_count}</span>
                        <span>Rejected: {entry.rejected_count}</span>
                        {typeof entry.skipped_count === "number" &&
                          entry.skipped_count > 0 && (
                            <span>Capped/Skipped: {entry.skipped_count}</span>
                          )}
                      </div>

                      <div className="text-xs break-words" style={{ color: "var(--ink-soft)" }}>
                        <span className="font-medium" style={{ color: "var(--ink)" }}>
                          Queries executed:{" "}
                        </span>
                        {entry.queries_executed.length > 0
                          ? entry.queries_executed.join(" | ")
                          : "none"}
                      </div>

                      <div className="text-xs break-words" style={{ color: "var(--ink-soft)" }}>
                        <span className="font-medium" style={{ color: "var(--ink)" }}>
                          Technical limitations:{" "}
                        </span>
                        {entry.limitations}
                      </div>

                      {entry.error && (
                        <div className="text-xs break-words" style={{ color: "var(--itch-high)" }}>
                          <span className="font-medium">Error: </span>
                          {entry.error}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {activeTab === "coverage" && (
            <section
              id="explorer-panel-coverage"
              role="tabpanel"
              aria-labelledby="explorer-tab-coverage"
              className="space-y-8"
            >
              <div className="space-y-4">
                <div>
                  <h2 className="font-display text-2xl">
                    E. Geographic Exclusions &amp; Coverage Gaps
                  </h2>
                  <p className="text-sm mt-1" style={{ color: "var(--ink-soft)" }}>
                    Source eligibility, primary/secondary domain routing, cross-domain fallbacks, and sources excluded for geographic mismatch.
                  </p>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                  <div
                    className="p-4 rounded-lg border space-y-2.5"
                    style={{
                      borderColor: "var(--line)",
                      background: "var(--paper-raised)",
                    }}
                  >
                    <h3 className="font-mono font-medium uppercase tracking-wide">
                      Coverage &amp; Selected Sources
                    </h3>

                    {diagCoverage && (
                      <div style={{ color: "var(--ink-soft)" }}>
                        <span className="font-medium" style={{ color: "var(--ink)" }}>
                          Primary domain tiers:{" "}
                        </span>
                        Authoritative ({COVERAGE_TIER_LABEL[diagCoverage.primary_domain_coverage.authoritative]}) · UX (
                        {COVERAGE_TIER_LABEL[diagCoverage.primary_domain_coverage.user_experience]})
                      </div>
                    )}

                    <div style={{ color: "var(--ink-soft)" }}>
                      <span className="font-medium" style={{ color: "var(--ink)" }}>
                        Available authoritative:{" "}
                      </span>
                      {availableAuth.length > 0
                        ? availableAuth.map((s) => s.name).join(", ")
                        : "None"}
                    </div>

                    <div style={{ color: "var(--ink-soft)" }}>
                      <span className="font-medium" style={{ color: "var(--ink)" }}>
                        Available user-experience:{" "}
                      </span>
                      {availableUx.length > 0
                        ? availableUx.map((s) => s.name).join(", ")
                        : "None"}
                    </div>

                    <div style={{ color: "var(--ink-soft)" }}>
                      <span className="font-medium" style={{ color: "var(--ink)" }}>
                        Selected sources:{" "}
                      </span>
                      {selectedSources.length > 0
                        ? selectedSources
                            .map((s) => `${s.name} [${s.scope.replace(/_/g, " ")}]`)
                            .join(", ")
                        : "None"}
                    </div>

                    {secondaryCoverage && (
                      <div style={{ color: "var(--ink-soft)" }}>
                        <span className="font-medium" style={{ color: "var(--ink)" }}>
                          Secondary domains covered:{" "}
                        </span>
                        {secondaryCoverage.covered_domains.length > 0
                          ? `${secondaryCoverage.covered_domains.join(", ")} (Auth: ${secondaryCoverage.authoritative_sources.join(", ") || "none"}; UX: ${secondaryCoverage.user_experience_sources.join(", ") || "none"})`
                          : "None"}
                      </div>
                    )}

                    <div style={{ color: "var(--ink-soft)" }}>
                      <span className="font-medium" style={{ color: "var(--ink)" }}>
                        Cross-domain fallback:{" "}
                      </span>
                      {fallbackUsed
                        ? `Used (${fallbackSources.join(", ") || "yes"})`
                        : "Not used"}
                    </div>
                  </div>

                  <div
                    className="p-4 rounded-lg border space-y-3"
                    style={{
                      borderColor: "var(--line)",
                      background: "var(--paper-raised)",
                    }}
                  >
                    <div>
                      <h3 className="font-mono font-medium uppercase tracking-wide mb-1">
                        Geographic Exclusions ({excludedGeo.length})
                      </h3>
                      {excludedGeo.length === 0 ? (
                        <p style={{ color: "var(--ink-soft)" }}>
                          No eligible sources were excluded due to geographic constraints.
                        </p>
                      ) : (
                        <ul className="space-y-1" style={{ color: "var(--ink-soft)" }}>
                          {excludedGeo.map((ex, i) => {
                            const srcMeta = getSourceById(ex.source_id);
                            return (
                              <li key={`${ex.source_id}-${i}`}>
                                <span className="font-medium" style={{ color: "var(--ink)" }}>
                                  {srcMeta?.name ?? ex.source_id}:{" "}
                                </span>
                                {ex.reason}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>

                    <div>
                      <h3 className="font-mono font-medium uppercase tracking-wide mb-1">
                        Coverage Gaps ({coverageGaps.length})
                      </h3>
                      {coverageGaps.length === 0 ? (
                        <p style={{ color: "var(--ink-soft)" }}>
                          No coverage gaps reported for this domain and geography.
                        </p>
                      ) : (
                        <ul
                          className="list-disc pl-5 space-y-1"
                          style={{ color: "var(--ink-soft)" }}
                        >
                          {coverageGaps.map((gap, i) => (
                            <li key={i}>{gap}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <SourceRegistryView />
            </section>
          )}
        </div>
      )}
    </main>
  );
}
