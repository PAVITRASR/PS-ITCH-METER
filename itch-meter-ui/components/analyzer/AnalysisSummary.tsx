"use client";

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

        {((result.existing_solution_items?.length ?? 0) > 0 ||
          (result.unmet_pain_items?.length ?? 0) > 0) && (
          <div
            className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t"
            style={{ borderColor: "var(--line)" }}
          >
            <div>
              <span className="font-medium block text-xs uppercase tracking-wide mb-2">
                Existing Solutions ({result.existing_solution_items?.length ?? 0})
              </span>
              {(result.existing_solution_items?.length ?? 0) === 0 ? (
                <p className="text-xs" style={{ color: "var(--ink-soft)" }}>
                  No grounded existing solutions cited.
                </p>
              ) : (
                <ul className="space-y-2.5 text-xs">
                  {result.existing_solution_items!.map((sol, idx) => (
                    <li
                      key={`${sol.name}-${idx}`}
                      className="pl-3 border-l-2 space-y-1"
                      style={{ borderColor: "var(--line)" }}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{sol.name}</span>
                        <span
                          className="px-2 py-0.5 rounded-full text-xs"
                          style={{
                            border: "1px solid var(--line)",
                            color: "var(--ink-soft)",
                          }}
                        >
                          {COVERAGE_BADGE_LABEL[sol.coverage]}
                        </span>
                      </div>
                      <p style={{ color: "var(--ink-soft)" }}>{sol.summary}</p>
                      <div className="flex flex-wrap gap-2">
                        {sol.source_urls.map((rawUrl) => {
                          const href = safeHttpUrl(rawUrl);
                          if (!href) return null;
                          return (
                            <a
                              key={href}
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline underline-offset-2 break-all rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                              style={{ color: "var(--ink)" }}
                            >
                              {href}
                            </a>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <span className="font-medium block text-xs uppercase tracking-wide mb-2">
                Unmet Pain ({result.unmet_pain_items?.length ?? 0})
              </span>
              {(result.unmet_pain_items?.length ?? 0) === 0 ? (
                <p className="text-xs" style={{ color: "var(--ink-soft)" }}>
                  No validated UX unmet-pain themes cited.
                </p>
              ) : (
                <ul className="space-y-2.5 text-xs">
                  {result.unmet_pain_items!.map((pain, idx) => (
                    <li
                      key={`${pain.theme}-${idx}`}
                      className="pl-3 border-l-2 space-y-1"
                      style={{ borderColor: "var(--line)" }}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{pain.theme}</span>
                        <span
                          className="px-2 py-0.5 rounded-full text-xs uppercase"
                          style={{
                            border: "1px solid var(--line)",
                            color: "var(--ink-soft)",
                          }}
                        >
                          {pain.severity}
                        </span>
                      </div>
                      <p style={{ color: "var(--ink-soft)" }}>{pain.summary}</p>
                      <div className="flex flex-wrap gap-2">
                        {pain.source_urls.map((rawUrl) => {
                          const href = safeHttpUrl(rawUrl);
                          if (!href) return null;
                          return (
                            <a
                              key={href}
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline underline-offset-2 break-all rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                              style={{ color: "var(--ink)" }}
                            >
                              {href}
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
