import type {
  DomainClassification,
  RawCandidate,
  SearchAuditEntry,
  SourceDefinition,
} from "../types";
import { executeCfpbComplaints } from "./cfpb";
import { executeClinicalTrials } from "./clinicalTrials";
import { executeEric } from "./eric";
import { executeFederalRegister } from "./federalRegister";
import { executeGitHubIssues } from "./githubIssues";
import { executeGitHubRepos } from "./githubRepos";
import { executeHackerNews } from "./hackerNews";
import {
  AdapterExecutionError,
  type AdapterExecutionResult,
} from "./http";
import { executeOpenAlex } from "./openAlex";
import { executePubMed } from "./pubmed";
import { executeSecEdgar } from "./secEdgar";
import { executeStackExchange } from "./stackExchange";
import { buildTargetedWebUxQueries, executeWebSearch } from "./webSearch";

const STACK_EXCHANGE_SITES: Record<string, string> = {
  se_money: "money",
  se_law: "law",
  se_medicalsciences: "medicalsciences",
  se_academia: "academia",
  se_stackoverflow: "stackoverflow",
  se_security: "security",
  se_travel: "travel",
  se_sustainability: "sustainability",
};

/**
 * Deduplicates query phrases case-insensitively while preserving first occurrence and order.
 */
export function deduplicateQueries(queries: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const raw of queries) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }

  return out;
}

function sanitizeAuditText(text: string): string {
  return text
    .replace(/https?:\/\/[^\s)]+/gi, "[url]")
    .replace(/(key|token|secret|bearer)\s*[=:]\s*\S+/gi, "[redacted]")
    .trim()
    .slice(0, 140);
}

const REVIEW_QUERY_PRIORITY_RE =
  /\b(site:(?:reddit|capterra|g2|trustpilot|apps\.apple)|reddit|review|reviews|forum|g2|trustpilot|capterra|hacker\s*news)\b/i;

function prioritizeReviewComplaints(complaints: string[]): string[] {
  const deduped = deduplicateQueries(complaints);
  const reviewFirst = deduped.filter((q) => REVIEW_QUERY_PRIORITY_RE.test(q));
  const others = deduped.filter((q) => !REVIEW_QUERY_PRIORITY_RE.test(q));
  return [...reviewFirst, ...others];
}

async function runSourceAdapter(
  source: SourceDefinition,
  queries: string[],
  classification: DomainClassification
): Promise<AdapterExecutionResult> {
  if (queries.length === 0) {
    return { candidates: [], executed_queries: [], partial_errors: [] };
  }

  if (source.id in STACK_EXCHANGE_SITES) {
    return executeStackExchange(
      source,
      STACK_EXCHANGE_SITES[source.id],
      queries
    );
  }

  switch (source.id) {
    case "sec_edgar":
      return executeSecEdgar(source, queries);
    case "cfpb_complaints":
      return executeCfpbComplaints(source, queries);
    case "pubmed":
      return executePubMed(source, queries);
    case "clinical_trials":
      return executeClinicalTrials(source, queries);
    case "federal_register":
      return executeFederalRegister(source, queries);
    case "openalex":
      return executeOpenAlex(source, queries);
    case "eric":
      return executeEric(source, queries);
    case "hacker_news":
      return executeHackerNews(source, queries);
    case "github_repos":
      return executeGitHubRepos(source, queries);
    case "github_issues":
      return executeGitHubIssues(source, queries);
    case "web_search": {
      const targetedUx = buildTargetedWebUxQueries(classification);
      const complaintQueries = deduplicateQueries([
        ...targetedUx,
        ...prioritizeReviewComplaints(classification.search_queries.complaints ?? []),
      ]);
      return executeWebSearch(source, queries, { complaintQueries });
    }
    default:
      return { candidates: [], executed_queries: [], partial_errors: [] };
  }
}

function selectQueriesForSource(
  source: SourceDefinition,
  classification: DomainClassification
): string[] {
  const {
    authoritative = [],
    user_experience = [],
    direct = [],
    adjacent = [],
    complaints = [],
  } = classification.search_queries;

  if (source.id === "web_search") {
    const orderedComplaints = prioritizeReviewComplaints(complaints);
    const solutionSlice = deduplicateQueries([
      ...direct.slice(0, 1),
      ...adjacent.slice(0, 1),
      ...direct,
      ...adjacent,
    ]).slice(0, 2);
    const expanded = deduplicateQueries([
      ...solutionSlice,
      ...orderedComplaints.slice(0, 2),
      ...direct,
      ...adjacent,
    ]);
    return expanded.length > 0
      ? expanded
      : deduplicateQueries([...user_experience, ...authoritative]).slice(0, 3);
  }

  if (source.id === "github_repos") {
    const repoQueries = deduplicateQueries([...direct, ...adjacent]);
    return repoQueries.length > 0
      ? repoQueries
      : deduplicateQueries(user_experience).slice(0, 2);
  }

  if (source.id === "hacker_news") {
    const hnComplaints = complaints.filter(
      (q) => !/\breddit\b/i.test(q) && !/\bOR\b/.test(q)
    );
    const hnQueries = deduplicateQueries([
      ...hnComplaints,
      ...user_experience,
      ...direct,
    ]);
    return hnQueries.length > 0
      ? hnQueries
      : deduplicateQueries(authoritative).slice(0, 2);
  }

  const categoryQueries =
    source.evidence_category === "authoritative"
      ? authoritative
      : user_experience;

  const dedupCategory = deduplicateQueries(categoryQueries);
  return dedupCategory.length > 0
    ? dedupCategory
    : deduplicateQueries([...authoritative, ...user_experience]).slice(0, 2);
}

export async function retrieveCandidatesFromSources(
  sources: SourceDefinition[],
  classification: DomainClassification
): Promise<{ candidates: RawCandidate[]; auditEntries: SearchAuditEntry[] }> {
  const results = await Promise.all(
    sources.map(async (source) => {
      const queries = selectQueriesForSource(source, classification);

      try {
        const result = await runSourceAdapter(source, queries, classification);
        const sanitizedPartial = result.partial_errors.map(sanitizeAuditText);
        const limitations =
          sanitizedPartial.length > 0
            ? `${source.technical_limitations} [Partial query failure: ${sanitizedPartial.join("; ")}]`
            : source.technical_limitations;
        const audit: SearchAuditEntry = {
          source_id: source.id,
          source_name: source.name,
          evidence_category: source.evidence_category,
          queries_executed: result.executed_queries.map(sanitizeAuditText),
          raw_count: result.candidates.length,
          accepted_count: 0,
          rejected_count: 0,
          limitations,
        };
        return { items: result.candidates, audit };
      } catch (err) {
        const attemptedQueries =
          err instanceof AdapterExecutionError
            ? err.executed_queries.map(sanitizeAuditText)
            : [];
        const audit: SearchAuditEntry = {
          source_id: source.id,
          source_name: source.name,
          evidence_category: source.evidence_category,
          queries_executed: attemptedQueries,
          raw_count: 0,
          accepted_count: 0,
          rejected_count: 0,
          limitations: source.technical_limitations,
          error: err instanceof Error ? err.message : "Source fetch failed",
        };
        return { items: [] as RawCandidate[], audit };
      }
    })
  );

  return {
    candidates: results.flatMap((r) => r.items),
    auditEntries: results.map((r) => r.audit),
  };
}
