import {
  MAX_STATEMENT_LENGTH,
  MIN_STATEMENT_LENGTH,
} from "@/lib/apiValidation";
import type {
  AnalysisResult,
  AnalysisStatus,
  SourceCoverageTier,
} from "@/lib/evidence/types";

export { MAX_STATEMENT_LENGTH, MIN_STATEMENT_LENGTH };

export type BusinessIdea = { title: string; description: string };

export const ANALYSIS_STATUS_META: Record<
  AnalysisStatus,
  { label: string; description: string }
> = {
  verified: {
    label: "UX Evidence Validated (Score Available)",
    description:
      "Relevant user-experience discussions passed domain and content validation, enabling an Itch Score calculation. This indicates source relevance rather than conclusive proof of a market gap or business opportunity.",
  },
  partial_evidence: {
    label: "Partial Evidence (Authoritative Only — No UX Score)",
    description:
      "Relevant authoritative research or filings passed validation, but no validated user-experience discussions were found. Authoritative records do not establish user frustration.",
  },
  all_candidates_rejected: {
    label: "Candidates Retrieved — None Passed Validation",
    description:
      "Sources returned candidates, but none matched both the classified domain and the specific problem.",
  },
  retrieval_failed: {
    label: "Source Retrieval Failed",
    description:
      "Selected external sources failed or timed out. Retrieval failure does not mean user demand is absent.",
  },
  insufficient_evidence: {
    label: "Insufficient Evidence",
    description:
      "Selected sources returned no matching candidates. Absence of retrieved records does not prove demand is absent.",
  },
  no_registered_sources: {
    label: "No Registered Sources",
    description:
      "The domain was recognised, but no eligible sources in the registry match this domain and geography.",
  },
  ambiguous: {
    label: "Clarification Needed",
    description:
      "The problem statement lacks enough context to select reliable domain sources.",
  },
};

export const COVERAGE_TIER_LABEL: Record<SourceCoverageTier, string> = {
  domain_specific: "Domain-specific sources",
  cross_domain_fallback: "Cross-domain fallback only",
  none: "No registered coverage",
};

export const GAP_VERDICT_HEADING: Record<AnalysisResult["gap_verdict"], string> = {
  gap_found: "Evidence suggests an unmet need: ",
  well_served: "Existing solutions appear to cover this: ",
  insufficient_evidence: "Evidence status: ",
};

export function validateAnalyzerStatement(raw: string): {
  valid: boolean;
  trimmedLength: number;
  reason: string | null;
} {
  const trimmedLength = raw.trim().length;
  if (trimmedLength === 0) {
    return {
      valid: false,
      trimmedLength,
      reason: `Enter at least ${MIN_STATEMENT_LENGTH} characters to analyze a problem statement.`,
    };
  }
  if (trimmedLength < MIN_STATEMENT_LENGTH) {
    const remaining = MIN_STATEMENT_LENGTH - trimmedLength;
    return {
      valid: false,
      trimmedLength,
      reason: `Minimum ${MIN_STATEMENT_LENGTH} characters required (${remaining} more character${remaining === 1 ? "" : "s"} needed).`,
    };
  }
  if (trimmedLength > MAX_STATEMENT_LENGTH) {
    const excess = trimmedLength - MAX_STATEMENT_LENGTH;
    return {
      valid: false,
      trimmedLength,
      reason: `Maximum ${MAX_STATEMENT_LENGTH} characters exceeded (remove ${excess} character${excess === 1 ? "" : "s"}).`,
    };
  }
  return { valid: true, trimmedLength, reason: null };
}

export function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    return secs > 0 ? secs : null;
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const deltaSecs = Math.ceil((parsedDate - Date.now()) / 1000);
    return deltaSecs > 0 ? deltaSecs : null;
  }

  return null;
}

export function formatHttpErrorMessage(
  status: number,
  retryAfterHeader: string | null,
  bodyError: string | null,
  fallbackMessage: string
): {
  message: string;
  retryAfterSeconds: number | null;
  isRateLimited: boolean;
  isServiceUnavailable: boolean;
} {
  if (status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader);
    const base =
      bodyError ||
      "Rate limit reached. Too many requests in a short window.";
    const message = retryAfterSeconds
      ? `${base} Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}.`
      : base;
    return {
      message,
      retryAfterSeconds,
      isRateLimited: true,
      isServiceUnavailable: false,
    };
  }

  if (status === 503) {
    const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader);
    const base =
      bodyError ||
      "Service temporarily unavailable while verifying capacity or upstream dependencies.";
    const message = retryAfterSeconds
      ? `${base} Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}.`
      : `${base} Please wait a moment and retry.`;
    return {
      message,
      retryAfterSeconds,
      isRateLimited: false,
      isServiceUnavailable: true,
    };
  }

  return {
    message: bodyError || `${fallbackMessage} (HTTP ${status}).`,
    retryAfterSeconds: null,
    isRateLimited: false,
    isServiceUnavailable: false,
  };
}
