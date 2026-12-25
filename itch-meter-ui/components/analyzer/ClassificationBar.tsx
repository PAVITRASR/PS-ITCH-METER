"use client";

import { ANALYSIS_STATUS_META } from "@/lib/analysisUi";
import type { AnalysisResult } from "@/lib/evidence/types";

export default function ClassificationBar({
  result,
}: {
  result: AnalysisResult;
}) {
  const statusInfo = ANALYSIS_STATUS_META[result.status];

  return (
    <div
      aria-label="Classification and analysis status"
      className="flex flex-wrap items-center gap-2 text-[13px]"
    >
      <span
        className="uppercase tracking-wide px-3 py-1 rounded-full font-medium border border-black/10"
        style={{
          background: "var(--paper-raised)",
          color: "var(--ink)",
        }}
      >
        {result.classification.domain_label || result.classification.domain}
        {result.classification.subdomain
          ? ` / ${result.classification.subdomain.replace(/_/g, " ")}`
          : ""}
      </span>

      {result.classification.secondary_domains.length > 0 && (
        <span
          className="px-3 py-1 rounded-full border border-black/10"
          style={{
            background: "var(--paper-raised)",
            color: "var(--ink-soft)",
          }}
        >
          Secondary: {result.classification.secondary_domains.join(", ")}
        </span>
      )}

      <span
        className="px-3 py-1 rounded-full border border-black/10"
        style={{
          background: "var(--paper-raised)",
          color: "var(--ink-soft)",
        }}
      >
        Geo: {result.classification.geographic_context} · Confidence:{" "}
        {result.classification.confidence}
      </span>

      <span
        className="px-3 py-1 rounded-full font-medium"
        style={{
          background: "var(--ink)",
          color: "var(--paper-raised)",
        }}
      >
        {statusInfo.label}
      </span>
    </div>
  );
}
