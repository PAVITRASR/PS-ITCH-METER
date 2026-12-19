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
import { executeHackerNews } from "./hackerNews";
import {
  AdapterExecutionError,
  type AdapterExecutionResult,
} from "./http";
import { executeOpenAlex } from "./openAlex";
import { executePubMed } from "./pubmed";
import { executeSecEdgar } from "./secEdgar";
import { executeStackExchange } from "./stackExchange";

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

async function runSourceAdapter(
  source: SourceDefinition,
  queries: string[]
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
    case "github_issues":
      return executeGitHubIssues(source, queries);
    default:
      return { candidates: [], executed_queries: [], partial_errors: [] };
  }
}

export async function retrieveCandidatesFromSources(
  sources: SourceDefinition[],
  classification: DomainClassification
): Promise<{ candidates: RawCandidate[]; auditEntries: SearchAuditEntry[] }> {
  const results = await Promise.all(
    sources.map(async (source) => {
      const categoryQueries =
        source.evidence_category === "authoritative"
          ? classification.search_queries.authoritative
          : classification.search_queries.user_experience;

      const dedupCategory = deduplicateQueries(categoryQueries);
      const queries =
        dedupCategory.length > 0
          ? dedupCategory
          : deduplicateQueries([
              ...classification.search_queries.authoritative,
              ...classification.search_queries.user_experience,
            ]).slice(0, 2);

      try {
        const result = await runSourceAdapter(source, queries);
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
