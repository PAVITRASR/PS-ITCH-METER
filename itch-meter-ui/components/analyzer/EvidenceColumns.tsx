"use client";

import DomainFavicon from "@/components/DomainFavicon";
import { safeHttpUrl } from "@/lib/urlUtils";
import type { AnalysisResult, ValidatedEvidence } from "@/lib/evidence/types";

export function ValidatedEvidenceColumn({
  title,
  subtitle,
  items,
  emptyText,
}: {
  title: string;
  subtitle: string;
  items: ValidatedEvidence[];
  emptyText: string;
}) {
  return (
    <div
      className="p-5 rounded-lg border text-sm"
      style={{
        borderColor: "var(--line)",
        background: "var(--paper-raised)",
      }}
    >
      <div className="mb-4 pb-3 border-b" style={{ borderColor: "var(--line)" }}>
        <h3 className="font-display text-lg">{title}</h3>
        <p className="text-xs mt-1 leading-relaxed" style={{ color: "var(--ink-soft)" }}>
          {subtitle}
        </p>
      </div>

      {items.length === 0 ? (
        <p className="text-xs leading-relaxed" style={{ color: "var(--ink-soft)" }}>
          {emptyText}
        </p>
      ) : (
        <ul className="space-y-4">
          {items.map((item) => {
            const href = safeHttpUrl(item.url);
            return (
              <li
                key={item.id}
                className="pl-3.5 border-l-2"
                style={{ borderColor: "var(--line)" }}
              >
                <div
                  className="flex flex-wrap items-center gap-1.5 text-xs font-mono tabular-nums mb-1"
                  style={{ color: "var(--ink-soft)" }}
                >
                  <span className="uppercase tracking-wide font-medium" style={{ color: "var(--ink)" }}>
                    {item.source_name}
                  </span>
                  <span>·</span>
                  <span>{item.source_type.replace(/_/g, " ")}</span>
                  {item.published_at && (
                    <>
                      <span>·</span>
                      <span>{item.published_at.slice(0, 10)}</span>
                    </>
                  )}
                  {item.freshness_note && (
                    <>
                      <span>·</span>
                      <span>{item.freshness_note}</span>
                    </>
                  )}
                </div>

                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-start gap-2 underline underline-offset-2 decoration-1 font-medium break-words focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] rounded-sm"
                    style={{ color: "var(--ink)" }}
                  >
                    <span className="mt-0.5 shrink-0">
                      <DomainFavicon url={href} />
                    </span>
                    <span>{item.title}</span>
                  </a>
                ) : (
                  <span className="font-medium break-words">{item.title}</span>
                )}

                <p
                  className="text-xs mt-1.5 leading-relaxed"
                  style={{ color: "var(--ink-soft)" }}
                >
                  {item.excerpt}
                </p>

                <p className="text-xs mt-1.5" style={{ color: "var(--ink)" }}>
                  <span className="font-medium">Relevance: </span>
                  {item.relationship}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function EvidenceColumns({
  result,
}: {
  result: AnalysisResult;
}) {
  const diag = result.diagnostics;
  const domainName =
    result.classification.domain_label || result.classification.domain;

  return (
    <section
      aria-label="Validated evidence comparison"
      className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start"
    >
      <ValidatedEvidenceColumn
        title={`Authoritative Evidence (${result.authoritative_evidence.length})`}
        subtitle="Official filings, government publications, and peer-reviewed or policy research — indicates regulatory or domain context, never user frustration."
        items={result.authoritative_evidence}
        emptyText="No validated authoritative publications matched this problem."
      />

      <ValidatedEvidenceColumn
        title={`User-Experience Evidence (${result.user_experience_evidence.length})`}
        subtitle="Verified complaint databases, domain Q&A forums, and issue discussions — used to evaluate user frustration and calculate the UX Itch Score."
        items={result.user_experience_evidence}
        emptyText={
          diag?.source_coverage.primary_domain_coverage.user_experience ===
          "none"
            ? `No suitable user-experience source is currently registered for ${domainName}.`
            : "No validated user-experience discussions matched this problem."
        }
      />
    </section>
  );
}
