import { retrieveCandidatesFromSources } from "./adapters";
import { DEFAULT_FETCH_TIMEOUT_MS } from "./adapters/http";
import { classifyProblemStatement } from "./classifier";
import { computeUxItchScore } from "./scoring";
import { selectSourcesWithCoverage } from "./selector";
import type {
  AnalysisResult,
  AnalysisStatus,
  DomainClassification,
  ExistingSolutionItem,
  GapVerdict,
  PipelineDiagnostics,
  RejectedCandidateSummary,
  SearchAuditEntry,
  SourceCoverageSummary,
  UnmetPainItem,
} from "./types";
import {
  hasSufficientUxGapSignal,
  prevalidateCandidates,
  validateAndSynthesizeEvidence,
} from "./validator";

export type AnalyzerDependencies = {
  classify?: typeof classifyProblemStatement;
  selectSources?: typeof selectSourcesWithCoverage;
  retrieveCandidates?: typeof retrieveCandidatesFromSources;
  validateAndSynthesize?: (
    ...args: Parameters<typeof validateAndSynthesizeEvidence>
  ) => Promise<
    Omit<
      Awaited<ReturnType<typeof validateAndSynthesizeEvidence>>,
      "existingSolutionItems" | "unmetPainItems"
    > & {
      existingSolutionItems?: ExistingSolutionItem[];
      unmetPainItems?: UnmetPainItem[];
    }
  >;
};

export function sanitizeErrorReason(rawError: string | undefined): string {
  if (!rawError) return "Source fetch failed";
  const cleaned = rawError
    .replace(/https?:\/\/[^\s)]+/gi, "[url]")
    .replace(/(key|token|secret|bearer)\s*[=:]\s*\S+/gi, "[redacted]")
    .trim();

  if (/timed?\s*out\s+after\s+\d+\s*ms/i.test(cleaned)) {
    return cleaned.slice(0, 140);
  }
  if (/\bAbortError\b|operation was aborted|\baborted\b/i.test(cleaned)) {
    return `Request timed out (${DEFAULT_FETCH_TIMEOUT_MS}ms configured timeout)`;
  }

  return cleaned.slice(0, 140) || "Source fetch failed";
}

function buildDiagnostics(
  classification: DomainClassification,
  coverage: SourceCoverageSummary,
  auditEntries: SearchAuditEntry[],
  acceptedAuthCount: number,
  acceptedUxCount: number,
  rejected: RejectedCandidateSummary[]
): PipelineDiagnostics {
  const failures = auditEntries
    .filter((a) => Boolean(a.error))
    .map((a) => ({
      source_id: a.source_id,
      source_name: a.source_name,
      reason: sanitizeErrorReason(a.error),
    }));

  const sourcesAttempted = auditEntries.length;
  const sourcesFailed = failures.length;
  const sourcesSucceeded = Math.max(0, sourcesAttempted - sourcesFailed);
  const totalRawCandidates = auditEntries.reduce((sum, a) => sum + a.raw_count, 0);
  const skippedDueToEvalCap = auditEntries.reduce(
    (sum, a) => sum + (a.skipped_count ?? 0),
    0
  );

  const reasonCounts = new Map<string, number>();
  for (const r of rejected) {
    const key = r.reason.trim() || "Rejected as irrelevant";
    reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
  }
  const rejectionReasons = Array.from(reasonCounts.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);

  return {
    domain_recognition: {
      domain: classification.domain,
      domain_label: classification.domain_label,
      subdomain: classification.subdomain,
      secondary_domains: classification.secondary_domains,
      geographic_context: classification.geographic_context,
      confidence: classification.confidence,
      clarification_required: classification.is_ambiguous,
    },
    source_coverage: {
      available_authoritative_sources: coverage.available_authoritative_sources,
      available_user_experience_sources: coverage.available_user_experience_sources,
      selected_sources: coverage.selected_sources,
      primary_domain_coverage: {
        authoritative: coverage.authoritative_coverage,
        user_experience: coverage.user_experience_coverage,
      },
      secondary_domain_coverage: coverage.secondary_domain_coverage,
      cross_domain_fallback_used: coverage.cross_domain_fallback_used,
      cross_domain_fallback_sources: coverage.fallback_sources,
      coverage_gaps: coverage.coverage_gaps,
    },
    retrieval: {
      sources_attempted: sourcesAttempted,
      sources_succeeded: sourcesSucceeded,
      sources_failed: sourcesFailed,
      failures,
      total_raw_candidates: totalRawCandidates,
    },
    validation: {
      accepted_authoritative_count: acceptedAuthCount,
      accepted_user_experience_count: acceptedUxCount,
      rejected_count: rejected.length,
      skipped_due_to_eval_cap: skippedDueToEvalCap,
      rejection_reasons: rejectionReasons,
    },
  };
}

