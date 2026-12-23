"use client";

import type { BusinessIdea } from "@/lib/analysisUi";

export default function SpeculativeIdeasPanel({
  hasValidatedUx,
  ideas,
  ideasLoading,
  ideasError,
  ideasRateLimited = false,
  ideasServiceUnavailable = false,
  ideasRetrySecondsLeft = null,
  onGenerate,
}: {
  hasValidatedUx: boolean;
  ideas: BusinessIdea[] | null;
  ideasLoading: boolean;
  ideasError: string | null;
  ideasRateLimited?: boolean;
  ideasServiceUnavailable?: boolean;
  ideasRetrySecondsLeft?: number | null;
  onGenerate: () => void;
}) {
  const coolingDown =
    ideasRateLimited &&
    ideasRetrySecondsLeft !== null &&
    ideasRetrySecondsLeft > 0;
  const buttonDisabled = ideasLoading || coolingDown;

  return (
    <section
      aria-label="Speculative business model exploration"
      className="p-5 rounded-lg border border-dashed space-y-3"
      style={{
        borderColor: "var(--line)",
        background: "var(--paper)",
      }}
    >
      <div>
        <p
          className="text-xs uppercase tracking-wide font-medium"
          style={{ color: "var(--ink-soft)" }}
        >
          Speculative Exploration — Not Validated Evidence
        </p>
        {!hasValidatedUx && (
          <p className="text-xs mt-1" style={{ color: "var(--ink-soft)" }}>
            Note: User demand is not yet validated by user-experience evidence;
            any ideas generated here are purely speculative and must not be
            treated as validated market opportunities.
          </p>
        )}
      </div>

      {(!ideas || ideas.length === 0) && (
        <div>
          <button
            type="button"
            onClick={onGenerate}
            disabled={buttonDisabled}
            className="text-sm underline underline-offset-4 decoration-1 disabled:opacity-50 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ color: "var(--ink)" }}
          >
            {ideasLoading
              ? "Brainstorming…"
              : coolingDown
                ? `Wait ${ideasRetrySecondsLeft}s before retrying`
                : ideasError || (ideas && ideas.length === 0)
                  ? "Retry business model ideas (speculative)"
                  : "Suggest business model ideas (speculative)"}
          </button>
        </div>
      )}

      {ideasError && (
        <div
          role="alert"
          className="p-3 rounded-lg border text-xs space-y-1"
          style={{
            borderColor: "var(--itch-high)",
            background: "var(--paper-raised)",
          }}
        >
          <p className="font-medium" style={{ color: "var(--itch-high)" }}>
            {ideasRateLimited
              ? "Idea brainstorming temporarily rate-limited (HTTP 429)"
              : ideasServiceUnavailable
                ? "Idea service temporarily unavailable (HTTP 503)"
                : "Could not brainstorm ideas"}
          </p>
          <p style={{ color: "var(--ink-soft)" }}>
            {ideasError}
            {coolingDown
              ? ` Retry enabled automatically in ${ideasRetrySecondsLeft}s.`
              : ""}
          </p>
        </div>
      )}

      {ideas && ideas.length === 0 && !ideasLoading && !ideasError && (
        <p className="text-xs" style={{ color: "var(--ink-soft)" }}>
          No speculative business model ideas were returned. You can retry above.
        </p>
      )}

      {ideas && ideas.length > 0 && (
        <div>
          <p
            className="text-xs uppercase tracking-wide mb-3"
            style={{ color: "var(--ink-soft)" }}
          >
            Speculative brainstorm — not grounded in sources
            {!hasValidatedUx ? " (demand unverified)" : ""}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {ideas.map((idea, i) => (
              <div
                key={i}
                className="p-3.5 rounded-lg border"
                style={{
                  borderColor: "var(--line)",
                  background: "var(--paper-raised)",
                }}
              >
                <p className="font-medium text-sm mb-1">{idea.title}</p>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--ink-soft)" }}
                >
                  {idea.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
