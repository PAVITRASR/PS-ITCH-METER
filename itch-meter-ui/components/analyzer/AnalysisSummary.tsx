"use client";

import DomainFavicon from "@/components/DomainFavicon";
import ItchMeter from "@/components/ItchMeter";
import { ANALYSIS_STATUS_META, GAP_VERDICT_HEADING } from "@/lib/analysisUi";
import type { AnalysisResult } from "@/lib/evidence/types";
import { safeHttpUrl } from "@/lib/urlUtils";

const COVERAGE_BADGE_LABEL: Record<
  "direct" | "adjacent" | "open_source",
  string
> = {
  direct: "Direct",
  adjacent: "Adjacent",
  open_source: "Open source",
};

const VERDICT_BADGE_META: Record<
  AnalysisResult["gap_verdict"],
  { label: string; tone: string }
> = {
  gap_found: { label: "Unmet Need Evidenced", tone: "var(--itch-low)" },
  well_served: { label: "Existing Tools Cover", tone: "var(--ink)" },
  insufficient_evidence: { label: "Insufficient Evidence", tone: "var(--itch-mid)" },
};

export default function AnalysisSummary({
  result,
}: {
  result: AnalysisResult;
}) {
  const currentStatus = ANALYSIS_STATUS_META[result.status];

  if (result.status === "ambiguous") {
    return (
      <section
        aria-label="Clarification required"
        className="p-5 rounded-lg border text-sm space-y-2"
        style={{
          borderColor: "var(--line)",
          background: "var(--paper-raised)",
        }}
      >
        <p className="font-medium">
          Clarification needed before searching sources
        </p>
        <p style={{ color: "var(--ink-soft)" }}>
          {result.classification.reasoning}
        </p>
        {result.classification.clarification_questions.length > 0 && (
          <ul
            className="list-disc pl-5 space-y-1"
            style={{ color: "var(--ink-soft)" }}
          >
            {result.classification.clarification_questions.map((q, idx) => (
              <li key={idx}>{q}</li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  const verdictBadge = VERDICT_BADGE_META[result.gap_verdict];
  const rawCount = result.diagnostics.retrieval.total_raw_candidates;
  const acceptedCount =
    result.diagnostics.validation.accepted_authoritative_count +
    result.diagnostics.validation.accepted_user_experience_count;
  const rejectedCount = result.diagnostics.validation.rejected_count;
  const cappedCount = result.diagnostics.validation.skipped_due_to_eval_cap;
  const solutionItems = result.existing_solution_items ?? [];
  const painItems = result.unmet_pain_items ?? [];

  return (
    <section
      aria-label="Analysis verdict, UX Itch Score, and gap matrix"
      className="space-y-4"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Bento Card: Verdict, Domain/Geo/Confidence telemetry & narrative */}
        <div
          className="lg:col-span-8 p-5 rounded-lg border flex flex-col justify-between gap-4"
          style={{
            borderColor: "var(--line)",
            background: "var(--paper-raised)",
          }}
        >
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: "var(--line)" }}>
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-mono text-xs font-medium uppercase tracking-wide border"
                style={{
                  borderColor: verdictBadge.tone,
                  color: verdictBadge.tone,
                  background: "var(--paper)",
                }}
              >
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: verdictBadge.tone }}
                />
                {verdictBadge.label}
              </span>

              <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs tabular-nums">
                <span
                  className="px-2 py-0.5 rounded-md border"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper)",
                    color: "var(--ink)",
                  }}
                >
                  {result.classification.domain_label || result.classification.domain}
                </span>
                <span
                  className="px-2 py-0.5 rounded-md border"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper)",
                    color: "var(--ink-soft)",
                  }}
                >
                  Geo: {result.classification.geographic_context}
                </span>
                <span
                  className="px-2 py-0.5 rounded-md border"
                  style={{
                    borderColor: "var(--line)",
                    background: "var(--paper)",
                    color: "var(--ink-soft)",
                  }}
                >
                  Conf: {result.classification.confidence}
                </span>
              </div>
            </div>

            <div className="leading-relaxed">
              <span className="font-medium">
                {GAP_VERDICT_HEADING[result.gap_verdict]}
              </span>
              <span style={{ color: "var(--ink-soft)" }}>
                {result.gap_explanation}
              </span>
            </div>

            <p className="text-xs leading-relaxed" style={{ color: "var(--ink-soft)" }}>
              {currentStatus.description}
            </p>
          </div>

          <div
            className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t"
            style={{ borderColor: "var(--line)" }}
          >
            <div>
              <span className="font-mono font-medium block text-xs uppercase tracking-wide mb-0.5">
                Existing solutions
              </span>
              <span className="text-sm break-words" style={{ color: "var(--ink-soft)" }}>
                {result.existing_solutions}
              </span>
            </div>
            <div>
              <span className="font-mono font-medium block text-xs uppercase tracking-wide mb-0.5">
                Affected users
              </span>
              <span className="text-sm break-words" style={{ color: "var(--ink-soft)" }}>
                {result.affected_users}
              </span>
            </div>
          </div>
        </div>

        {/* Right Bento Card: Semicircular Arc Gauge + Monospace Pipeline Counters */}
        <div
          className="lg:col-span-4 p-5 rounded-lg border flex flex-col justify-between gap-4"
          style={{
            borderColor: "var(--line)",
            background: "var(--paper-raised)",
          }}
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <span
                className="font-mono text-xs uppercase tracking-wider font-medium"
                style={{ color: "var(--ink-soft)" }}
              >
                UX Itch Score
              </span>
              <span
                className="font-mono text-xs tabular-nums"
                style={{ color: "var(--ink-soft)" }}
              >
                {result.user_experience_evidence.length} UX source
                {result.user_experience_evidence.length === 1 ? "" : "s"}
              </span>
            </div>

            <ItchMeter
              score={result.itch_score}
              label="Analyzed UX Itch Score"
              variant="arc"
            />

            <p
              className="text-xs mt-3 leading-relaxed text-center"
              style={{ color: "var(--ink-soft)" }}
            >
              {result.itch_score_note}
            </p>
          </div>

          <dl
            className="grid grid-cols-4 gap-1.5 pt-3 border-t text-center font-mono tabular-nums"
            style={{ borderColor: "var(--line)" }}
          >
            <div
              className="p-2 rounded-md border"
              style={{ borderColor: "var(--line)", background: "var(--paper)" }}
            >
              <dt className="text-xs uppercase" style={{ color: "var(--ink-soft)" }}>
                Raw
              </dt>
              <dd className="text-sm font-medium mt-0.5">{rawCount}</dd>
            </div>
            <div
              className="p-2 rounded-md border"
              style={{ borderColor: "var(--line)", background: "var(--paper)" }}
            >
              <dt className="text-xs uppercase" style={{ color: "var(--ink-soft)" }}>
                Accept
              </dt>
              <dd className="text-sm font-medium mt-0.5" style={{ color: "var(--itch-low)" }}>
                {acceptedCount}
              </dd>
            </div>
            <div
              className="p-2 rounded-md border"
              style={{ borderColor: "var(--line)", background: "var(--paper)" }}
            >
              <dt className="text-xs uppercase" style={{ color: "var(--ink-soft)" }}>
                Reject
              </dt>
              <dd className="text-sm font-medium mt-0.5" style={{ color: "var(--itch-high)" }}>
                {rejectedCount}
              </dd>
            </div>
            <div
              className="p-2 rounded-md border"
              style={{ borderColor: "var(--line)", background: "var(--paper)" }}
            >
              <dt className="text-xs uppercase" style={{ color: "var(--ink-soft)" }}>
                Capped
              </dt>
              <dd className="text-sm font-medium mt-0.5">{cappedCount}</dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Side-by-side Existing Solutions vs Unmet Pain Gap Matrix */}
      {(solutionItems.length > 0 || painItems.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div
            className="p-5 rounded-lg border space-y-3"
            style={{
              borderColor: "var(--line)",
              background: "var(--paper-raised)",
            }}
          >
            <div
              className="flex items-center justify-between gap-2 pb-2.5 border-b"
              style={{ borderColor: "var(--line)" }}
            >
              <span className="font-mono text-xs uppercase tracking-wider font-medium">
                Existing Solutions Matrix
              </span>
              <span
                className="font-mono text-xs tabular-nums"
                style={{ color: "var(--ink-soft)" }}
              >
                {solutionItems.length} cited
              </span>
            </div>

            {solutionItems.length === 0 ? (
              <p className="text-xs" style={{ color: "var(--ink-soft)" }}>
                No grounded existing solutions cited.
              </p>
            ) : (
              <ul className="space-y-3 text-xs">
                {solutionItems.map((sol, idx) => (
                  <li
                    key={`${sol.name}-${idx}`}
                    className="pl-3 border-l-2 space-y-1.5"
                    style={{ borderColor: "var(--line)" }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-sm">{sol.name}</span>
                      <span
                        className="px-2 py-0.5 rounded-full text-xs font-mono"
                        style={{
                          border: "1px solid var(--line)",
                          background: "var(--paper)",
                          color: "var(--ink-soft)",
                        }}
                      >
                        {COVERAGE_BADGE_LABEL[sol.coverage]}
                      </span>
                    </div>
                    <p className="leading-relaxed" style={{ color: "var(--ink-soft)" }}>
                      {sol.summary}
                    </p>
                    <div className="flex flex-col gap-1">
                      {sol.source_urls.map((rawUrl) => {
                        const href = safeHttpUrl(rawUrl);
                        if (!href) return null;
                        return (
                          <a
                            key={href}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 underline underline-offset-2 break-all rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                            style={{ color: "var(--ink)" }}
                          >
                            <DomainFavicon url={href} />
                            <span>{href}</span>
                          </a>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div
            className="p-5 rounded-lg border space-y-3"
            style={{
              borderColor: "var(--line)",
              background: "var(--paper-raised)",
            }}
          >
            <div
              className="flex items-center justify-between gap-2 pb-2.5 border-b"
              style={{ borderColor: "var(--line)" }}
            >
              <span className="font-mono text-xs uppercase tracking-wider font-medium">
                Unmet Pain Matrix
              </span>
              <span
                className="font-mono text-xs tabular-nums"
                style={{ color: "var(--ink-soft)" }}
              >
                {painItems.length} theme{painItems.length === 1 ? "" : "s"}
              </span>
            </div>

            {painItems.length === 0 ? (
              <p className="text-xs" style={{ color: "var(--ink-soft)" }}>
                No validated UX unmet-pain themes cited.
              </p>
            ) : (
              <ul className="space-y-3 text-xs">
                {painItems.map((pain, idx) => (
                  <li
                    key={`${pain.theme}-${idx}`}
                    className="pl-3 border-l-2 space-y-1.5"
                    style={{ borderColor: "var(--line)" }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-sm">{pain.theme}</span>
                      <span
                        className="px-2 py-0.5 rounded-full text-xs font-mono uppercase"
                        style={{
                          border: "1px solid var(--line)",
                          background: "var(--paper)",
                          color: "var(--ink-soft)",
                        }}
                      >
                        {pain.severity}
                      </span>
                    </div>
                    <p className="leading-relaxed" style={{ color: "var(--ink-soft)" }}>
                      {pain.summary}
                    </p>
                    <div className="flex flex-col gap-1">
                      {pain.source_urls.map((rawUrl) => {
                        const href = safeHttpUrl(rawUrl);
                        if (!href) return null;
                        return (
                          <a
                            key={href}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 underline underline-offset-2 break-all rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                            style={{ color: "var(--ink)" }}
                          >
                            <DomainFavicon url={href} />
                            <span>{href}</span>
                          </a>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
