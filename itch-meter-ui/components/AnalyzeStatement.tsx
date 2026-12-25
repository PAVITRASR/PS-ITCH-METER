"use client";

import { useAnalysis } from "@/components/AnalysisProvider";
import AnalysisSummary from "@/components/analyzer/AnalysisSummary";
import AnalyzerForm from "@/components/analyzer/AnalyzerForm";
import ClassificationBar from "@/components/analyzer/ClassificationBar";
import DiagnosticsPanel from "@/components/analyzer/DiagnosticsPanel";
import EvidenceColumns from "@/components/analyzer/EvidenceColumns";
import SpeculativeIdeasPanel from "@/components/analyzer/SpeculativeIdeasPanel";

export default function AnalyzeStatement() {
  const {
    statement,
    setStatement,
    analyzedStatement,
    result,
    loading,
    error,
    isRateLimited,
    isServiceUnavailable,
    retrySecondsLeft,
    ideas,
    ideasLoading,
    ideasError,
    ideasRateLimited,
    ideasServiceUnavailable,
    ideasRetrySecondsLeft,
    analyze,
    cancelAnalysis,
    generateIdeas,
    clearAnalysis,
  } = useAnalysis();

  const hasValidatedUx = (result?.user_experience_evidence.length ?? 0) > 0;
  const isDraftStale =
    Boolean(result) &&
    analyzedStatement !== null &&
    statement.trim() !== analyzedStatement.trim();

  return (
    <div className="space-y-6">
      <AnalyzerForm
        statement={statement}
        onChange={setStatement}
        onSubmit={() => void analyze()}
        onCancel={cancelAnalysis}
        loading={loading}
        error={error}
        isRateLimited={isRateLimited}
        isServiceUnavailable={isServiceUnavailable}
        retrySecondsLeft={retrySecondsLeft}
        onClear={clearAnalysis}
        hasResult={Boolean(result)}
      />

      {result && (
        <div className="space-y-6">
          <h2 className="sr-only">Analysis Results &amp; Evidence Breakdown</h2>

          {isDraftStale && (
            <div
              role="status"
              className="px-5 py-3 rounded-xl border border-black/10 text-[13px] leading-relaxed"
              style={{
                background: "var(--paper-raised)",
                color: "var(--ink-soft)",
              }}
            >
              Showing results for your previous statement. Submit the updated draft above to run a fresh evidence check.
            </div>
          )}

          <ClassificationBar result={result} />

          <AnalysisSummary result={result} statement={analyzedStatement} />

          {result.status !== "ambiguous" && (
            <>
              <DiagnosticsPanel result={result} />

              <EvidenceColumns result={result} />

              <SpeculativeIdeasPanel
                hasValidatedUx={hasValidatedUx}
                ideas={ideas}
                ideasLoading={ideasLoading}
                ideasError={ideasError}
                ideasRateLimited={ideasRateLimited}
                ideasServiceUnavailable={ideasServiceUnavailable}
                ideasRetrySecondsLeft={ideasRetrySecondsLeft}
                onGenerate={() => void generateIdeas()}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
