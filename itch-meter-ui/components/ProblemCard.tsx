"use client";

import { useState } from "react";
import ItchMeter from "./ItchMeter";
import type { ProblemStatement, RawPost } from "@/lib/supabaseClient";
import { safeHttpUrl } from "@/lib/urlUtils";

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
      className="border-b py-6 first:pt-0"
      style={{ borderColor: "var(--line)" }}
    >
      <div className="flex flex-col md:flex-row md:items-start gap-4 md:gap-8">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span
              className="text-xs uppercase tracking-wide px-2 py-0.5 rounded-full"
              style={{ background: "var(--paper-raised)", color: "var(--ink-soft)", border: "1px solid var(--line)" }}
            >
              {item.domain}
            </span>
            <span className="text-xs" style={{ color: "var(--ink-soft)" }}>
              {scopeLabels[item.scope_estimate ?? "unknown"] ?? scopeLabels.unknown}
            </span>
            <span className="text-xs" style={{ color: "var(--ink-soft)" }}>
              · {(item.confidence || "low")} confidence
            </span>
            <span className="text-xs" style={{ color: "var(--ink-soft)" }}>
              · {sources.length} source{sources.length === 1 ? "" : "s"}
            </span>
            {item.created_at && (
              <span className="text-xs font-mono" style={{ color: "var(--ink-soft)" }}>
                · {item.created_at.slice(0, 10)}
              </span>
            )}
          </div>

          <h3 className="font-display text-xl md:text-2xl leading-snug mb-2">
            {item.title}
          </h3>

          <p className="text-sm leading-relaxed" style={{ color: "var(--ink-soft)" }}>
            {item.summary}
          </p>

          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls={evidenceId}
            className="mt-3 text-sm underline underline-offset-4 decoration-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ color: "var(--ink)" }}
          >
            {open ? "Hide evidence" : `Show evidence (${sources.length} source${sources.length === 1 ? "" : "s"})`}
          </button>

          {open && (
            <div
              id={evidenceId}
              className="mt-4 pl-4 border-l-2 space-y-4 text-sm"
              style={{ borderColor: "var(--line)" }}
            >
              <div>
                <span className="font-medium">Gap: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.gap || "unknown"}</span>
              </div>
              <div>
                <span className="font-medium">Existing solutions: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.existing_solutions || "unknown"}</span>
              </div>
              <div>
                <span className="font-medium">Affected users: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.affected_users || "unknown"}</span>
              </div>
              <div>
                <span className="font-medium">Confidence: </span>
                <span style={{ color: "var(--ink-soft)" }}>{item.confidence || "low"}</span>
              </div>

              <div>
                <span className="font-medium block mb-2">Sources:</span>
                {sources.length === 0 && (
                  <span style={{ color: "var(--ink-soft)" }}>No source links available.</span>
                )}
                <ul className="space-y-2">
                  {sources.map((post) => {
                    const safeUrl = safeHttpUrl(post.url);
                    return (
                      <li key={post.id}>
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline underline-offset-2 decoration-1 break-words rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
                            style={{ color: "var(--ink)" }}
                          >
                            {post.title}
                          </a>
                        ) : (
                          <span className="font-medium break-words" style={{ color: "var(--ink)" }}>
                            {post.title}
                          </span>
                        )}
                        <span className="block text-xs mt-0.5" style={{ color: "var(--ink-soft)" }}>
                          {post.source} · {post.points} points · {post.num_comments} comments
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          )}
        </div>

        <div className="w-full md:w-44 shrink-0">
          <ItchMeter
            score={item.itch_score}
            label={`Itch score for ${item.title}`}
          />
          {!hasNumericScore && (
            <p
              className="mt-1.5 text-xs leading-snug"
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
