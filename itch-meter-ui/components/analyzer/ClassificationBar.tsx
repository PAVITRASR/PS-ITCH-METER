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
      className="flex flex-wrap items-center gap-2 text-xs"
    >
      <span
        className="uppercase tracking-wide px-2.5 py-1 rounded-full font-medium"
        style={{
          background: "var(--paper-raised)",
          color: "var(--ink)",
          border: "1px solid var(--line)",
        }}
      >
        {result.classification.domain_label || result.classification.domain}
        {result.classification.subdomain
          ? ` / ${result.classification.subdomain.replace(/_/g, " ")}`
          : ""}
      </span>

      {result.classification.secondary_domains.length > 0 && (
        <span
          className="px-2.5 py-1 rounded-full"
          style={{
            background: "var(--paper-raised)",
            color: "var(--ink-soft)",
            border: "1px solid var(--line)",
          }}
        >
          Secondary: {result.classification.secondary_domains.join(", ")}
        </span>
      )}

      <span
        className="px-2.5 py-1 rounded-full"
        style={{
          background: "var(--paper-raised)",
          color: "var(--ink-soft)",
          border: "1px solid var(--line)",
        }}
      >
        Geo: {result.classification.geographic_context} · Confidence:{" "}
        {result.classification.confidence}
      </span>

      <span
        className="px-2.5 py-1 rounded-full font-medium"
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
