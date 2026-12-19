import type { SourceDefinition } from "./types";

/**
 * Configurable registry of domain-aware evidence sources.
 * Authoritative sources (regulatory, official stats, scholarly research) are strictly
 * separated from user-experience sources (complaints, Q&A forums, developer discussions).
 */
export const SOURCE_REGISTRY: SourceDefinition[] = [
  // ---- FINANCE ----
  {
    id: "sec_edgar",
    name: "SEC EDGAR Full-Text Filings",
    supported_domains: ["finance"],
    supported_subdomains: ["stock_market", "banking", "payments", "lending", "insurance"],
    source_type: "regulatory_filing",
    evidence_category: "authoritative",
    geographic_coverage: ["US", "global"],
    credibility: "high",
    evidence_purposes: [
      "company_disclosures",
      "market_infrastructure_risks",
      "regulatory_context",
    ],
    access_method: "GET https://efts.sec.gov/LATEST/search-index (public JSON with User-Agent)",
    technical_limitations:
      "US public company filings only; returns filing metadata rather than full paragraph excerpts without secondary document fetch.",
    enabled: true,
  },
  {
    id: "cfpb_complaints",
    name: "CFPB Consumer Complaint Database",
    supported_domains: ["finance", "proptech"],
    supported_subdomains: [
      "banking",
      "payments",
      "personal_finance",
      "lending",
      "mortgages",
      "housing_finance",
    ],
    coverage_scope: "domain_specific",
    requires_explicit_geo_match: true,
    source_type: "complaint_database",
    evidence_category: "user_experience",
    geographic_coverage: ["US"],
    credibility: "high",
    evidence_purposes: [
      "verified_consumer_complaints",
      "recurring_financial_frustration",
      "company_issue_tracking",
    ],
    access_method:
      "GET https://www.consumerfinance.gov/data-research/consumer-complaints/search/api/v1/ (public JSON)",
    technical_limitations:
      "US-only consumer financial products (banking, cards, mortgages, loans); excludes pure equity trading platforms without banking complaints.",
    enabled: true,
  },
  {
    id: "se_money",
    name: "Personal Finance & Money Stack Exchange",
    supported_domains: ["finance", "proptech"],
    supported_subdomains: [
      "stock_market",
      "banking",
      "payments",
      "personal_finance",
      "real_estate",
    ],
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global", "US", "UK", "India"],
    credibility: "medium",
    evidence_purposes: ["user_questions", "workflow_friction", "retail_investor_pain"],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=money",
    technical_limitations:
      "Unauthenticated quota of 300 req/day per IP; Q&A format skews toward retail finance & tax questions.",
    enabled: true,
  },

  // ---- HEALTHCARE ----
  {
    id: "pubmed",
    name: "PubMed Biomedical Literature (NCBI)",
    supported_domains: ["healthcare"],
    supported_subdomains: [
      "diagnostics",
      "patient_experience",
      "healthcare_administration",
      "telehealth",
      "clinical_trials",
    ],
    source_type: "research_literature",
    evidence_category: "authoritative",
    geographic_coverage: ["global"],
    credibility: "high",
    evidence_purposes: [
      "clinical_research",
      "diagnostic_error_studies",
      "health_system_evidence",
    ],
    access_method:
      "GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi + esummary.fcgi (public JSON)",
    technical_limitations:
      "Max 3 req/sec without NCBI API key; esummary returns title and journal metadata rather than full abstract text.",
    enabled: true,
  },
  {
    id: "clinical_trials",
    name: "ClinicalTrials.gov Study Registry",
    supported_domains: ["healthcare"],
    supported_subdomains: ["diagnostics", "clinical_trials", "patient_experience"],
    source_type: "clinical_registry",
    evidence_category: "authoritative",
    geographic_coverage: ["global", "US"],
    credibility: "high",
    evidence_purposes: ["active_research_gaps", "clinical_interventions"],
    access_method: "GET https://clinicaltrials.gov/api/v2/studies (public JSON)",
    technical_limitations:
      "Focused on registered clinical studies rather than hospital billing or non-clinical administration.",
    enabled: true,
  },
  {
    id: "se_medicalsciences",
    name: "Medical Sciences Stack Exchange",
    supported_domains: ["healthcare"],
    supported_subdomains: ["diagnostics", "patient_experience", "healthcare_administration"],
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global"],
    credibility: "medium",
    evidence_purposes: ["patient_and_clinician_questions", "workflow_confusion"],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=medicalsciences",
    technical_limitations:
      "Smaller community than Stack Overflow; Q&A posts represent self-reported questions, not clinical consensus.",
    enabled: true,
  },

  // ---- PROPTECH / LEGAL / GOV + CONDITIONAL US REGULATORY FALLBACK ----
  {
    id: "federal_register",
    name: "U.S. Federal Register",
    supported_domains: [
      "proptech",
      "legal_gov",
      "finance",
      "healthcare",
      "education",
      "agriculture",
      "climate_change",
      "renewable_energy",
      "transportation",
      "cybersecurity",
    ],
    supported_subdomains: [
      "property_records",
      "land_registration",
      "title_deeds",
      "public_records",
      "regulatory_compliance",
      "healthcare_administration",
    ],
    coverage_scope: "cross_domain_fallback",
    supports_all_domains: true,
    requires_explicit_geo_match: true,
    source_type: "government_publication",
    evidence_category: "authoritative",
    geographic_coverage: ["US"],
    credibility: "high",
    evidence_purposes: ["official_regulations", "agency_notices", "public_record_rules"],
    access_method: "GET https://www.federalregister.gov/api/v1/documents.json (public JSON)",
    technical_limitations:
      "U.S. federal regulations and notices only; never applicable to non-US or state/local-only jurisdictions without US federal nexus.",
    enabled: true,
  },
  {
    id: "se_law",
    name: "Law Stack Exchange",
    supported_domains: ["proptech", "legal_gov"],
    supported_subdomains: [
      "property_records",
      "real_estate",
      "land_registration",
      "title_deeds",
      "contracts",
      "public_records",
    ],
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global", "US", "UK", "India"],
    credibility: "medium",
    evidence_purposes: [
      "property_deed_disputes",
      "encumbrance_questions",
      "citizen_legal_friction",
    ],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=law",
    technical_limitations:
      "Community Q&A across multiple jurisdictions (US/UK/common law); posts are not formal legal advice.",
    enabled: true,
  },

  // ---- CROSS-DOMAIN AUTHORITATIVE RESEARCH FALLBACK ----
  {
    id: "openalex",
    name: "OpenAlex Scholarly & Policy Research",
    supported_domains: [
      "proptech",
      "legal_gov",
      "healthcare",
      "education",
      "finance",
      "technology",
      "agriculture",
      "climate_change",
      "renewable_energy",
      "transportation",
      "fashion_retail",
      "cybersecurity",
      "tourism",
      "sports",
    ],
    coverage_scope: "cross_domain_fallback",
    supports_all_domains: true,
    source_type: "research_literature",
    evidence_category: "authoritative",
    geographic_coverage: ["global", "India", "US", "UK", "EU"],
    credibility: "high",
    evidence_purposes: [
      "empirical_studies",
      "cross_domain_research_fallback",
      "policy_analysis",
    ],
    access_method:
      "GET https://api.openalex.org/works (public JSON; supports optional OPENALEX_API_KEY)",
    technical_limitations:
      "Cross-domain scholarly fallback only: covers academic/policy literature rather than direct user-experience complaints or real-time commercial tooling; unauthenticated requests share a daily IP budget.",
    enabled: true,
  },

  // ---- EDUCATION ----
  {
    id: "eric",
    name: "ERIC Education Resources Information Center",
    supported_domains: ["education"],
    supported_subdomains: [
      "learning_management",
      "assessment",
      "student_services",
      "curriculum",
    ],
    source_type: "research_literature",
    evidence_category: "authoritative",
    geographic_coverage: ["global", "US"],
    credibility: "high",
    evidence_purposes: ["education_research", "edtech_efficacy", "institutional_studies"],
    access_method: "GET https://api.ies.ed.gov/eric/ (public JSON)",
    technical_limitations:
      "Focuses on academic and institutional education studies rather than consumer app reviews.",
    enabled: true,
  },
  {
    id: "se_academia",
    name: "Academia Stack Exchange",
    supported_domains: ["education"],
    supported_subdomains: ["learning_management", "assessment", "student_services"],
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global"],
    credibility: "medium",
    evidence_purposes: ["educator_and_student_pain_points", "lms_and_grading_friction"],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=academia",
    technical_limitations:
      "Skews toward higher education faculty and graduate students rather than K-12.",
    enabled: true,
  },

  // ---- TECHNOLOGY / DEVELOPER TOOLS ----
  {
    id: "se_stackoverflow",
    name: "Stack Overflow",
    supported_domains: ["technology", "cybersecurity"],
    supported_subdomains: ["developer_tools", "apis", "infrastructure", "security", "ai_ml"],
    coverage_scope: "domain_specific",
    secondary_eligibility: "requires_explicit_context",
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global"],
    credibility: "medium",
    evidence_purposes: ["developer_api_pain", "integration_failures", "tooling_gaps"],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=stackoverflow",
    technical_limitations:
      "Focuses on implementation errors and API usability rather than business viability.",
    enabled: true,
  },
  {
    id: "hacker_news",
    name: "Hacker News (Stories & Comments)",
    supported_domains: ["technology", "cybersecurity"],
    supported_subdomains: ["developer_tools", "apis", "infrastructure", "security", "ai_ml", "cloud_security"],
    coverage_scope: "domain_specific",
    secondary_eligibility: "requires_explicit_context",
    source_type: "tech_discussion",
    evidence_category: "user_experience",
    geographic_coverage: ["global", "US"],
    credibility: "medium",
    evidence_purposes: [
      "developer_discussions",
      "startup_tooling_frustrations",
      "existing_competitor_mentions",
    ],
    access_method: "GET https://hn.algolia.com/api/v1/search (public JSON)",
    technical_limitations:
      "Strongly skewed toward software engineers and startup founders; unsuitable as primary evidence for non-tech sectors.",
    enabled: true,
  },
  {
    id: "github_issues",
    name: "GitHub Public Issues",
    supported_domains: ["technology", "cybersecurity"],
    supported_subdomains: ["developer_tools", "apis", "infrastructure", "security", "ai_ml", "cloud_security"],
    coverage_scope: "domain_specific",
    secondary_eligibility: "requires_explicit_context",
    source_type: "issue_tracker",
    evidence_category: "user_experience",
    geographic_coverage: ["global"],
    credibility: "high",
    evidence_purposes: ["concrete_bug_reports", "missing_sdk_features", "api_limitations"],
    access_method: "GET https://api.github.com/search/issues (public JSON)",
    technical_limitations:
      "Unauthenticated search limited to ~10 requests/minute per IP; covers open-source/public repos only.",
    enabled: true,
  },

  // ---- SELECTIVE VERIFIED STACK EXCHANGE COMMUNITIES ----
  {
    id: "se_security",
    name: "Information Security Stack Exchange",
    supported_domains: ["cybersecurity"],
    supported_subdomains: ["cloud_security", "cloud_iam", "security", "application_security", "network_security"],
    coverage_scope: "domain_specific",
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global"],
    credibility: "medium",
    evidence_purposes: ["security_practitioner_pain", "iam_and_auth_friction", "vulnerability_workflows"],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=security",
    technical_limitations:
      "Practitioner Q&A format; focuses on technical security architecture rather than enterprise procurement.",
    enabled: true,
  },
  {
    id: "se_travel",
    name: "Travel Stack Exchange",
    supported_domains: ["tourism"],
    supported_subdomains: ["eco_tourism", "permits", "hospitality", "air_travel", "bookings"],
    coverage_scope: "domain_specific",
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global"],
    credibility: "medium",
    evidence_purposes: ["traveler_friction", "permit_and_booking_pain", "destination_logistics"],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=travel",
    technical_limitations:
      "Represents individual traveler questions rather than B2B tour-operator or hotel back-office software reviews.",
    enabled: true,
  },
  {
    id: "se_sustainability",
    name: "Sustainable Living Stack Exchange",
    supported_domains: ["renewable_energy", "sustainability"],
    supported_subdomains: ["rooftop_solar", "solar_energy", "net_metering", "energy_efficiency"],
    coverage_scope: "domain_specific",
    source_type: "qa_forum",
    evidence_category: "user_experience",
    geographic_coverage: ["global"],
    credibility: "medium",
    evidence_purposes: ["household_solar_and_grid_questions", "consumer_sustainability_friction"],
    access_method: "GET https://api.stackexchange.com/2.3/search/advanced?site=sustainability",
    technical_limitations:
      "Focused on individual/household energy and sustainable living (not macro municipal climate modeling or utility-scale grids).",
    enabled: true,
  },
];

export function getSourceById(id: string): SourceDefinition | undefined {
  return SOURCE_REGISTRY.find((s) => s.id === id);
}
