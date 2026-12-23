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
  const [showAudit, setShowAudit] = useState(false);
  const diag = result.diagnostics;
  const auditPanelId = "analyzer-retrieval-audit-log";

  return (
    <section
      aria-label="Source coverage and pipeline diagnostics"
      className="p-5 rounded-lg border text-xs space-y-3"
      style={{
        borderColor: "var(--line)",
        background: "var(--paper-raised)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium uppercase tracking-wide">
          Source Coverage &amp; Pipeline Diagnostics
        </h3>
        <Link
          href="/sources"
          className="underline underline-offset-4 decoration-1 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] rounded-sm"
          style={{ color: "var(--ink)" }}
        >
          Inspect in Evidence Explorer →
        </Link>
      </div>

      <div
        className="grid grid-cols-1 md:grid-cols-2 gap-2.5"
        style={{ color: "var(--ink-soft)" }}
      >
        <div>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Authoritative coverage:{" "}
          </span>
          {COVERAGE_TIER_LABEL[diag.source_coverage.primary_domain_coverage.authoritative]}
        </div>
        <div>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            User-experience coverage:{" "}
          </span>
          {COVERAGE_TIER_LABEL[diag.source_coverage.primary_domain_coverage.user_experience]}
        </div>
        <div>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Retrieval:{" "}
          </span>
          {diag.retrieval.sources_attempted} attempted ·{" "}
          {diag.retrieval.sources_succeeded} succeeded ·{" "}
          {diag.retrieval.sources_failed} failed ·{" "}
          {diag.retrieval.total_raw_candidates} raw candidates
        </div>
        <div>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Validation:{" "}
          </span>
          {diag.validation.accepted_authoritative_count} authoritative +{" "}
          {diag.validation.accepted_user_experience_count} UX accepted ·{" "}
          {diag.validation.rejected_count} rejected
          {diag.validation.skipped_due_to_eval_cap > 0
            ? ` · ${diag.validation.skipped_due_to_eval_cap} capped`
            : ""}
        </div>
      </div>

      {diag.source_coverage.secondary_domain_coverage.covered_domains.length >
        0 && (
        <div style={{ color: "var(--ink-soft)" }}>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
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
          <span className="font-medium">Retrieval failures: </span>
          {diag.retrieval.failures
            .map((f) => `${f.source_name}: ${f.reason}`)
            .join("; ")}
        </div>
      )}

      {diag.source_coverage.coverage_gaps.length > 0 && (
        <div>
          <span className="font-medium">Coverage gaps &amp; limitations:</span>
          <ul
            className="list-disc pl-5 mt-1 space-y-0.5"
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
          <span className="font-medium">Validation rejections: </span>
          <span style={{ color: "var(--ink-soft)" }}>
            {diag.validation.rejection_reasons
              .slice(0, 4)
              .map((r) => `${r.reason} (${r.count})`)
              .join("; ")}
          </span>
        </div>
      )}

      {result.sources_searched.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setShowAudit(!showAudit)}
            aria-expanded={showAudit}
            aria-controls={auditPanelId}
            className="text-xs underline underline-offset-4 decoration-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ color: "var(--ink-soft)" }}
          >
            {showAudit
              ? "Hide per-source retrieval log"
              : `Show per-source retrieval log (${result.sources_searched.length} sources searched)`}
          </button>

          {showAudit && (
            <div
              id={auditPanelId}
              className="mt-3 p-3 rounded-lg border space-y-2"
              style={{
                borderColor: "var(--line)",
                background: "var(--paper)",
              }}
            >
              {result.sources_searched.map((entry) => (
                <div
                  key={entry.source_id}
                  className="pb-2 border-b last:border-b-0 last:pb-0 min-w-0 break-words space-y-1"
                  style={{ borderColor: "var(--line)" }}
                >
                  <div className="font-medium">
                    {entry.source_name} (
                    {entry.evidence_category.replace(/_/g, " ")})
                  </div>
                  <div className="break-words" style={{ color: "var(--ink-soft)" }}>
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
