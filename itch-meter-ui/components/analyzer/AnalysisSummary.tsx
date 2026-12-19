"use client";

import ItchMeter from "@/components/ItchMeter";
import { ANALYSIS_STATUS_META, GAP_VERDICT_HEADING } from "@/lib/analysisUi";
import type { AnalysisResult } from "@/lib/evidence/types";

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

  return (
    <section
      aria-label="Analysis verdict and UX Itch Score"
      className="grid grid-cols-1 lg:grid-cols-12 gap-6 p-5 rounded-lg border"
      style={{
        borderColor: "var(--line)",
        background: "var(--paper-raised)",
      }}
    >
      <div className="lg:col-span-8 space-y-3 text-sm">
        <div>
          <span className="font-medium">
            {GAP_VERDICT_HEADING[result.gap_verdict]}
          </span>
          <span style={{ color: "var(--ink-soft)" }}>
            {result.gap_explanation}
          </span>
        </div>

        <p className="text-xs" style={{ color: "var(--ink-soft)" }}>
          {currentStatus.description}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div>
            <span className="font-medium block text-xs uppercase tracking-wide mb-0.5">
              Existing solutions
            </span>
            <span className="text-sm" style={{ color: "var(--ink-soft)" }}>
              {result.existing_solutions}
            </span>
          </div>
          <div>
            <span className="font-medium block text-xs uppercase tracking-wide mb-0.5">
              Affected users
            </span>
            <span className="text-sm" style={{ color: "var(--ink-soft)" }}>
              {result.affected_users}
            </span>
          </div>
        </div>
      </div>

      <div
        className="lg:col-span-4 border-t lg:border-t-0 lg:border-l pt-4 lg:pt-0 lg:pl-6 flex flex-col justify-center"
        style={{ borderColor: "var(--line)" }}
      >
        <span
          className="text-xs uppercase tracking-wide font-medium mb-2"
          style={{ color: "var(--ink-soft)" }}
        >
          UX Itch Score
        </span>
        <ItchMeter score={result.itch_score} label="Analyzed UX Itch Score" />
        <p
          className="text-xs mt-2 leading-relaxed"
          style={{ color: "var(--ink-soft)" }}
        >
          {result.itch_score_note}
        </p>
      </div>
    </section>
  );
}
