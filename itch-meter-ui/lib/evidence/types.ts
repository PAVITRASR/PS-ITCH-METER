/**
 * Core types for the domain-aware evidence retrieval and validation pipeline.
 */

export type KnownDomain =
  | "finance"
  | "healthcare"
  | "proptech"
  | "education"
  | "technology"
  | "legal_gov";

/**
 * Open canonical domain slug (e.g. "finance", "agriculture", "climate_change",
 * "fashion_retail", or "ambiguous" when the input genuinely lacks context).
 */
export type PrimaryDomain = KnownDomain | "ambiguous" | (string & {});

export type EvidenceCategory = "authoritative" | "user_experience";

export type SourceType =
  | "regulatory_filing"
  | "government_publication"
  | "research_literature"
  | "clinical_registry"
  | "complaint_database"
  | "qa_forum"
  | "tech_discussion"
  | "issue_tracker"
  | "web_search"
  | "code_repository";

export type CredibilityLevel = "high" | "medium";

export type DomainClassification = {
  domain: PrimaryDomain;
  domain_label: string;
  subdomain: string | null;
  secondary_domains: PrimaryDomain[];
  geographic_context: string;
  confidence: "high" | "medium" | "low";
  is_ambiguous: boolean;
  clarification_questions: string[];
  reasoning: string;
  search_queries: {
    authoritative: string[];
    user_experience: string[];
    direct?: string[];
    adjacent?: string[];
    complaints?: string[];
  };
};

export type CoverageScope = "domain_specific" | "cross_domain_fallback";

export type SecondaryEligibility = "always" | "requires_explicit_context";

export type SourceDefinition = {
  id: string;
  name: string;
  supported_domains: PrimaryDomain[];
  supported_subdomains?: string[];
  coverage_scope?: CoverageScope;
  secondary_eligibility?: SecondaryEligibility;
  supports_all_domains?: boolean;
  requires_explicit_geo_match?: boolean;
  source_type: SourceType;
  evidence_category: EvidenceCategory;
  geographic_coverage: string[];
  credibility: CredibilityLevel;
  evidence_purposes: string[];
  access_method: string;
  technical_limitations: string;
  enabled: boolean;
};

export type SourceCoverageTier =
  | "domain_specific"
  | "cross_domain_fallback"
  | "none";

export type SourceRefSummary = {
  id: string;
  name: string;
  category: EvidenceCategory;
  scope: CoverageScope;
};

export type SourceCoverageSummary = {
  authoritative_coverage: SourceCoverageTier;
  user_experience_coverage: SourceCoverageTier;
  available_authoritative_sources: SourceRefSummary[];
  available_user_experience_sources: SourceRefSummary[];
  selected_sources: SourceRefSummary[];
  secondary_domain_coverage: {
    covered_domains: string[];
    authoritative_sources: string[];
    user_experience_sources: string[];
  };
  cross_domain_fallback_used: boolean;
  domain_specific_sources: string[];
  fallback_sources: string[];
  excluded_geo_sources: Array<{ source_id: string; reason: string }>;
  coverage_gaps: string[];
};

export type DomainRecognitionDiagnostics = {
  domain: PrimaryDomain;
  domain_label: string;
  subdomain: string | null;
  secondary_domains: PrimaryDomain[];
  geographic_context: string;
  confidence: "high" | "medium" | "low";
  clarification_required: boolean;
};

export type SourceCoverageDiagnostics = {
  available_authoritative_sources: SourceRefSummary[];
  available_user_experience_sources: SourceRefSummary[];
  selected_sources: SourceRefSummary[];
  primary_domain_coverage: {
    authoritative: SourceCoverageTier;
    user_experience: SourceCoverageTier;
  };
  secondary_domain_coverage: {
    covered_domains: string[];
    authoritative_sources: string[];
    user_experience_sources: string[];
  };
  cross_domain_fallback_used: boolean;
  cross_domain_fallback_sources: string[];
  coverage_gaps: string[];
};

