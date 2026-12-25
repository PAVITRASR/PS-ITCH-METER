import { retrieveCandidatesFromSources } from "./adapters";
import { DEFAULT_FETCH_TIMEOUT_MS } from "./adapters/http";
import {
  buildPass2ComplaintQueries,
  enrichThinCandidatesWithJinaReader,
  executeWebSearch,
} from "./adapters/webSearch";
import { classifyProblemStatement } from "./classifier";
import { getSourceById } from "./registry";
import { computeUxItchScore } from "./scoring";
import { selectSourcesWithCoverage } from "./selector";
import type {
  AnalysisResult,
  AnalysisStatus,
  DomainClassification,
  ExistingSolutionItem,
  GapVerdict,
  PipelineDiagnostics,
  RawCandidate,
  RejectedCandidateSummary,
  SearchAuditEntry,
  SourceCoverageSummary,
  SourceDefinition,
  UnmetPainItem,
  ValidatedEvidence,
} from "./types";
import {
  canonicalizeUrl,
  filterValidExistingSolutionItems,
  groundGapExplanation,
  hasSufficientUxGapSignal,
  isBugOrIssueReportTitle,
  isDisallowedExistingSolutionUrl,
  prevalidateCandidates,
  resolveExistingSolutionsSummary,
  sanitizeGapExplanation,
  stripInternalCandidateIndices,
  validateAndSynthesizeEvidence,
} from "./validator";

export type AnalyzerDependencies = {
  classify?: typeof classifyProblemStatement;
  selectSources?: typeof selectSourcesWithCoverage;
  retrieveCandidates?: typeof retrieveCandidatesFromSources;
  enrichCandidates?: typeof enrichThinCandidatesWithJinaReader;
  runPass2Search?: (
    source: SourceDefinition,
    complaintQueries: string[]
  ) => ReturnType<typeof executeWebSearch>;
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

const GENERIC_SOLUTION_NAMES = new Set([
  "unknown",
  "none",
  "n/a",
  "na",
  "null",
  "github",
  "home",
  "pricing",
  "features",
  "documentation",
  "docs",
  "blog",
]);

function extractCleanProductName(c: ValidatedEvidence): string | null {
  if (typeof c.metadata?.repo_name === "string" && c.metadata.repo_name.trim()) {
    const rawRepo = c.metadata.repo_name.trim();
    const shortRepo = rawRepo.includes("/") ? rawRepo.split("/")[1] : rawRepo;
    if (shortRepo && shortRepo.length >= 2) return shortRepo;
  }
  const stripped = c.title
    .replace(/\s*\([^)]*\)\s*$/, "")
    .split(/\s+[—–|:]\s+|\s+-\s+/)[0]
    .trim();
  if (!stripped || GENERIC_SOLUTION_NAMES.has(stripped.toLowerCase())) {
    return null;
  }
  const words = stripped.split(/\s+/);
  return words.slice(0, 5).join(" ");
}

type ValidationStepResult = Awaited<
  ReturnType<NonNullable<AnalyzerDependencies["validateAndSynthesize"]>>
>;

function extractPass2SolutionNames(
  validated: ValidationStepResult
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const pushName = (raw: string | null | undefined) => {
    const clean = raw?.trim();
    if (!clean || clean.length < 2) return;
    const key = clean.toLowerCase();
    if (GENERIC_SOLUTION_NAMES.has(key) || seen.has(key)) return;
    seen.add(key);
    names.push(clean);
  };

  const priorArtItems = validated.accepted.filter(
    (c) =>
      (c.source_id === "github_repos" ||
        (c.source_id === "web_search" && c.metadata?.web_role !== "community_review")) &&
      !isDisallowedExistingSolutionUrl(c.url) &&
      !isBugOrIssueReportTitle(c.title)
  );
  const priorArtUrlKeys = new Set<string>();
  for (const item of priorArtItems) {
    priorArtUrlKeys.add(item.url.toLowerCase());
    const canon = canonicalizeUrl(item.url);
    if (canon) priorArtUrlKeys.add(canon.toLowerCase());
  }

  for (const sol of validated.existingSolutionItems ?? []) {
    if (isBugOrIssueReportTitle(sol.name)) continue;
    const matchesPriorArt = sol.source_urls.some((u) => {
      if (isDisallowedExistingSolutionUrl(u)) return false;
      const canon = canonicalizeUrl(u);
      return (
        priorArtUrlKeys.has(u.toLowerCase()) ||
        (canon ? priorArtUrlKeys.has(canon.toLowerCase()) : false)
      );
    });
    if (matchesPriorArt) {
      pushName(sol.name);
      if (names.length >= 3) return names;
    }
  }

  for (const item of priorArtItems) {
    pushName(extractCleanProductName(item));
    if (names.length >= 3) return names;
  }

  return names;
}

