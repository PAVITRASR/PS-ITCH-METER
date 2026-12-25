"use client";

import { useState } from "react";
import Link from "next/link";
import { COVERAGE_TIER_LABEL } from "@/lib/analysisUi";
import type { AnalysisResult } from "@/lib/evidence/types";

export default function DiagnosticsPanel({
  result,
}: {
  result: AnalysisResult;
}) {
  const [expanded, setExpanded] = useState(false);
  const diag = result.diagnostics;
  const auditPanelId = "analyzer-diagnostics-details";

  return (
    <section
      aria-label="Source coverage and pipeline diagnostics"
      className="p-5 sm:p-6 rounded-xl border border-black/10 text-[13px] transition-all duration-200 hover:border-black/20 hover:shadow-sm"
      style={{
        background: "var(--paper-raised)",
      }}
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-2.5 flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="font-mono text-[13px] font-semibold uppercase tracking-wide">
              Pipeline Telemetry Strip
            </h3>
            {diag.retrieval.failures.length > 0 && (
              <span
                className="px-2.5 py-0.5 rounded-full font-mono text-[13px] font-medium border"
                style={{
                  borderColor: "var(--itch-high)",
                  color: "var(--itch-high)",
                  background: "var(--paper)",
                }}
              >
                {diag.retrieval.failures.length} source failure
                {diag.retrieval.failures.length === 1 ? "" : "s"}
              </span>
            )}
          </div>

          <div
            className="flex flex-wrap items-center gap-2 font-mono tabular-nums"
            style={{ color: "var(--ink-soft)" }}
          >
            <span
              className="px-2.5 py-1 rounded-md border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <strong style={{ color: "var(--ink)" }}>Auth:</strong>{" "}
              {COVERAGE_TIER_LABEL[diag.source_coverage.primary_domain_coverage.authoritative]}
            </span>
            <span
              className="px-2.5 py-1 rounded-md border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <strong style={{ color: "var(--ink)" }}>UX:</strong>{" "}
              {COVERAGE_TIER_LABEL[diag.source_coverage.primary_domain_coverage.user_experience]}
            </span>
            <span
              className="px-2.5 py-1 rounded-md border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <strong style={{ color: "var(--ink)" }}>Retrieval:</strong>{" "}
              {diag.retrieval.sources_succeeded}/{diag.retrieval.sources_attempted} sources ·{" "}
              {diag.retrieval.total_raw_candidates} raw
            </span>
            <span
              className="px-2.5 py-1 rounded-md border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <strong style={{ color: "var(--ink)" }}>Validation:</strong>{" "}
              {diag.validation.accepted_authoritative_count}A +{" "}
              {diag.validation.accepted_user_experience_count}UX accepted ·{" "}
              {diag.validation.rejected_count} rejected
              {diag.validation.skipped_due_to_eval_cap > 0
                ? ` · ${diag.validation.skipped_due_to_eval_cap} capped`
                : ""}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-controls={auditPanelId}
            className="min-h-[40px] px-4 py-2 rounded-full text-[13px] font-medium border border-black/15 transition-all duration-200 hover:border-black/30 hover:bg-black/[0.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ background: "var(--paper)", color: "var(--ink)" }}
          >
            {expanded
              ? "Hide audit log"
              : `Expand audit log (${result.sources_searched.length} sources)`}
          </button>

          <Link
            href="/sources"
            className="px-2 py-1.5 text-[13px] font-medium underline underline-offset-4 decoration-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ color: "var(--ink)" }}
          >
            Evidence Explorer →
          </Link>
        </div>
      </div>

      {expanded && (
        <div
          id={auditPanelId}
          className="mt-5 pt-4 border-t border-black/10 space-y-3.5 text-[14px] leading-relaxed"
        >
          {diag.source_coverage.secondary_domain_coverage.covered_domains.length >
            0 && (
            <div style={{ color: "var(--ink-soft)" }}>
              <span className="font-semibold" style={{ color: "var(--ink)" }}>
                Secondary-domain attribution:{" "}
              </span>
              {diag.source_coverage.secondary_domain_coverage.covered_domains.join(
                ", "
              )}
              {(() => {
                const attributed = [
                  ...diag.source_coverage.secondary_domain_coverage
                    .authoritative_sources,
                  ...diag.source_coverage.secondary_domain_coverage
                    .user_experience_sources,
                ];
                return attributed.length > 0
                  ? ` (via ${attributed.join(", ")})`
                  : "";
              })()}
            </div>
          )}

          {diag.retrieval.failures.length > 0 && (
            <div className="break-words" style={{ color: "var(--itch-high)" }}>
              <span className="font-semibold">Retrieval failures: </span>
              {diag.retrieval.failures
                .map((f) => `${f.source_name}: ${f.reason}`)
                .join("; ")}
            </div>
          )}

          {diag.source_coverage.coverage_gaps.length > 0 && (
            <div className="max-w-[70ch]">
              <span className="font-semibold">Coverage gaps &amp; limitations:</span>
              <ul
                className="list-disc pl-5 mt-1 space-y-1"
                style={{ color: "var(--ink-soft)" }}
              >
                {diag.source_coverage.coverage_gaps.map((gap, i) => (
                  <li key={i}>{gap}</li>
                ))}
              </ul>
            </div>
          )}

          {diag.validation.rejection_reasons.length > 0 && (
            <div>
              <span className="font-semibold">Validation rejections: </span>
              <span style={{ color: "var(--ink-soft)" }}>
                {diag.validation.rejection_reasons
                  .slice(0, 4)
                  .map((r) => `${r.reason} (${r.count})`)
                  .join("; ")}
              </span>
            </div>
          )}

          {result.sources_searched.length > 0 && (
            <div
              className="p-4 rounded-xl border border-black/10 space-y-3 text-[13px]"
              style={{
                background: "var(--paper)",
              }}
            >
              {result.sources_searched.map((entry) => (
                <div
                  key={entry.source_id}
                  className="pb-3 border-b border-black/10 last:border-b-0 last:pb-0 min-w-0 break-words space-y-1"
                >
                  <div className="font-semibold" style={{ color: "var(--ink)" }}>
                    {entry.source_name} (
                    {entry.evidence_category.replace(/_/g, " ")})
                  </div>
                  <div className="break-words font-mono tabular-nums" style={{ color: "var(--ink-soft)" }}>
                    Queries: {entry.queries_executed.join(" | ") || "none"} ·
                    Retrieved: {entry.raw_count} · Accepted:{" "}
                    {entry.accepted_count} · Rejected: {entry.rejected_count}
                    {entry.skipped_count
                      ? ` · Capped: ${entry.skipped_count}`
                      : ""}
                  </div>
                  <div className="break-words" style={{ color: "var(--ink-soft)" }}>
                    Limitation: {entry.limitations}
                    {entry.error ? ` (Fetch error: ${entry.error})` : ""}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
