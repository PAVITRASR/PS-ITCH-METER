"use client";

import { useEffect, useState } from "react";
import DomainFavicon from "@/components/DomainFavicon";
import ItchMeter from "@/components/ItchMeter";
import { ANALYSIS_STATUS_META, GAP_VERDICT_HEADING } from "@/lib/analysisUi";
import type { AnalysisResult } from "@/lib/evidence/types";
import { formatDisplayHost, safeHttpUrl } from "@/lib/urlUtils";

function buildMarkdownSummary(
  result: AnalysisResult,
  statement?: string | null
): string {
  const verdictLabel = VERDICT_BADGE_META[result.gap_verdict].label;
  const statusLabel = ANALYSIS_STATUS_META[result.status].label;
  const domainText =
    result.classification.domain_label || result.classification.domain;
  const scoreText =
    result.itch_score !== null && !Number.isNaN(result.itch_score)
      ? `${Math.round(result.itch_score)}/100`
      : "N/A";

  const citedUrls = new Set<string>();
  const citedLines: string[] = [];
  const pushUrl = (rawUrl: string, title?: string) => {
    const safe = safeHttpUrl(rawUrl);
    if (!safe || citedUrls.has(safe)) return;
    citedUrls.add(safe);
    citedLines.push(title ? `- [${title}](${safe})` : `- ${safe}`);
  };

  for (const item of result.user_experience_evidence) {
    pushUrl(item.url, item.title);
  }
  for (const item of result.authoritative_evidence) {
    pushUrl(item.url, item.title);
  }
  for (const sol of result.existing_solution_items ?? []) {
    for (const u of sol.source_urls) pushUrl(u, sol.name);
  }
  for (const pain of result.unmet_pain_items ?? []) {
    for (const u of pain.source_urls) pushUrl(u, pain.theme);
  }

  const lines = [
    "## PS ITCH METER — Analysis Summary",
    ...(statement ? [`**Problem Statement:** ${statement.trim()}`] : []),
    `**Verdict:** ${verdictLabel}`,
    `**Domain / Geography:** ${domainText} · ${result.classification.geographic_context} (Confidence: ${result.classification.confidence})`,
    `**UX Itch Score:** ${scoreText} — ${result.itch_score_note}`,
    `**Evidence Status:** ${statusLabel}`,
    `**Gap Assessment:** ${result.gap_explanation}`,
    `**Existing Solutions:** ${result.existing_solutions}`,
    `**Affected Users:** ${result.affected_users}`,
  ];

  if (citedLines.length > 0) {
    lines.push("", "### Cited Sources", ...citedLines);
  }

  return lines.join("\n");
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return ok;
}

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

function SourceHostChip({ rawUrl }: { rawUrl: string }) {
  const href = safeHttpUrl(rawUrl);
  const displayHost = formatDisplayHost(href);
  if (!href || !displayHost) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={href}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[13px] font-mono border border-black/10 transition-all duration-200 hover:border-black/25 hover:shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
      style={{ background: "var(--paper)", color: "var(--ink)" }}
    >
      <DomainFavicon url={href} />
      <span>{displayHost}</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}