export type RetrievalDiagnostics = {
  sources_attempted: number;
  sources_succeeded: number;
  sources_failed: number;
  failures: Array<{ source_id: string; source_name: string; reason: string }>;
  total_raw_candidates: number;
};

export type ValidationDiagnostics = {
  accepted_authoritative_count: number;
  accepted_user_experience_count: number;
  rejected_count: number;
  skipped_due_to_eval_cap: number;
  rejection_reasons: Array<{ reason: string; count: number }>;
};

export type PipelineDiagnostics = {
  domain_recognition: DomainRecognitionDiagnostics;
  source_coverage: SourceCoverageDiagnostics;
  retrieval: RetrievalDiagnostics;
  validation: ValidationDiagnostics;
};

export type ExcerptKind =
  | "source_body"
  | "abstract"
  | "structured_record"
  | "metadata_only";

export type ProvenanceReference = {
  source_id: string;
  source_name: string;
  url: string;
  original_url?: string;
  native_id?: string | null;
  excerpt_kind?: ExcerptKind;
};

export type RawCandidate = {
  source_id: string;
  source_name: string;
  source_type: SourceType;
  evidence_category: EvidenceCategory;
  credibility: CredibilityLevel;
  url: string;
  original_url?: string;
  title: string;
  excerpt: string;
  excerpt_kind?: ExcerptKind;
  content_limitation?: string | null;
  published_at: string | null;
  points?: number;
  num_comments?: number;
  metadata?: Record<string, string | number | boolean | null>;
  alternate_sources?: ProvenanceReference[];
};

export type ValidatedEvidence = RawCandidate & {
  id: string;
  relationship: string;
  freshness_note: string | null;
};

export type RejectedCandidateSummary = {
  source_id: string;
  title: string;
  url: string;
  reason: string;
};

export type SearchAuditEntry = {
  source_id: string;
  source_name: string;
  evidence_category: EvidenceCategory;
  queries_executed: string[];
  raw_count: number;
  accepted_count: number;
  rejected_count: number;
  skipped_count?: number;
  limitations: string;
  error?: string;
};

/**
 * Pipeline completion status (evidence validation outcome — distinct from market-gap proof):
 * - "verified": relevant user-experience evidence passed validation (UX Itch Score available;
 *   indicates validated source relevance, not conclusive proof of an unresolved market gap).
 * - "partial_evidence": authoritative evidence passed validation with zero UX evidence;
 *   cannot confirm user frustration or a market gap ("gap_verdict" stays "insufficient_evidence").
 */
export type AnalysisStatus =
  | "verified"
  | "partial_evidence"
  | "all_candidates_rejected"
  | "retrieval_failed"
  | "insufficient_evidence"
  | "no_registered_sources"
  | "ambiguous";

/**
 * Deterministic conclusion about the problem space based on validated UX evidence:
 * - "gap_found" / "well_served" require at least one validated user-experience source.
 * - Authoritative-only or empty-UX runs always yield "insufficient_evidence".
 */
export type GapVerdict =
  | "gap_found"
  | "well_served"
  | "insufficient_evidence";

export type ExistingSolutionItem = {
  name: string;
  coverage: "direct" | "adjacent" | "open_source";
  summary: string;
  source_urls: string[];
};

export type UnmetPainItem = {
  theme: string;
  summary: string;
  severity: "high" | "medium" | "low";
  source_urls: string[];
};

export type AnalysisResult = {
  status: AnalysisStatus;
  classification: DomainClassification;
  itch_score: number | null;
  itch_score_note: string;
  gap_verdict: GapVerdict;
  gap_exists: boolean;
  gap_explanation: string;
  existing_solutions: string;
  affected_users: string;
  existing_solution_items?: ExistingSolutionItem[];
  unmet_pain_items?: UnmetPainItem[];
  authoritative_evidence: ValidatedEvidence[];
  user_experience_evidence: ValidatedEvidence[];
  sources_searched: SearchAuditEntry[];
  rejected_samples: RejectedCandidateSummary[];
  coverage?: SourceCoverageSummary;
  diagnostics: PipelineDiagnostics;
};
