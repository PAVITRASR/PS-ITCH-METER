import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  runSingleQueryWithTelemetry,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const SEC_EFTS_URL = "https://efts.sec.gov/LATEST/search-index";

type SecHit = {
  _id: string;
  _source?: {
    ciks?: string[];
    display_names?: string[];
    form?: string;
    file_date?: string;
    adsh?: string;
    file_description?: string;
    file_type?: string;
  };
};

export function executeSecEdgar(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  return runSingleQueryWithTelemetry(queries, async (query) => {
    const data = await fetchJsonWithTimeout<{ hits?: { hits?: SecHit[] } }>(
      `${SEC_EFTS_URL}?${new URLSearchParams({
        q: query,
        forms: "10-K,10-Q,8-K",
      })}`,
      {
        headers: {
          "User-Agent": "PS-Itch-Meter academic-research@example.com",
        },
      }
    );

    const candidates: RawCandidate[] = [];
    for (const hit of (data.hits?.hits ?? []).slice(0, 6)) {
      const s = hit._source;
      const cik = s?.ciks?.[0];
      const adsh = s?.adsh;
      const filename = hit._id.includes(":") ? hit._id.split(":")[1] : null;
      if (!s || !cik || !adsh || !filename) continue;

      const cikNum = Number.parseInt(cik, 10);
      if (Number.isNaN(cikNum)) continue;

      const company = s.display_names?.[0] ?? `CIK ${cik}`;
      const form = s.form ?? "SEC Filing";
      const desc = s.file_description ?? s.file_type ?? "Filing document";
      const url = `https://www.sec.gov/Archives/edgar/data/${cikNum}/${adsh.replace(/-/g, "")}/${filename}`;

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url,
        original_url: url,
        title: `${company} — ${form} (${desc})`,
        excerpt: truncateExcerpt(
          `Metadata-only SEC ${form} filing header (${desc}) filed by ${company} on ${s.file_date ?? "unknown date"}. No filing body excerpt retrieved.`
        ),
        excerpt_kind: "metadata_only",
        content_limitation:
          "Metadata-only record: SEC EFTS search index returns filing headers without full document text.",
        published_at: toIsoDateOrNull(s.file_date),
        metadata: {
          native_id: `${cikNum}:${adsh}:${filename}`,
          cik: String(cikNum),
          adsh,
          original_url: url,
        },
      });
    }

    return candidates;
  });
}

export async function searchSecEdgar(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  return (await executeSecEdgar(source, queries)).candidates;
}
