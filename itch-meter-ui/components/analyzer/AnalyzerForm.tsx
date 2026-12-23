"use client";

import {
  MAX_STATEMENT_LENGTH,
  MIN_STATEMENT_LENGTH,
  validateAnalyzerStatement,
} from "@/lib/analysisUi";

export default function AnalyzerForm({
  statement,
  onChange,
  onSubmit,
  onCancel,
  loading,
  error,
  isRateLimited,
  isServiceUnavailable = false,
  retrySecondsLeft,
  onClear,
  hasResult,
}: {
  statement: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  loading: boolean;
  error: string | null;
  isRateLimited: boolean;
  isServiceUnavailable?: boolean;
  retrySecondsLeft: number | null;
  onClear: () => void;
  hasResult: boolean;
}) {
  const validation = validateAnalyzerStatement(statement);
  const coolingDown =
    isRateLimited && retrySecondsLeft !== null && retrySecondsLeft > 0;
  const overLimit = validation.trimmedLength > MAX_STATEMENT_LENGTH;
  const disabled = loading || !validation.valid || coolingDown;

  return (
    <section
      aria-label="Problem statement input"
      className="p-5 rounded-lg border"
      style={{
        borderColor: "var(--line)",
        background: "var(--paper-raised)",
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <label
          htmlFor="analyzer-statement-input"
          className="font-display text-xl"
        >
          Test your own problem statement
        </label>
        <span
          className="text-xs font-mono tabular-nums"
          style={{
            color: overLimit ? "var(--itch-high)" : "var(--ink-soft)",
          }}
        >
          {validation.trimmedLength} / {MAX_STATEMENT_LENGTH} characters (min{" "}
          {MIN_STATEMENT_LENGTH})
        </span>
      </div>

      <p className="text-sm mb-4" style={{ color: "var(--ink-soft)" }}>
        Paste a problem statement below. We classify its open-ended domain and
        geography, retrieve domain-appropriate authoritative and user-experience
        sources, and validate every citation against real excerpts.
      </p>

      <textarea
        id="analyzer-statement-input"
        value={statement}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. Small business owners struggle to reconcile payments across multiple processors..."
        rows={4}
        aria-describedby="analyzer-validation-hint"
        className="w-full p-3.5 rounded-lg border text-sm resize-y focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
        style={{
          borderColor: overLimit ? "var(--itch-high)" : "var(--line)",
          background: "var(--paper)",
        }}
      />

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onSubmit}
            disabled={disabled}
            className="px-4 py-2 rounded-full text-sm font-medium disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ background: "var(--ink)", color: "var(--paper-raised)" }}
          >
            {loading
              ? "Classifying & checking domain sources…"
              : coolingDown
                ? `Wait ${retrySecondsLeft}s before retrying`
                : "Analyze Domain & Evidence"}
          </button>

          {loading && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="px-3.5 py-2 rounded-full text-xs font-medium border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
              style={{ borderColor: "var(--line)", color: "var(--ink)" }}
            >
              Cancel
            </button>
          )}

          {hasResult && !loading && (
            <button
              type="button"
              onClick={onClear}
              className="text-xs underline underline-offset-4 decoration-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
              style={{ color: "var(--ink-soft)" }}
            >
              Clear results
            </button>
          )}
        </div>

        <p
          id="analyzer-validation-hint"
          className="text-xs"
          style={{
            color: overLimit ? "var(--itch-high)" : "var(--ink-soft)",
          }}
        >
          {!validation.valid && validation.reason
            ? validation.reason
            : "Ready to analyze."}
        </p>
      </div>

      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 p-4 rounded-lg border text-xs leading-relaxed"
          style={{
            borderColor: "var(--line)",
            background: "var(--paper)",
            color: "var(--ink-soft)",
          }}
        >
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Running open-domain evidence pipeline:{" "}
          </span>
          classifying domain &amp; geography, querying registered and web sources, enriching thin snippets, and validating citations against real excerpts (typically 10–25 seconds).
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 p-4 rounded-lg border text-sm flex flex-wrap items-center justify-between gap-3"
          style={{
            borderColor: "var(--itch-high)",
            background: "var(--paper)",
          }}
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium" style={{ color: "var(--itch-high)" }}>
              {isRateLimited
                ? "Analysis temporarily rate-limited (HTTP 429)"
                : isServiceUnavailable
                  ? "Analysis service temporarily unavailable (HTTP 503)"
                  : "Analysis error"}
            </p>
            <p className="text-xs mt-1 break-words" style={{ color: "var(--ink-soft)" }}>
              {error}
              {coolingDown
                ? ` Retry enabled automatically in ${retrySecondsLeft}s.`
                : ""}
            </p>
          </div>
          {!coolingDown && validation.valid && (
            <button
              type="button"
              onClick={onSubmit}
              disabled={loading}
              className="px-3.5 py-1.5 rounded-full text-xs font-medium border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
              style={{ borderColor: "var(--ink)", color: "var(--ink)" }}
            >
              Retry
            </button>
          )}
        </div>
      )}
    </section>
  );
}
