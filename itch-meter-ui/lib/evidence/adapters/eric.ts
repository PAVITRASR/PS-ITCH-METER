import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  normalizeDoi,
  runSingleQueryWithTelemetry,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const ERIC_URL = "https://api.ies.ed.gov/eric/";

type EricDoc = {
  id: string;
  title?: string;
  description?: string;
  publicationdateyear?: number;
  doi?: string;
};

export function executeEric(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  return runSingleQueryWithTelemetry(queries, async (query) => {
    const data = await fetchJsonWithTimeout<{ response?: { docs?: EricDoc[] } }>(
      `${ERIC_URL}?${new URLSearchParams({
        search: query,
        rows: "6",
        format: "json",
      })}`
    );

    const candidates: RawCandidate[] = [];
    for (const doc of data.response?.docs ?? []) {
      if (!doc.id || !doc.title) continue;
      const pubDate = doc.publicationdateyear
        ? toIsoDateOrNull(`${doc.publicationdateyear}-01-01`)
        : null;
      const ericUrl = `https://eric.ed.gov/?id=${encodeURIComponent(doc.id)}`;
      const extractedDoi = normalizeDoi(doc.doi);

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: ericUrl,
        original_url: ericUrl,
        title: doc.title.trim(),
        excerpt: doc.description
          ? truncateExcerpt(doc.description)
          : `Metadata-only ERIC record (${doc.id}). No abstract description available.`,
        excerpt_kind: doc.description ? "abstract" : "metadata_only",
        content_limitation: doc.description
          ? null
          : "Metadata-only record: ERIC entry has no description/abstract.",
        published_at: pubDate,
        metadata: {
          native_id: doc.id,
          eric_id: doc.id,
          doi: extractedDoi,
          original_url: ericUrl,
        },
      });
    }

    return candidates;
  });
}

export async function searchEric(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  return (await executeEric(source, queries)).candidates;
}