function mergeSolutionItems(
  base: ExistingSolutionItem[],
  extra: ExistingSolutionItem[]
): ExistingSolutionItem[] {
  const out: ExistingSolutionItem[] = [];
  const seen = new Set<string>();
  for (const item of [...base, ...extra]) {
    const key = item.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function mergeUnmetPainItems(
  base: UnmetPainItem[],
  extra: UnmetPainItem[]
): UnmetPainItem[] {
  const out: UnmetPainItem[] = [];
  const seen = new Set<string>();
  for (const item of [...base, ...extra]) {
    const key = item.theme.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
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

  const deepEnrichEnabled =
    !deps?.validateAndSynthesize || Boolean(deps?.enrichCandidates);
  const enrichFn =
    deps?.enrichCandidates ?? enrichThinCandidatesWithJinaReader;
  const enrichedPrevalidated = deepEnrichEnabled
    ? await enrichFn(prevalidated, { maxCandidates: 3 })
    : prevalidated;

  let validated: ValidationStepResult = await validateFn(
    statement,
    classification,
    enrichedPrevalidated,
    postStructuralAudit,
    structuralRejected
  );

  // Targeted Pass 2 deep-research complaint sweep:
  // If Pass 1 produced < 2 accepted UX items yet discovered 1-3 concrete products/repos,
  // run a focused review/complaint web_search for those product names and merge UX findings.
  const pass1UxCount = validated.accepted.filter(
    (e) => e.evidence_category === "user_experience"
  ).length;
  const deepPass2Enabled =
    !deps?.validateAndSynthesize || Boolean(deps?.runPass2Search);
  const webSearchSource =
    selectedSources.find((s) => s.id === "web_search") ??
    getSourceById("web_search");
  const webSearchAvailable = Boolean(
    process.env.EXA_API_KEY?.trim() ||
      process.env.TAVILY_API_KEY?.trim() ||
      deps?.runPass2Search
  );

  if (
    deepPass2Enabled &&
    pass1UxCount < 2 &&
    webSearchSource?.enabled &&
    webSearchAvailable
  ) {
    const solutionNames = extractPass2SolutionNames(validated);
    const pass2Queries = buildPass2ComplaintQueries(solutionNames);
    if (pass2Queries.length > 0) {
      try {
        const pass2Exec = await (deps?.runPass2Search
          ? deps.runPass2Search(webSearchSource, pass2Queries)
          : executeWebSearch(webSearchSource, [], {
              complaintQueries: pass2Queries,
            }));

        const pass1SeenUrls = new Set<string>();
        for (const item of prevalidated) {
          pass1SeenUrls.add(item.canonical_url);
        }
        for (const r of structuralRejected) {
          const canon = canonicalizeUrl(r.url);
          if (canon) pass1SeenUrls.add(canon);
        }

        const freshPass2Raw: RawCandidate[] = [];
        const dupPass2Rejected: RejectedCandidateSummary[] = [];
        for (const cand of pass2Exec.candidates) {
          const canon = canonicalizeUrl(cand.url);
          if (canon && pass1SeenUrls.has(canon)) {
            dupPass2Rejected.push({
              source_id: cand.source_id,
              title: cand.title,
              url: cand.url,
              reason: "Duplicate source item (already retrieved in Pass 1)",
            });
          } else {
            if (canon) pass1SeenUrls.add(canon);
            freshPass2Raw.push(cand);
          }
        }

        const pass2InitialAudit: SearchAuditEntry[] = [
          {
            source_id: webSearchSource.id,
            source_name: webSearchSource.name,
            evidence_category: webSearchSource.evidence_category,
            queries_executed: pass2Exec.executed_queries,
            raw_count: pass2Exec.candidates.length,
            accepted_count: 0,
            rejected_count: dupPass2Rejected.length,
            limitations: webSearchSource.technical_limitations,
          },
        ];

        const pass2Pre = prevalidateCandidates(
          freshPass2Raw,
          [webSearchSource],
          pass2InitialAudit
        );
        const pass2Enriched = deepEnrichEnabled
          ? await enrichFn(pass2Pre.prevalidated, { maxCandidates: 3 })
          : pass2Pre.prevalidated;

        let pass2Validated: ValidationStepResult | null = null;
        if (pass2Enriched.length > 0) {
          pass2Validated = await validateFn(
            statement,
            classification,
            pass2Enriched,
            pass2Pre.auditEntries,
            []
          );
        }

        const pass2FinalAudit =
          pass2Validated?.auditEntries[0] ?? pass2Pre.auditEntries[0];

        const mergedAudits = validated.auditEntries.map((entry) => ({
          ...entry,
        }));
        const existingWebAudit = mergedAudits.find(
          (a) => a.source_id === webSearchSource.id
        );
        if (existingWebAudit) {
          const seenQ = new Set(
            existingWebAudit.queries_executed.map((q) => q.toLowerCase())
          );
          const extraQueries = pass2FinalAudit.queries_executed.filter((q) => {
            const k = q.toLowerCase();
            if (seenQ.has(k)) return false;
            seenQ.add(k);
            return true;
          });
          existingWebAudit.queries_executed = [
            ...existingWebAudit.queries_executed,
            ...extraQueries,
          ];
          existingWebAudit.raw_count += pass2FinalAudit.raw_count;
          existingWebAudit.accepted_count += pass2FinalAudit.accepted_count;
          existingWebAudit.rejected_count += pass2FinalAudit.rejected_count;
          if (pass2FinalAudit.skipped_count) {
            existingWebAudit.skipped_count =
              (existingWebAudit.skipped_count ?? 0) +
              pass2FinalAudit.skipped_count;
          }
          if (pass2Exec.partial_errors.length > 0) {
            existingWebAudit.limitations = `${existingWebAudit.limitations} [Pass 2: ${pass2Exec.partial_errors.join("; ")}]`;
          }
        } else {
          mergedAudits.push(pass2FinalAudit);
        }

        const mergedAccepted = [
          ...validated.accepted,
          ...(pass2Validated?.accepted ?? []),
        ];
        const mergedRejected = [
          ...validated.rejected,
          ...dupPass2Rejected,
          ...pass2Pre.rejected,
          ...(pass2Validated?.rejected ?? []),
        ];
        const mergedSolutionItems = mergeSolutionItems(
          validated.existingSolutionItems ?? [],
          pass2Validated?.existingSolutionItems ?? []
        );
        const mergedPainItems = mergeUnmetPainItems(
          validated.unmetPainItems ?? [],
          pass2Validated?.unmetPainItems ?? []
        );

        const pass2AddedUx = (pass2Validated?.accepted ?? []).some(
          (e) => e.evidence_category === "user_experience"
        );
        const mergedUxCount = mergedAccepted.filter(
          (e) => e.evidence_category === "user_experience"
        ).length;

        const chosenVerdict: GapVerdict = pass2AddedUx
          ? pass2Validated!.gapVerdict
          : validated.gapVerdict;
        const chosenExplanation = pass2AddedUx
          ? pass2Validated!.gapExplanation
          : validated.gapExplanation;
        const mergedExistingSolutions =
          validated.existingSolutions.toLowerCase() !== "unknown"
            ? validated.existingSolutions
            : pass2Validated?.existingSolutions ?? validated.existingSolutions;
        const mergedAffectedUsers =
          pass2AddedUx &&
          pass2Validated?.affectedUsers &&
          pass2Validated.affectedUsers.toLowerCase() !== "insufficient evidence"
            ? pass2Validated.affectedUsers
            : validated.affectedUsers;

        validated = {
          accepted: mergedAccepted,
          rejected: mergedRejected,
          auditEntries: mergedAudits,
          gapVerdict: hasSufficientUxGapSignal(
            mergedUxCount,
            mergedPainItems.length
          )
            ? chosenVerdict
            : chosenVerdict === "gap_found"
              ? "insufficient_evidence"
              : chosenVerdict,
          gapExplanation: sanitizeGapExplanation(
            chosenExplanation,
            hasSufficientUxGapSignal(mergedUxCount, mergedPainItems.length)
              ? chosenVerdict
              : chosenVerdict === "gap_found"
                ? "insufficient_evidence"
                : chosenVerdict,
            mergedUxCount
          ),
          existingSolutions: stripInternalCandidateIndices(mergedExistingSolutions),
          affectedUsers: mergedAffectedUsers,
          existingSolutionItems: mergedSolutionItems,
          unmetPainItems: mergedPainItems,
        };
      } catch (err) {
        const webAudit = validated.auditEntries.find(
          (a) => a.source_id === webSearchSource.id
        );
        if (webAudit) {
          const msg = sanitizeErrorReason(
            err instanceof Error ? err.message : "Pass 2 web search failed"
          );
          webAudit.limitations = `${webAudit.limitations} [Pass 2 skipped: ${msg}]`;
        }
      }
    }
  }

  const authoritative = validated.accepted.filter(
    (e) => e.evidence_category === "authoritative"
  );
  const userExperience = validated.accepted.filter(
    (e) => e.evidence_category === "user_experience"
  );
  const finalTotalRawCandidates = validated.auditEntries.reduce(
    (sum, a) => sum + a.raw_count,
    0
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
  const effectiveGapVerdict: GapVerdict =
    userExperience.length === 0 || downgradedThinUx
      ? "insufficient_evidence"
      : validated.gapVerdict;

  const acceptedByUrl = new Map<string, ValidatedEvidence>();
  for (const item of validated.accepted) {
    acceptedByUrl.set(item.url, item);
    const canon = canonicalizeUrl(item.url);
    if (canon) acceptedByUrl.set(canon, item);
    if (item.original_url) {
      acceptedByUrl.set(item.original_url, item);
      const canonOrig = canonicalizeUrl(item.original_url);
      if (canonOrig && !acceptedByUrl.has(canonOrig)) {
        acceptedByUrl.set(canonOrig, item);
      }
    }
  }

  const finalExistingSolutionItems = filterValidExistingSolutionItems(
    validated.existingSolutionItems ?? [],
    acceptedByUrl
  );
  const finalExistingSolutions = resolveExistingSolutionsSummary(
    validated.existingSolutions,
    finalExistingSolutionItems,
    validated.accepted,
    validated.rejected
  );

  let effectiveGapExplanation =
    validated.accepted.length > 0
      ? groundGapExplanation(
          downgradedThinUx &&
            !validated.gapExplanation.includes("at least 2 validated UX sources")
            ? `${validated.gapExplanation} (Single accepted UX item lacks grounded unmet-pain themes; at least 2 validated UX sources or 1 grounded unmet-pain entry are required to confirm a market gap.)`
            : validated.gapExplanation,
          effectiveGapVerdict,
          validated.accepted,
          validated.rejected
        )
      : sanitizeGapExplanation(
          validated.gapExplanation,
          effectiveGapVerdict,
          userExperience.length
        );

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
  } else if (finalTotalRawCandidates > 0) {
    status = "all_candidates_rejected";
    effectiveScoreNote =
      "Not calculated — candidate sources were retrieved, but none passed domain and problem-relevance validation.";
    effectiveGapExplanation = `Retrieved ${finalTotalRawCandidates} candidate(s) across ${sourcesSucceeded} source(s), but none passed domain, URL, or problem-relevance validation.`;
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
    existing_solutions: finalExistingSolutions,
    affected_users: validated.affectedUsers,
    existing_solution_items: finalExistingSolutionItems,
    unmet_pain_items: validated.unmetPainItems ?? [],
    authoritative_evidence: authoritative,
    user_experience_evidence: userExperience,
    sources_searched: validated.auditEntries,
    rejected_samples: validated.rejected.slice(0, 12),
    coverage: selection.coverage,
    diagnostics,
  };
}
