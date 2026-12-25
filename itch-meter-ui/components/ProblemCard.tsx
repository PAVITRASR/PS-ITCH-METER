"use client";

import { useState } from "react";
import DomainFavicon from "./DomainFavicon";
import ItchMeter from "./ItchMeter";
import type { ProblemStatement, RawPost } from "@/lib/supabaseClient";
import { formatDisplayHost, safeHttpUrl } from "@/lib/urlUtils";

const scopeLabels: Record<string, string> = {
  weekend: "Weekend build",
  semester: "Semester-length",
  "funded-team": "Needs a funded team",
  unknown: "Scope unclear",
};

export default function ProblemCard({
  item,
  postsById,
}: {
  item: ProblemStatement;
  postsById: Record<string, RawPost>;
}) {
  const [open, setOpen] = useState(false);
  const evidenceId = `problem-evidence-${item.id}`;
  const hasNumericScore =
    item.itch_score !== null && !Number.isNaN(item.itch_score);
  const sources = (item.source_post_ids ?? [])
    .map((id) => postsById[id])
    .filter(Boolean);

  return (
    <article
      className="p-6 rounded-xl border border-black/10 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
      style={{ background: "var(--paper-raised)" }}
    >
      <div className="flex flex-col md:flex-row md:items-start gap-5 md:gap-8">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-2.5">
            <span
              className="text-[13px] font-medium uppercase tracking-wide px-2.5 py-0.5 rounded-full border border-black/10"
              style={{ background: "var(--paper)", color: "var(--ink)" }}
            >
              {item.domain}
            </span>
            <span className="text-[13px]" style={{ color: "var(--ink-soft)" }}>
              {scopeLabels[item.scope_estimate ?? "unknown"] ?? scopeLabels.unknown}
            </span>
            <span className="text-[13px]" style={{ color: "var(--ink-soft)" }}>
              · {(item.confidence || "low")} confidence
            </span>
            <span className="text-[13px]" style={{ color: "var(--ink-soft)" }}>
              · {sources.length} source{sources.length === 1 ? "" : "s"}
            </span>
            {item.created_at && (
              <span className="text-[13px] font-mono tabular-nums" style={{ color: "var(--ink-soft)" }}>
                · {item.created_at.slice(0, 10)}
              </span>
            )}
          </div>

          <h3 className="font-display text-lg sm:text-xl font-semibold leading-snug mb-2">
            {item.title}
          </h3>

          <p className="text-[15px] leading-relaxed max-w-[70ch]" style={{ color: "var(--ink-soft)" }}>
            {item.summary}
          </p>

          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls={evidenceId}
            className="mt-3.5 inline-flex items-center px-3.5 py-1.5 rounded-full text-[13px] font-medium border border-black/15 transition-all duration-200 hover:border-black/30 hover:bg-black/[0.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ color: "var(--ink)" }}
          >
            {open ? "Hide evidence" : `Show evidence (${sources.length} source${sources.length === 1 ? "" : "s"})`}
          </button>

          {open && (
            <div
              id={evidenceId}
              className="mt-4 pl-4 border-l-2 space-y-4 text-[15px] leading-relaxed max-w-[70ch]"
              style={{ borderColor: "var(--line)" }}
            >
              <div>
                <span className="font-semibold">Gap: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.gap || "unknown"}</span>
              </div>
              <div>
                <span className="font-semibold">Existing solutions: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.existing_solutions || "unknown"}</span>
              </div>
              <div>
                <span className="font-semibold">Affected users: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.affected_users || "unknown"}</span>
              </div>
              <div>
                <span className="font-semibold">Confidence: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.confidence || "low"}</span>
              </div>

              <div>
                <span className="font-semibold block mb-2.5">Sources:</span>
                {sources.length === 0 && (
                  <span style={{ color: "var(--ink-soft)" }}>No source links available.</span>
                )}
                <ul className="space-y-3">
                  {sources.map((post) => {
                    const safeUrl = safeHttpUrl(post.url);
                    const displayHost = formatDisplayHost(safeUrl);
                    return (
                      <li key={post.id} className="space-y-1">
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={safeUrl}
                            className="font-medium underline underline-offset-2 decoration-1 break-words rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                            style={{ color: "var(--ink)" }}
                          >
                            {post.title}
                          </a>
                        ) : (
                          <span className="font-medium break-words" style={{ color: "var(--ink)" }}>
                            {post.title}
                          </span>
                        )}
                        <div className="flex flex-wrap items-center gap-2 text-[13px]" style={{ color: "var(--ink-soft)" }}>
                          <span>
                            {post.source} · {post.points} points · {post.num_comments} comments
                          </span>
                          {safeUrl && displayHost && (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={safeUrl}
                              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-mono text-[13px] border border-black/10 transition-all duration-200 hover:border-black/25 hover:shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                              style={{ background: "var(--paper)", color: "var(--ink)" }}
                            >
                              <DomainFavicon url={safeUrl} />
                              <span>{displayHost}</span>
                              <span aria-hidden="true">↗</span>
                            </a>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          )}
        </div>

        <div className="w-full md:w-48 shrink-0">
          <ItchMeter
            score={item.itch_score}
            label={`Itch score for ${item.title}`}
          />
          {!hasNumericScore && (
            <p
              className="mt-2 text-[13px] leading-snug"
              style={{ color: "var(--ink-soft)" }}
            >
              Score unavailable — validated UX evidence is missing or has not been established.
            </p>
          )}
        </div>
      </div>
    </article>
  );
}
