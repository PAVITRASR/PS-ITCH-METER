import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  runSingleQueryWithTelemetry,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const FEDREG_URL = "https://www.federalregister.gov/api/v1/documents.json";

type FedRegDoc = {
  title?: string;
  type?: string;
  abstract?: string | null;
  html_url?: string;
  publication_date?: string;
  document_number?: string;
};

export function executeFederalRegister(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  return runSingleQueryWithTelemetry(queries, async (query) => {
    const params = new URLSearchParams({
      "conditions[term]": query,
      per_page: "6",
    });

    const data = await fetchJsonWithTimeout<{ results?: FedRegDoc[] }>(
      `${FEDREG_URL}?${params}`
    );

    const candidates: RawCandidate[] = [];
    for (const doc of data.results ?? []) {
      if (!doc.title || !doc.html_url) continue;
      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: doc.html_url,
        original_url: doc.html_url,
        title: doc.title.trim(),
        excerpt: doc.abstract
          ? truncateExcerpt(doc.abstract)
          : `Metadata-only Federal Register ${doc.type ?? "Document"} (${doc.document_number ?? "unnumbered"}). No abstract provided.`,
        excerpt_kind: doc.abstract ? "abstract" : "metadata_only",
        content_limitation: doc.abstract
          ? null
          : "Metadata-only record: Federal Register entry has no abstract field.",
        published_at: toIsoDateOrNull(doc.publication_date),
        metadata: {
          native_id: doc.document_number ?? null,
          document_number: doc.document_number ?? null,
          original_url: doc.html_url,
        },
      });
    }

    return candidates;
  });
}

export async function searchFederalRegister(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  return (await executeFederalRegister(source, queries)).candidates;
}
