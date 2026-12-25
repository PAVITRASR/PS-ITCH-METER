"use client";

import { useState } from "react";
import DomainFavicon from "@/components/DomainFavicon";
import { formatDisplayHost, safeHttpUrl } from "@/lib/urlUtils";
import type { AnalysisResult, ValidatedEvidence } from "@/lib/evidence/types";

function formatExcerptProse(raw: string): string {
  return raw
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*$/gm, " ")
    .replace(/^\s*[-=*_]{3,}\s*$/gm, " ")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/\s+#{1,6}\s+/g, " ")
    .replace(/\|+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function EvidenceItemCard({ item }: { item: ValidatedEvidence }) {
  const [expanded, setExpanded] = useState(false);
  const href = safeHttpUrl(item.url);
  const displayHost = formatDisplayHost(href);
  const detailsId = `evidence-details-${item.id}`;
  const cleanExcerpt = formatExcerptProse(item.excerpt);

  return (
    <li className="pl-4 border-l-2 space-y-2" style={{ borderColor: "var(--line)" }}>
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] font-mono tabular-nums"
        style={{ color: "var(--ink-soft)" }}
      >
        <span
          className="px-2 py-0.5 rounded-full uppercase tracking-wide font-semibold border border-black/10"
          style={{ background: "var(--paper)", color: "var(--ink)" }}
        >
          {item.source_name}
        </span>
        <span>{item.source_type.replace(/_/g, " ")}</span>
        {item.published_at && <span>{item.published_at.slice(0, 10)}</span>}
        {item.freshness_note && <span>{item.freshness_note}</span>}
      </div>

      <div className="space-y-1.5">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            title={href}
            className="block text-[16px] sm:text-[17px] font-semibold leading-snug hover:underline underline-offset-2 decoration-1 break-words focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] rounded-sm"
            style={{ color: "var(--ink)" }}
          >
            {item.title}
          </a>
        ) : (
          <h4 className="text-[16px] sm:text-[17px] font-semibold leading-snug break-words">
            {item.title}
          </h4>
        )}

        {href && displayHost && (
          <div>
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={href}
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[13px] font-mono border border-black/10 transition-all duration-200 hover:border-black/25 hover:shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
              style={{ background: "var(--paper)", color: "var(--ink)" }}
            >
              <DomainFavicon url={href} />
              <span>{displayHost}</span>
              <span aria-hidden="true">↗</span>
            </a>
          </div>
        )}
      </div>

      <p
        id={detailsId}
        className={`text-[15px] leading-relaxed max-w-[70ch] ${
          expanded ? "" : "line-clamp-2"
        }`}
        style={{ color: "var(--ink-soft)" }}
      >
        {cleanExcerpt}
      </p>

      {expanded && (
        <p
          className="text-[14px] leading-relaxed max-w-[70ch] p-3 rounded-lg border border-black/10"
          style={{ background: "var(--paper)", color: "var(--ink)" }}
        >
          <span className="font-semibold">Relevance: </span>
          {item.relationship}
        </p>
      )}

      <div>
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-controls={detailsId}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[13px] font-medium border border-black/10 transition-all duration-200 hover:border-black/25 hover:bg-black/[0.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
          style={{ color: "var(--ink)" }}
        >
          {expanded ? "Hide details" : "Read details"}
        </button>
      </div>
    </li>
  );
}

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
      className="p-6 rounded-xl border border-black/10 text-[15px] transition-all duration-200 hover:border-black/20 hover:shadow-sm"
      style={{
        background: "var(--paper-raised)",
      }}
    >
      <div className="mb-5 pb-4 border-b border-black/10">
        <h3 className="font-display text-xl sm:text-2xl font-semibold">{title}</h3>
        <p className="text-[15px] mt-1.5 leading-relaxed max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
          {subtitle}
        </p>
      </div>

      {items.length === 0 ? (
        <p className="text-[15px] leading-relaxed max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
          {emptyText}
        </p>
      ) : (
        <ul className="space-y-5">
          {items.map((item) => (
            <EvidenceItemCard key={item.id} item={item} />
          ))}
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
