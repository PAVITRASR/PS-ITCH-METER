import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  recordPartialFailures,
  settleQueryTasks,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const CFPB_URL =
  "https://www.consumerfinance.gov/data-research/consumer-complaints/search/api/v1/";

type CFPBHit = {
  _id: string;
  _source?: {
    complaint_id?: string;
    product?: string;
    sub_product?: string;
    issue?: string;
    sub_issue?: string;
    company?: string;
    company_response?: string;
    timely?: string;
    date_received?: string;
    state?: string;
  };
};

export async function executeCfpbComplaints(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  const candidates: RawCandidate[] = [];
  const seenComplaintIds = new Set<string>();
  const dispatched = queries.slice(0, 2);

  const tasks = dispatched.map((search_term) => async () => {
    const data = await fetchJsonWithTimeout<{ hits?: { hits?: CFPBHit[] } }>(
      `${CFPB_URL}?${new URLSearchParams({
        search_term,
        no_aggs: "true",
        size: "5",
      })}`
    );

    if (!data || typeof data !== "object" || !Array.isArray(data.hits?.hits)) {
      throw new Error(
        "CFPB returned unexpected response shape (missing hits array)"
      );
    }

    return data.hits.hits;
  });

  const { results, errors } = await settleQueryTasks(
    tasks,
    source.name,
    dispatched
  );

  for (const hits of results) {
    for (const hit of hits) {
      const s = hit._source;
      const id = s?.complaint_id ?? hit._id;
      if (!s || !id || seenComplaintIds.has(id)) continue;
      seenComplaintIds.add(id);

      const productLabel = [s.product, s.sub_product].filter(Boolean).join(" / ");
      const issueLabel = [s.issue, s.sub_issue].filter(Boolean).join(" — ");
      const title = `${productLabel || "Consumer Finance"}: ${issueLabel || "Complaint"}`;
      const excerpt = truncateExcerpt(
        `Consumer complaint filed against ${s.company ?? "financial institution"}${s.state ? ` (${s.state})` : ""}. Issue: ${issueLabel || "Not specified"}. Resolution: ${s.company_response ?? "N/A"}.`
      );

      const detailUrl = `https://www.consumerfinance.gov/data-research/consumer-complaints/search/detail/${encodeURIComponent(String(id))}`;

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: detailUrl,
        original_url: detailUrl,
        title,
        excerpt,
        excerpt_kind: "structured_record",
        content_limitation:
          "Structured CFPB complaint metadata (product, issue, resolution); consumer free-text narrative not retrieved.",
        published_at: toIsoDateOrNull(s.date_received),
        points: 1,
        num_comments: 0,
        metadata: {
          native_id: String(id),
          complaint_id: s.complaint_id ? String(s.complaint_id) : String(id),
          company: s.company ?? null,
          state: s.state ?? null,
          original_url: detailUrl,
        },
      });
    }
  }

  return {
    candidates,
    executed_queries: dispatched,
    partial_errors: errors,
  };
}

export async function searchCfpbComplaints(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  const result = await executeCfpbComplaints(source, queries);
  recordPartialFailures(result.candidates, result.partial_errors);
  return result.candidates;
}
