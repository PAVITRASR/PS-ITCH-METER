import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  runSingleQueryWithTelemetry,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const CT_URL = "https://clinicaltrials.gov/api/v2/studies";

type CTStudy = {
  protocolSection?: {
    identificationModule?: {
      nctId?: string;
      briefTitle?: string;
      organization?: { fullName?: string };
    };
    descriptionModule?: {
      briefSummary?: string;
    };
    statusModule?: {
      startDateStruct?: { date?: string };
      overallStatus?: string;
    };
  };
};

export function executeClinicalTrials(
  source: SourceDefinition,
  queries: string[]
): Promise<AdapterExecutionResult> {
  return runSingleQueryWithTelemetry(queries, async (query) => {
    const data = await fetchJsonWithTimeout<{ studies?: CTStudy[] }>(
      `${CT_URL}?${new URLSearchParams({
        "query.term": query,
        pageSize: "5",
      })}`
    );

    const candidates: RawCandidate[] = [];
    for (const study of data.studies ?? []) {
      const idMod = study.protocolSection?.identificationModule;
      const descMod = study.protocolSection?.descriptionModule;
      const statusMod = study.protocolSection?.statusModule;
      if (!idMod?.nctId || !idMod?.briefTitle) continue;

      const studyUrl = `https://clinicaltrials.gov/study/${idMod.nctId}`;

      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: source.source_type,
        evidence_category: source.evidence_category,
        credibility: source.credibility,
        url: studyUrl,
        original_url: studyUrl,
        title: idMod.briefTitle.trim(),
        excerpt: descMod?.briefSummary
          ? truncateExcerpt(descMod.briefSummary)
          : `Metadata-only clinical trial header (${statusMod?.overallStatus ?? "registered"}, sponsor: ${idMod.organization?.fullName ?? "N/A"}). No study summary indexed.`,
        excerpt_kind: descMod?.briefSummary ? "abstract" : "metadata_only",
        content_limitation: descMod?.briefSummary
          ? null
          : "Metadata-only record: ClinicalTrials entry lacks a briefSummary.",
        published_at: toIsoDateOrNull(statusMod?.startDateStruct?.date),
        metadata: {
          native_id: idMod.nctId,
          nct_id: idMod.nctId,
          original_url: studyUrl,
        },
      });
    }

    return candidates;
  });
}

export async function searchClinicalTrials(
  source: SourceDefinition,
  queries: string[]
): Promise<RawCandidate[]> {
  return (await executeClinicalTrials(source, queries)).candidates;
}
