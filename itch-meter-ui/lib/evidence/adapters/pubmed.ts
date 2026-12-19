import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  normalizeDoi,
  runSingleQueryWithTelemetry,
  stripHtml,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const ESEARCH_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi";
const ESUMMARY_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi";

type ESearchResp = {
  esearchresult?: { idlist?: string[] };
};

type ESummaryDoc = {
  uid: string;
  title?: string;
  fulljournalname?: string;
  source?: string;
  epubdate?: string;
  pubdate?: string;
  elocationid?: string;
  articleids?: Array<{ idtype?: string; value?: string }>;
  authors?: Array<{ name?: string }>;
};

function extractPubMedDoi(doc: ESummaryDoc): string | null {
  for (const entry of doc.articleids ?? []) {
    if (entry?.idtype?.toLowerCase() === "doi") {
      const normalized = normalizeDoi(entry.value);
      if (normalized) return normalized;
    }
  }
  if (doc.elocationid) {
    const match = doc.elocationid.match(/doi:\s*([^\s;]+)/i);
    if (match) {
      return normalizeDoi(match[1]);
    }
  }
  return null;
}

export function executePubMed(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  return runSingleQueryWithTelemetry(queries, async (query) => {
    const searchData = await fetchJsonWithTimeout<ESearchResp>(
      `${ESEARCH_URL}?${new URLSearchParams({
        db: "pubmed",
        term: query,
        retmode: "json",
        retmax: "6",
        sort: "relevance",
      })}`
    );

    const ids = searchData.esearchresult?.idlist ?? [];
    if (ids.length === 0) return [];

    const summaryData = await fetchJsonWithTimeout<{
      result?: Record<string, ESummaryDoc | string[]>;
    }>(
      `${ESUMMARY_URL}?${new URLSearchParams({
        db: "pubmed",
        id: ids.join(","),
        retmode: "json",
      })}`
    );

    const candidates: RawCandidate[] = [];
    for (const id of ids) {
      const doc = summaryData.result?.[id] as ESummaryDoc | undefined;
      if (!doc || !doc.title) continue;
      const journal = doc.fulljournalname ?? doc.source ?? "PubMed";
      const firstAuthor = doc.authors?.[0]?.name;
      const cleanTitle = stripHtml(doc.title);
      const excerpt = truncateExcerpt(
        `Metadata-only citation in ${journal}${firstAuthor ? ` (lead author: ${firstAuthor})` : ""}. No abstract text retrieved via esummary.`
      );

      const pubmedUrl = `https://pubmed.ncbi.nlm.nih.gov/${doc.uid}/`;
      const extractedDoi = extractPubMedDoi(doc);

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: pubmedUrl,
        original_url: pubmedUrl,
        title: cleanTitle,
        excerpt,
        excerpt_kind: "metadata_only",
        content_limitation:
          "Metadata-only record: PubMed esummary returns citation headers without abstract text.",
        published_at: toIsoDateOrNull(doc.epubdate ?? doc.pubdate),
        metadata: {
          native_id: String(doc.uid),
          pmid: String(doc.uid),
          doi: extractedDoi,
          original_url: pubmedUrl,
        },
      });
    }

    return candidates;
  });
}

export async function searchPubMed(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  return (await executePubMed(source, queries)).candidates;
}
