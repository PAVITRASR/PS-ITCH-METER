"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import {
  MAX_STATEMENT_LENGTH,
  MIN_STATEMENT_LENGTH,
  validateAnalyzerStatement,
} from "@/lib/analysisUi";

const PIPELINE_STEPS = [
  { code: "01", label: "Classify", detail: "Domain, geography & search buckets", thresholdMs: 0 },
  { code: "02", label: "Multi-Source Sweep", detail: "Registered & web source adapters", thresholdMs: 1800 },
  { code: "03", label: "Pass 2 + Deep Read", detail: "Targeted complaints & Jina Reader", thresholdMs: 5500 },
  { code: "04", label: "Verify & Score", detail: "Excerpt grounding & UX Itch Score", thresholdMs: 10500 },
] as const;

function getEstimatedStepIndex(elapsedMs: number): number {
  let idx = 0;
  for (let i = 0; i < PIPELINE_STEPS.length; i += 1) {
    if (elapsedMs >= PIPELINE_STEPS[i].thresholdMs) {
      idx = i;
    }
  }
  return idx;
}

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
  const nearLimit =
    !overLimit &&
    validation.trimmedLength >= Math.floor(MAX_STATEMENT_LENGTH * 0.9);
  const disabled = loading || !validation.valid || coolingDown;

  const [elapsedMs, setElapsedMs] = useState(0);
  const [confirmingClear, setConfirmingClear] = useState(false);

  useEffect(() => {
    if (!loading) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 300);
    return () => window.clearInterval(timer);
  }, [loading]);

  useEffect(() => {
    if (!confirmingClear) return;
    const timer = window.setTimeout(() => {
      setConfirmingClear(false);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [confirmingClear]);

  const activeStep = loading ? getEstimatedStepIndex(elapsedMs) : 0;
  const elapsedSeconds = loading ? (elapsedMs / 1000).toFixed(1) : "0.0";

  const handleSubmit = () => {
    setConfirmingClear(false);
    setElapsedMs(0);
    onSubmit();
  };

  const handleClearClick = () => {
    if (!confirmingClear) {
      setConfirmingClear(true);
      return;
    }
    setConfirmingClear(false);
    onClear();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !disabled) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <section
      aria-label="Problem statement input"
      className="p-6 rounded-xl border border-black/10 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
      style={{
        background: "var(--paper-raised)",
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <label
          htmlFor="analyzer-statement-input"
          className="font-display text-xl sm:text-2xl font-semibold"
        >
          Test your own problem statement
        </label>
        <span
          className="text-[13px] font-mono tabular-nums font-medium"
          style={{
            color: overLimit
              ? "var(--itch-high)"
              : nearLimit
                ? "var(--itch-mid)"
                : "var(--ink-soft)",
          }}
        >
          {validation.trimmedLength} / {MAX_STATEMENT_LENGTH} characters (min{" "}
          {MIN_STATEMENT_LENGTH})
        </span>
      </div>

      <p className="text-[15px] leading-relaxed max-w-[70ch] mb-4" style={{ color: "var(--ink-soft)" }}>
        Paste a problem statement below. We classify its open-ended domain and
        geography, retrieve domain-appropriate authoritative and user-experience
        sources, and validate every citation against real excerpts.
      </p>

      <textarea
        id="analyzer-statement-input"
        value={statement}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleTextareaKeyDown}
        aria-keyshortcuts="Control+Enter Meta+Enter"
        placeholder="e.g. Small business owners struggle to reconcile payments across multiple processors..."
        rows={4}
        aria-describedby="analyzer-validation-hint"
        className="w-full p-4 rounded-xl border border-black/15 text-[15px] leading-relaxed resize-y transition-colors hover:border-black/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
        style={{
          borderColor: overLimit ? "var(--itch-high)" : undefined,
          background: "var(--paper)",
        }}
      />

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={disabled}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-medium transition-all duration-200 hover:opacity-90 hover:shadow-sm disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ background: "var(--ink)", color: "var(--paper-raised)" }}
          >
            <span>
              {loading
                ? "Classifying & checking domain sources…"
                : coolingDown
                  ? `Wait ${retrySecondsLeft}s before retrying`
                  : "Analyze Domain & Evidence"}
            </span>
            {!loading && !coolingDown && (
              <kbd
                aria-hidden="true"
                className="hidden sm:inline-block font-mono text-[13px] opacity-80 border border-white/25 rounded px-1.5 py-0.5 leading-none"
              >
                Ctrl+↵
              </kbd>
            )}
          </button>

          {loading && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-full text-[13px] font-medium border border-black/15 transition-all duration-200 hover:border-black/30 hover:bg-black/[0.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
              style={{ color: "var(--ink)" }}
            >
              Cancel
            </button>
          )}

          {hasResult && !loading && (
            <button
              type="button"
              onClick={handleClearClick}
              className={`text-[13px] font-medium transition-colors rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] ${
                confirmingClear
                  ? "px-3.5 py-1.5 border font-semibold"
                  : "underline underline-offset-4 decoration-1 px-1 py-1"
              }`}
              style={
                confirmingClear
                  ? {
                      borderColor: "var(--itch-high)",
                      color: "var(--itch-high)",
                      background: "var(--paper)",
                    }
                  : { color: "var(--ink-soft)" }
              }
            >
              {confirmingClear ? "Confirm clear?" : "Clear results"}
            </button>
          )}
        </div>

        <p
          id="analyzer-validation-hint"
          className="text-[13px]"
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
          className="mt-5 p-5 rounded-xl border border-black/10 space-y-3"
          style={{
            background: "var(--paper)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
            <span className="font-mono uppercase tracking-wider font-semibold" style={{ color: "var(--ink)" }}>
              Pipeline Executing · Estimated Stage Progress
            </span>
            <span className="font-mono tabular-nums" style={{ color: "var(--ink-soft)" }}>
              {elapsedSeconds}s elapsed
            </span>
          </div>

          <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {PIPELINE_STEPS.map((step, idx) => {
              const isDone = idx < activeStep;
              const isCurrent = idx === activeStep;
              return (
                <li
                  key={step.code}
                  className="p-3 rounded-lg border text-[13px] transition-colors"
                  style={{
                    borderColor: isCurrent ? "var(--ink)" : "rgba(0, 0, 0, 0.1)",
                    background: isCurrent
                      ? "var(--paper-raised)"
                      : isDone
                        ? "var(--paper-raised)"
                        : "transparent",
                    opacity: idx > activeStep ? 0.7 : 1,
                  }}
                >
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span
                      className="font-semibold tabular-nums"
                      style={{ color: isDone ? "var(--itch-low)" : "var(--ink)" }}
                    >
                      {step.code} {step.label}
                    </span>
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{
                        background: isDone
                          ? "var(--itch-low)"
                          : isCurrent
                            ? "var(--ink)"
                            : "var(--line)",
                      }}
                    />
                  </div>
                  <p className="mt-1 leading-snug" style={{ color: "var(--ink-soft)" }}>
                    {step.detail}
                  </p>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-5 p-5 rounded-xl border text-[15px] flex flex-wrap items-center justify-between gap-4"
          style={{
            borderColor: "var(--itch-high)",
            background: "var(--paper)",
          }}
        >
          <div className="min-w-0 flex-1">
            <p className="font-semibold" style={{ color: "var(--itch-high)" }}>
              {isRateLimited
                ? "Analysis temporarily rate-limited (HTTP 429)"
                : isServiceUnavailable
                  ? "Analysis service temporarily unavailable (HTTP 503)"
                  : "Analysis error"}
            </p>
            <p className="text-[13px] mt-1 break-words leading-relaxed" style={{ color: "var(--ink-soft)" }}>
              {error}
              {coolingDown
                ? ` Retry enabled automatically in ${retrySecondsLeft}s.`
                : ""}
            </p>
          </div>
          {!coolingDown && validation.valid && (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={loading}
              className="px-4 py-2 rounded-full text-[13px] font-medium border border-black/20 transition-all duration-200 hover:border-black/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
              style={{ color: "var(--ink)" }}
            >
              Retry
            </button>
          )}
        </div>
      )}
    </section>
  );
}