export default function AnalysisSummary({
  result,
  statement,
}: {
  result: AnalysisResult;
  statement?: string | null;
}) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const currentStatus = ANALYSIS_STATUS_META[result.status];

  useEffect(() => {
    if (copyStatus === "idle") return;
    const timer = window.setTimeout(() => setCopyStatus("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  const handleCopySummary = async () => {
    const markdown = buildMarkdownSummary(result, statement);
    const ok = await copyTextWithFallback(markdown);
    setCopyStatus(ok ? "copied" : "failed");
  };

  if (result.status === "ambiguous") {
    return (
      <section
        aria-label="Clarification required"
        className="p-6 rounded-xl border border-black/10 text-[15px] leading-relaxed space-y-2.5"
        style={{
          background: "var(--paper-raised)",
        }}
      >
        <p className="font-semibold text-[17px]">
          Clarification needed before searching sources
        </p>
        <p className="max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
          {result.classification.reasoning}
        </p>
        {result.classification.clarification_questions.length > 0 && (
          <ul
            className="list-disc pl-5 space-y-1 max-w-[70ch]"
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
      className="space-y-5"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Bento Card: Verdict, Domain/Geo/Confidence telemetry & narrative */}
        <div
          className="lg:col-span-8 p-6 rounded-xl border border-black/10 flex flex-col justify-between gap-5 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
          style={{
            background: "var(--paper-raised)",
          }}
        >
          <div className="space-y-3.5 text-[15px]">
            <div className="flex flex-wrap items-center justify-between gap-2.5 pb-3.5 border-b border-black/10">
              <span
                className="inline-flex items-center gap-2 px-3 py-1 rounded-full font-mono text-[13px] font-semibold uppercase tracking-wide border"
                style={{
                  borderColor: verdictBadge.tone,
                  color: verdictBadge.tone,
                  background: "var(--paper)",
                }}
              >
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full"
                  style={{ background: verdictBadge.tone }}
                />
                {verdictBadge.label}
              </span>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[13px] tabular-nums">
                <span
                  className="px-2.5 py-0.5 rounded-md border border-black/10"
                  style={{
                    background: "var(--paper)",
                    color: "var(--ink)",
                  }}
                >
                  {result.classification.domain_label || result.classification.domain}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopySummary()}
                  aria-live="polite"
                  className="px-3 py-1 rounded-full font-sans text-[13px] font-medium border border-black/15 transition-all duration-200 hover:border-black/30 hover:bg-black/[0.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                  style={{
                    background:
                      copyStatus === "copied" ? "var(--ink)" : "var(--paper)",
                    color:
                      copyStatus === "copied"
                        ? "var(--paper-raised)"
                        : copyStatus === "failed"
                          ? "var(--itch-high)"
                          : "var(--ink)",
                  }}
                >
                  {copyStatus === "copied"
                    ? "Copied"
                    : copyStatus === "failed"
                      ? "Copy failed"
                      : "Copy summary"}
                </button>
              </div>
            </div>

            <div className="leading-relaxed max-w-[70ch]">
              <span className="font-semibold">
                {GAP_VERDICT_HEADING[result.gap_verdict]}
              </span>
              <span style={{ color: "var(--ink-soft)" }}>
                {result.gap_explanation}
              </span>
            </div>

            <p className="text-[13px] leading-relaxed max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
              {currentStatus.description}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-black/10">
            <div>
              <span className="font-mono font-semibold block text-[13px] uppercase tracking-wide mb-1">
                Existing solutions
              </span>
              <span className="text-[15px] leading-relaxed break-words" style={{ color: "var(--ink-soft)" }}>
                {result.existing_solutions}
              </span>
            </div>
            <div>
              <span className="font-mono font-semibold block text-[13px] uppercase tracking-wide mb-1">
                Affected users
              </span>
              <span className="text-[15px] leading-relaxed break-words" style={{ color: "var(--ink-soft)" }}>
                {result.affected_users}
              </span>
            </div>
          </div>
        </div>

        {/* Right Bento Card: Semicircular Arc Gauge + Monospace Pipeline Counters */}
        <div
          className="lg:col-span-4 p-6 rounded-xl border border-black/10 flex flex-col justify-between gap-5 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
          style={{
            background: "var(--paper-raised)",
          }}
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <span
                className="font-mono text-[13px] uppercase tracking-wider font-semibold"
                style={{ color: "var(--ink-soft)" }}
              >
                UX Itch Score
              </span>
              <span
                className="font-mono text-[13px] tabular-nums"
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
              className="text-[13px] mt-3 leading-relaxed text-center"
              style={{ color: "var(--ink-soft)" }}
            >
              {result.itch_score_note}
            </p>
          </div>

          <dl className="grid grid-cols-4 gap-2 pt-4 border-t border-black/10 text-center font-mono tabular-nums">
            <div
              className="p-2.5 rounded-lg border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <dt className="text-[13px] uppercase" style={{ color: "var(--ink-soft)" }}>
                Raw
              </dt>
              <dd className="text-base font-semibold mt-0.5">{rawCount}</dd>
            </div>
            <div
              className="p-2.5 rounded-lg border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <dt className="text-[13px] uppercase" style={{ color: "var(--ink-soft)" }}>
                Accept
              </dt>
              <dd className="text-base font-semibold mt-0.5" style={{ color: "var(--itch-low)" }}>
                {acceptedCount}
              </dd>
            </div>
            <div
              className="p-2.5 rounded-lg border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <dt className="text-[13px] uppercase" style={{ color: "var(--ink-soft)" }}>
                Reject
              </dt>
              <dd className="text-base font-semibold mt-0.5" style={{ color: "var(--itch-high)" }}>
                {rejectedCount}
              </dd>
            </div>
            <div
              className="p-2.5 rounded-lg border border-black/10"
              style={{ background: "var(--paper)" }}
            >
              <dt className="text-[13px] uppercase" style={{ color: "var(--ink-soft)" }}>
                Capped
              </dt>
              <dd className="text-base font-semibold mt-0.5">{cappedCount}</dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Side-by-side Existing Solutions vs Unmet Pain Gap Matrix */}
      {(solutionItems.length > 0 || painItems.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
          <div
            className="p-6 rounded-xl border border-black/10 space-y-4 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
            style={{
              background: "var(--paper-raised)",
            }}
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-black/10">
              <h3 className="font-display text-lg font-semibold">
                Existing Solutions Matrix
              </h3>
              <span
                className="font-mono text-[13px] tabular-nums"
                style={{ color: "var(--ink-soft)" }}
              >
                {solutionItems.length} cited
              </span>
            </div>

            {solutionItems.length === 0 ? (
              <p className="text-[15px] leading-relaxed" style={{ color: "var(--ink-soft)" }}>
                No grounded existing solutions cited.
              </p>
            ) : (
              <ul className="space-y-4">
                {solutionItems.map((sol, idx) => (
                  <li
                    key={`${sol.name}-${idx}`}
                    className="pl-3.5 border-l-2 space-y-2"
                    style={{ borderColor: "var(--line)" }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[16px] leading-snug">{sol.name}</span>
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[13px] font-mono border border-black/10"
                        style={{
                          background: "var(--paper)",
                          color: "var(--ink-soft)",
                        }}
                      >
                        {COVERAGE_BADGE_LABEL[sol.coverage]}
                      </span>
                    </div>
                    <p className="text-[15px] leading-relaxed max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
                      {sol.summary}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {sol.source_urls.map((rawUrl) => (
                        <SourceHostChip key={rawUrl} rawUrl={rawUrl} />
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div
            className="p-6 rounded-xl border border-black/10 space-y-4 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
            style={{
              background: "var(--paper-raised)",
            }}
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-black/10">
              <h3 className="font-display text-lg font-semibold">
                Unmet Pain Matrix
              </h3>
              <span
                className="font-mono text-[13px] tabular-nums"
                style={{ color: "var(--ink-soft)" }}
              >
                {painItems.length} theme{painItems.length === 1 ? "" : "s"}
              </span>
            </div>

            {painItems.length === 0 ? (
              <p className="text-[15px] leading-relaxed" style={{ color: "var(--ink-soft)" }}>
                No validated UX unmet-pain themes cited.
              </p>
            ) : (
              <ul className="space-y-4">
                {painItems.map((pain, idx) => (
                  <li
                    key={`${pain.theme}-${idx}`}
                    className="pl-3.5 border-l-2 space-y-2"
                    style={{ borderColor: "var(--line)" }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[16px] leading-snug">{pain.theme}</span>
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[13px] font-mono uppercase border border-black/10"
                        style={{
                          background: "var(--paper)",
                          color: "var(--ink-soft)",
                        }}
                      >
                        {pain.severity}
                      </span>
                    </div>
                    <p className="text-[15px] leading-relaxed max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
                      {pain.summary}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {pain.source_urls.map((rawUrl) => (
                        <SourceHostChip key={rawUrl} rawUrl={rawUrl} />
                      ))}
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
