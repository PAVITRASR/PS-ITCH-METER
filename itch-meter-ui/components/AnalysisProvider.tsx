"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AnalysisResult } from "@/lib/evidence/types";
import {
  formatHttpErrorMessage,
  validateAnalyzerStatement,
  type BusinessIdea,
} from "@/lib/analysisUi";

type AnalysisContextValue = {
  statement: string;
  setStatement: (value: string) => void;
  analyzedStatement: string | null;
  analyzedAt: string | null;
  result: AnalysisResult | null;
  loading: boolean;
  error: string | null;
  isRateLimited: boolean;
  retrySecondsLeft: number | null;
  ideas: BusinessIdea[] | null;
  ideasLoading: boolean;
  ideasError: string | null;
  ideasRateLimited: boolean;
  analyze: (inputStatement?: string) => Promise<void>;
  generateIdeas: () => Promise<void>;
  clearAnalysis: () => void;
};

const AnalysisContext = createContext<AnalysisContextValue | null>(null);

export function AnalysisProvider({ children }: { children: ReactNode }) {
  const [statement, setStatement] = useState("");
  const [analyzedStatement, setAnalyzedStatement] = useState<string | null>(null);
  const [analyzedAt, setAnalyzedAt] = useState<string | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRateLimited, setIsRateLimited] = useState(false);
  const [retrySecondsLeft, setRetrySecondsLeft] = useState<number | null>(null);

  const [ideas, setIdeas] = useState<BusinessIdea[] | null>(null);
  const [ideasLoading, setIdeasLoading] = useState(false);
  const [ideasError, setIdeasError] = useState<string | null>(null);
  const [ideasRateLimited, setIdeasRateLimited] = useState(false);

  useEffect(() => {
    if (retrySecondsLeft === null || retrySecondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setRetrySecondsLeft((prev) => {
        if (prev === null || prev <= 1) return null;
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retrySecondsLeft]);

  const analyze = useCallback(
    async (inputStatement?: string) => {
      const target = inputStatement ?? statement;
      const check = validateAnalyzerStatement(target);
      if (!check.valid) {
        setError(check.reason ?? "Please provide a valid problem statement.");
        setIsRateLimited(false);
        return;
      }

      setLoading(true);
      setError(null);
      setIsRateLimited(false);
      setRetrySecondsLeft(null);
      setResult(null);
      setAnalyzedStatement(null);
      setAnalyzedAt(null);
      setIdeas(null);
      setIdeasError(null);
      setIdeasRateLimited(false);

      try {
        const res = await fetch("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ statement: target.trim() }),
        });
        const data = await res.json().catch(() => null);

        if (!res.ok) {
          const parsed = formatHttpErrorMessage(
            res.status,
            res.headers.get("Retry-After"),
            typeof data?.error === "string" ? data.error : null,
            "Analysis request failed"
          );
          setError(parsed.message);
          setIsRateLimited(parsed.isRateLimited);
          setRetrySecondsLeft(parsed.retryAfterSeconds);
        } else if (!data) {
          setError("Analysis service returned an invalid response.");
        } else {
          setResult(data as AnalysisResult);
          setAnalyzedStatement(target.trim());
          setAnalyzedAt(new Date().toISOString());
        }
      } catch {
        setError("Could not reach the analysis service. Please check your connection and try again.");
      } finally {
        setLoading(false);
      }
    },
    [statement]
  );

  const generateIdeas = useCallback(async () => {
    if (!result) return;
    const targetStatement = analyzedStatement ?? statement.trim();
    if (!targetStatement) return;

    setIdeasLoading(true);
    setIdeasError(null);
    setIdeasRateLimited(false);

    try {
      const res = await fetch("/api/business-ideas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          statement: targetStatement,
          gap_explanation: result.gap_explanation,
          existing_solutions: result.existing_solutions,
          affected_users: result.affected_users,
          demand_validated: result.user_experience_evidence.length > 0,
        }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok) {
        setIdeas(null);
        const parsed = formatHttpErrorMessage(
          res.status,
          res.headers.get("Retry-After"),
          typeof data?.error === "string" ? data.error : null,
          "Could not generate ideas"
        );
        setIdeasError(parsed.message);
        setIdeasRateLimited(parsed.isRateLimited);
      } else if (!data || !Array.isArray(data.ideas)) {
        setIdeas(null);
        setIdeasError("Business idea service returned an unexpected response.");
      } else {
        setIdeas(data.ideas as BusinessIdea[]);
      }
    } catch {
      setIdeas(null);
      setIdeasError("Could not reach the business idea service. Try again.");
    } finally {
      setIdeasLoading(false);
    }
  }, [analyzedStatement, result, statement]);

  const clearAnalysis = useCallback(() => {
    setResult(null);
    setAnalyzedStatement(null);
    setAnalyzedAt(null);
    setError(null);
    setIsRateLimited(false);
    setRetrySecondsLeft(null);
    setIdeas(null);
    setIdeasError(null);
    setIdeasRateLimited(false);
  }, []);

  const value = useMemo<AnalysisContextValue>(
    () => ({
      statement,
      setStatement,
      analyzedStatement,
      analyzedAt,
      result,
      loading,
      error,
      isRateLimited,
      retrySecondsLeft,
      ideas,
      ideasLoading,
      ideasError,
      ideasRateLimited,
      analyze,
      generateIdeas,
      clearAnalysis,
    }),
    [
      statement,
      analyzedStatement,
      analyzedAt,
      result,
      loading,
      error,
      isRateLimited,
      retrySecondsLeft,
      ideas,
      ideasLoading,
      ideasError,
      ideasRateLimited,
      analyze,
      generateIdeas,
      clearAnalysis,
    ]
  );

  return (
    <AnalysisContext.Provider value={value}>
      {children}
    </AnalysisContext.Provider>
  );
}

export function useAnalysis(): AnalysisContextValue {
  const ctx = useContext(AnalysisContext);
  if (!ctx) {
    throw new Error("useAnalysis must be used within an AnalysisProvider");
  }
  return ctx;
}
