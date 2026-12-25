"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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
  isServiceUnavailable: boolean;
  retrySecondsLeft: number | null;
  ideas: BusinessIdea[] | null;
  ideasLoading: boolean;
  ideasError: string | null;
  ideasRateLimited: boolean;
  ideasServiceUnavailable: boolean;
  ideasRetrySecondsLeft: number | null;
  analyze: (inputStatement?: string) => Promise<void>;
  cancelAnalysis: () => void;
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
  const [isServiceUnavailable, setIsServiceUnavailable] = useState(false);
  const [retrySecondsLeft, setRetrySecondsLeft] = useState<number | null>(null);

  const [ideas, setIdeas] = useState<BusinessIdea[] | null>(null);
  const [ideasLoading, setIdeasLoading] = useState(false);
  const [ideasError, setIdeasError] = useState<string | null>(null);
  const [ideasRateLimited, setIdeasRateLimited] = useState(false);
  const [ideasServiceUnavailable, setIdeasServiceUnavailable] = useState(false);
  const [ideasRetrySecondsLeft, setIdeasRetrySecondsLeft] = useState<number | null>(null);

  const analyzeAbortRef = useRef<AbortController | null>(null);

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

  useEffect(() => {
    if (ideasRetrySecondsLeft === null || ideasRetrySecondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setIdeasRetrySecondsLeft((prev) => {
        if (prev === null || prev <= 1) return null;
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [ideasRetrySecondsLeft]);

  useEffect(() => {
    return () => {
      analyzeAbortRef.current?.abort();
    };
  }, []);

  const shouldProtectNavigation =
    loading || statement.trim().length > 0 || result !== null;

  useEffect(() => {
    if (!shouldProtectNavigation) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [shouldProtectNavigation]);

  const cancelAnalysis = useCallback(() => {
    if (analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
      analyzeAbortRef.current = null;
      setLoading(false);
    }
  }, []);

  const analyze = useCallback(
    async (inputStatement?: string) => {
      const target = inputStatement ?? statement;
      const check = validateAnalyzerStatement(target);
      if (!check.valid) {
        setError(check.reason ?? "Please provide a valid problem statement.");
        setIsRateLimited(false);
        setIsServiceUnavailable(false);
        setRetrySecondsLeft(null);
        return;
      }

      analyzeAbortRef.current?.abort();
      const controller = new AbortController();
      analyzeAbortRef.current = controller;

      setLoading(true);
      setError(null);
      setIsRateLimited(false);
      setIsServiceUnavailable(false);
      setRetrySecondsLeft(null);
      setResult(null);
      setAnalyzedStatement(null);
      setAnalyzedAt(null);
      setIdeas(null);
      setIdeasError(null);
      setIdeasRateLimited(false);
      setIdeasServiceUnavailable(false);
      setIdeasRetrySecondsLeft(null);

      try {
        const res = await fetch("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ statement: target.trim() }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => null);

        if (controller.signal.aborted) return;

        if (!res.ok) {
          const parsed = formatHttpErrorMessage(
            res.status,
            res.headers.get("Retry-After"),
            typeof data?.error === "string" ? data.error : null,
            "Analysis request failed"
          );
          setError(parsed.message);
          setIsRateLimited(parsed.isRateLimited);
          setIsServiceUnavailable(parsed.isServiceUnavailable);
          setRetrySecondsLeft(parsed.retryAfterSeconds);
        } else if (!data) {
          setError("Analysis service returned an invalid response.");
        } else {
          setResult(data as AnalysisResult);
          setAnalyzedStatement(target.trim());
          setAnalyzedAt(new Date().toISOString());
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setError("Could not reach the analysis service. Please check your connection and try again.");
      } finally {
        if (analyzeAbortRef.current === controller) {
          analyzeAbortRef.current = null;
          setLoading(false);
        }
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
    setIdeasServiceUnavailable(false);
    setIdeasRetrySecondsLeft(null);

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
        setIdeasServiceUnavailable(parsed.isServiceUnavailable);
        setIdeasRetrySecondsLeft(parsed.retryAfterSeconds);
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
    analyzeAbortRef.current?.abort();
    analyzeAbortRef.current = null;
    setLoading(false);
    setResult(null);
    setAnalyzedStatement(null);
    setAnalyzedAt(null);
    setError(null);
    setIsRateLimited(false);
    setIsServiceUnavailable(false);
    setRetrySecondsLeft(null);
    setIdeas(null);
    setIdeasError(null);
    setIdeasRateLimited(false);
    setIdeasServiceUnavailable(false);
    setIdeasRetrySecondsLeft(null);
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
    }),
    [
      statement,
      analyzedStatement,
      analyzedAt,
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
