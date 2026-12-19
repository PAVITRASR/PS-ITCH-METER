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
    result,
    loading,
    error,
    isRateLimited,
    retrySecondsLeft,
    ideas,
    ideasLoading,
    ideasError,
    analyze,
    generateIdeas,
    clearAnalysis,
  } = useAnalysis();

  const hasValidatedUx = (result?.user_experience_evidence.length ?? 0) > 0;

  return (
    <div className="space-y-6">
      <AnalyzerForm
        statement={statement}
        onChange={setStatement}
        onSubmit={() => void analyze()}
        loading={loading}
        error={error}
        isRateLimited={isRateLimited}
        retrySecondsLeft={retrySecondsLeft}
        onClear={clearAnalysis}
        hasResult={Boolean(result)}
      />

      {result && (
        <div className="space-y-6">
          <ClassificationBar result={result} />

          <AnalysisSummary result={result} />

          {result.status !== "ambiguous" && (
            <>
              <DiagnosticsPanel result={result} />

              <EvidenceColumns result={result} />

              <SpeculativeIdeasPanel
                hasValidatedUx={hasValidatedUx}
                ideas={ideas}
                ideasLoading={ideasLoading}
                ideasError={ideasError}
                onGenerate={() => void generateIdeas()}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