/**
 * End-to-end domain-aware problem statement analyzer with four-stage diagnostics:
 * 1. Domain recognition (open-domain classification + ambiguity check)
 * 2. Source coverage selection (authoritative vs UX, geo rules, multi-domain balance)
 * 3. Retrieval across selected adapters with isolated error tracking
 * 4. Validation + grounded synthesis + UX-only Itch Score
 */
export async function analyzeProblemStatement(
  statement: string,
  deps?: AnalyzerDependencies
): Promise<AnalysisResult> {
  const classifyFn = deps?.classify ?? classifyProblemStatement;
  const selectFn = deps?.selectSources ?? selectSourcesWithCoverage;
  const retrieveFn = deps?.retrieveCandidates ?? retrieveCandidatesFromSources;
  const validateFn = deps?.validateAndSynthesize ?? validateAndSynthesizeEvidence;

  const classification = await classifyFn(statement);

  if (classification.is_ambiguous || classification.domain === "ambiguous") {
    const emptySelection = selectFn(classification);
    const diagnostics = buildDiagnostics(
      classification,
      emptySelection.coverage,
      [],
      0,
      0,
      []
    );
    return {
      status: "ambiguous",
      classification,
      itch_score: null,
      itch_score_note:
        "Not calculated — problem statement is ambiguous and requires clarification before searching sources.",
      gap_verdict: "insufficient_evidence",
      gap_exists: false,
      gap_explanation:
        "The problem statement is too broad or ambiguous to select reliable domain sources. Please clarify the domain, target users, and specific workflow.",
      existing_solutions: "unknown",
      affected_users: "insufficient evidence",
      authoritative_evidence: [],
      user_experience_evidence: [],
      sources_searched: [],
      rejected_samples: [],
      coverage: emptySelection.coverage,
      diagnostics,
    };
  }

  const selection = selectFn(classification);
  const selectedSources = selection.sources;

  if (selectedSources.length === 0) {
    const diagnostics = buildDiagnostics(
      classification,
      selection.coverage,
      [],
      0,
      0,
      []
    );
    return {
      status: "no_registered_sources",
      classification,
      itch_score: null,
      itch_score_note: `Not calculated — no registered sources currently cover "${classification.domain_label || classification.domain}" under geographic context "${classification.geographic_context}".`,
      gap_verdict: "insufficient_evidence",
      gap_exists: false,
      gap_explanation: `Domain recognised as ${classification.domain_label || classification.domain}, but no suitable registered sources are available to search under its geographic context.`,
      existing_solutions: "unknown",
      affected_users: "insufficient evidence",
      authoritative_evidence: [],
      user_experience_evidence: [],
      sources_searched: [],
      rejected_samples: [],
      coverage: selection.coverage,
      diagnostics,
    };
  }

  const { candidates, auditEntries: initialAudit } = await retrieveFn(
    selectedSources,
    classification
  );

  const {
    prevalidated,
    rejected: structuralRejected,
    auditEntries: postStructuralAudit,
  } = prevalidateCandidates(candidates, selectedSources, initialAudit);

  const totalRawCandidates = postStructuralAudit.reduce(
    (sum, a) => sum + a.raw_count,
    0
  );
  const sourcesFailed = postStructuralAudit.filter((a) => Boolean(a.error)).length;
  const sourcesSucceeded = Math.max(0, postStructuralAudit.length - sourcesFailed);

  // Short-circuit cleanly if retrieval failed across all attempted sources
  if (sourcesSucceeded === 0 && sourcesFailed > 0) {
    const diagnostics = buildDiagnostics(
      classification,
      selection.coverage,
      postStructuralAudit,
      0,
      0,
      structuralRejected
    );
    return {
      status: "retrieval_failed",
      classification,
      itch_score: null,
      itch_score_note:
        "Not calculated — source retrieval failed across all selected sources. Retrieval failure does not indicate absence of user demand.",
      gap_verdict: "insufficient_evidence",
      gap_exists: false,
      gap_explanation:
        "All selected external sources failed or timed out during retrieval. No evidence could be evaluated; this does not mean the problem does not exist.",
      existing_solutions: "unknown",
      affected_users: "insufficient evidence",
      authoritative_evidence: [],
      user_experience_evidence: [],
      sources_searched: postStructuralAudit,
      rejected_samples: structuralRejected.slice(0, 12),
      coverage: selection.coverage,
      diagnostics,
    };
  }

  const validated = await validateFn(
    statement,
    classification,
    prevalidated,
    postStructuralAudit,
    structuralRejected
  );

  const authoritative = validated.accepted.filter(
    (e) => e.evidence_category === "authoritative"
  );
  const userExperience = validated.accepted.filter(
    (e) => e.evidence_category === "user_experience"
  );

  const { score, note } = computeUxItchScore(userExperience);
  const domainLabel = classification.domain_label || classification.domain;

  const unmetPainCount = validated.unmetPainItems?.length ?? 0;
  const downgradedThinUx =
    userExperience.length > 0 &&
    validated.gapVerdict === "gap_found" &&
    !hasSufficientUxGapSignal(userExperience.length, unmetPainCount);

  let status: AnalysisStatus;
  let effectiveScoreNote = note;
  let effectiveGapExplanation =
    downgradedThinUx &&
    !validated.gapExplanation.includes("at least 2 validated UX sources")
      ? `${validated.gapExplanation} (Single accepted UX item lacks grounded unmet-pain themes; at least 2 validated UX sources or 1 grounded unmet-pain entry are required to confirm a market gap.)`
      : validated.gapExplanation;
  const effectiveGapVerdict: GapVerdict =
    userExperience.length === 0 || downgradedThinUx
      ? "insufficient_evidence"
      : validated.gapVerdict;

  if (userExperience.length > 0) {
    status = "verified";
    if (userExperience.length === 1 && unmetPainCount === 0) {
      effectiveScoreNote = `${note} Single-source UX signal with zero grounded unmet-pain themes; insufficient on its own to confirm a market gap.`;
    } else if (userExperience.length === 1) {
      effectiveScoreNote = `${note} Thin single-source UX sample; additional independent UX sources will strengthen confidence.`;
    }
  } else if (authoritative.length > 0) {
    status = "partial_evidence";
    effectiveScoreNote =
      selection.coverage.user_experience_coverage === "none"
        ? `Not calculated — no suitable user-experience source is currently registered for ${domainLabel}. Authoritative research does not measure user frustration.`
        : `Not calculated — authoritative evidence was found, but no validated user-experience complaints matched ${domainLabel}. Missing UX evidence does not mean demand is absent.`;
  } else if (totalRawCandidates > 0) {
    status = "all_candidates_rejected";
    effectiveScoreNote =
      "Not calculated — candidate sources were retrieved, but none passed domain and problem-relevance validation.";
    effectiveGapExplanation = `Retrieved ${totalRawCandidates} candidate(s) across ${sourcesSucceeded} source(s), but none passed domain, URL, or problem-relevance validation.`;
  } else {
    status = "insufficient_evidence";
    effectiveScoreNote =
      "Not calculated — selected domain sources returned zero matching candidates for these queries.";
    effectiveGapExplanation =
      sourcesFailed > 0
        ? `Selected sources returned 0 matching candidates (${sourcesFailed} source(s) failed during retrieval). This does not mean the problem does not exist.`
        : "Selected domain sources returned 0 matching candidates for these search queries. This does not mean the problem does not exist.";
  }

  const diagnostics = buildDiagnostics(
    classification,
    selection.coverage,
    validated.auditEntries,
    authoritative.length,
    userExperience.length,
    validated.rejected
  );

  return {
    status,
    classification,
    itch_score: score,
    itch_score_note: effectiveScoreNote,
    gap_verdict: effectiveGapVerdict,
    gap_exists:
      userExperience.length > 0 && effectiveGapVerdict === "gap_found",
    gap_explanation: effectiveGapExplanation,
    existing_solutions: validated.existingSolutions,
    affected_users: validated.affectedUsers,
    existing_solution_items: validated.existingSolutionItems ?? [],
    unmet_pain_items: validated.unmetPainItems ?? [],
    authoritative_evidence: authoritative,
    user_experience_evidence: userExperience,
    sources_searched: validated.auditEntries,
    rejected_samples: validated.rejected.slice(0, 12),
    coverage: selection.coverage,
    diagnostics,
  };
}
