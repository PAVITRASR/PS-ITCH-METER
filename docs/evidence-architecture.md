# PS ITCH METER — Domain-Aware Evidence Architecture

## Overview

The Problem Statement Analyzer (`POST /api/analyze`) uses an open-domain, modular four-stage pipeline in `itch-meter-ui/lib/evidence/` so evidence retrieval, validation, and score availability are transparent, domain-appropriate, and strictly grounded in retrieved content.

## Four-Stage Pipeline Architecture

### 1. Open-Domain Classification (`lib/evidence/classifier.ts`)
- Classifies arbitrary problem statements across any industry, profession, or everyday domain into an open canonical slug (`domain`) and human-readable `domain_label`, plus `subdomain`, `secondary_domains`, `geographic_context`, and `confidence`.
- Unfamiliar or emerging domains (e.g., `agriculture`, `fashion_retail`, `renewable_energy`, `food_technology`) are **never** collapsed into `"ambiguous"`.
- Reserves `is_ambiguous: true` and `clarification_questions` strictly for genuinely underspecified inputs.
- **Grounded secondary domains:** `hasExplicitTechnologyContext()` prevents `"technology"` from entering `secondary_domains` for non-technical inputs (e.g., farming advisories, hospital portals, flood sensors) unless explicit developer/API/engineering terminology is present.
- Generates separate 2–3 word noun search queries for `authoritative` vs `user_experience` sources.

### 2. Configurable Source Registry & Selector (`lib/evidence/registry.ts`, `lib/evidence/selector.ts`)
- Every registered source defines `supported_domains`, `coverage_scope` (`"domain_specific"` vs `"cross_domain_fallback"`), `evidence_category` (`"authoritative"` vs `"user_experience"`), `geographic_coverage`, `requires_explicit_geo_match`, `credibility`, `evidence_purposes`, `access_method`, and `technical_limitations`.
- **Cross-domain fallback:** `openalex` (`authoritative`, global) provides scholarly/policy research fallback for open domains without dedicated authoritative registries; academic papers never count as user-experience evidence or contribute to the Itch Score.
- **Geographic restrictions:** `federal_register` and `cfpb_complaints` (`requires_explicit_geo_match: true`, US-only) are selected **only** when `geographic_context` explicitly indicates the United States and are excluded for `"India"`, `"global"`, or `"unknown"` contexts.
- **Multi-domain balancing & secondary eligibility:** `selectSourcesWithCoverage()` allocates slots across primary and secondary domains without letting secondary domains crowd out primary coverage. Developer-oriented sources (`github_issues`, `se_stackoverflow`, `hacker_news`) specify `secondary_eligibility: "requires_explicit_context"` so unrelated domains cannot trigger them via a loose secondary `"technology"` label.

### 3. Concurrent Source Retrieval & Limitations (`lib/evidence/adapters/`)
- **SEC EDGAR (`sec_edgar`, Finance, Authoritative, US/Global):** Queries `efts.sec.gov/LATEST/search-index` (`10-K`, `10-Q`, `8-K`). Limitation: filing metadata only without secondary document fetch.
- **CFPB Consumer Complaints (`cfpb_complaints`, Finance/PropTech, User-Experience, US-only):** Queries `consumerfinance.gov` complaint API. Limitation: US consumer financial products only.
- **Stack Exchange (`se_money`, `se_law`, `se_medicalsciences`, `se_academia`, `se_stackoverflow`, `se_security`, `se_travel`, `se_sustainability`, User-Experience, Global):** Uses `api.stackexchange.com/2.3/search/advanced` (`filter=withbody`). Limitation: 300 unauthenticated req/day/IP; self-reported Q&A. (`se_sustainability` focuses on household solar/energy, not macro municipal climate modeling.)
- **PubMed (`pubmed`, Healthcare, Authoritative, Global):** Uses NCBI E-utilities `esearch` + `esummary`. Limitation: 3 req/sec unauthenticated; title/journal metadata.
- **ClinicalTrials.gov (`clinical_trials`, Healthcare, Authoritative, Global/US):** Uses v2 studies API (`briefSummary`). Limitation: clinical studies only.
- **U.S. Federal Register (`federal_register`, Cross-Domain US Regulatory Fallback, Authoritative, US-only):** Official federal rules/notices with abstracts. Limitation: US federal level only.
- **OpenAlex (`openalex`, Cross-Domain Fallback, Authoritative, Global):** Scholarly & policy literature with reconstructed abstracts and secondary-query fallback when primary results are `< 3`. Limitation: shared daily unauthenticated IP budget (supports optional `OPENALEX_API_KEY`).
- **ERIC (`eric`, Education, Authoritative, Global/US):** IES education research database with descriptions.
- **Hacker News (`hacker_news`, Technology/Cybersecurity, User-Experience, Global):** Queries both `tags=story` and `tags=comment` on Algolia. Limitation: developer/startup skew.
- **GitHub Public Issues (`github_issues`, Technology/Cybersecurity, User-Experience, Global):** Searches open/closed issues with body excerpts. Limitation: ~10 unauthenticated req/min/IP.
- **Timeout & Error Isolation:** `fetchJsonWithTimeout` enforces a **15s timeout** (`15000ms`) per HTTP call (`40s` with retry in `groqClient.ts`). Individual source failures are recorded in `diagnostics.retrieval.failures` without aborting sibling sources.

### 4. Validation, Status Semantics & UX-Only Scoring (`lib/evidence/validator.ts`, `lib/evidence/scoring.ts`, `lib/evidence/analyzer.ts`)
- `prevalidateCandidates()` checks source identity, `http(s)` URL validity, rejects synthesized query-echo wrappers (`isQueryEchoWrapper()`), performs canonical URL/title deduplication, and evaluates publication date freshness.
- Every candidate tracks `excerpt_kind` (`"source_body"`, `"abstract"`, `"structured_record"`, or `"metadata_only"`) and optional `content_limitation` so records lacking full abstracts/bodies are never disguised as narrative excerpts.
- `validateAndSynthesizeEvidence()` evaluates title + excerpt semantics with explicit provenance labels (up to 3 per source, 12 total; any excess is transparently recorded in `skipped_due_to_eval_cap`), rejecting homonyms and off-domain matches.
- `computeUxItchScore()` computes a 0–100 score **exclusively** from validated `user_experience` evidence and returns `null` when none exists.
- **Evidence Validation (`status`) vs. Market-Gap Validation (`gap_verdict`):**
  - `AnalysisResult.status` reports **evidence retrieval & relevance state** (`ambiguous`, `no_registered_sources`, `retrieval_failed`, `insufficient_evidence`, `all_candidates_rejected`, `partial_evidence`, `verified`). `verified` indicates that relevant UX evidence passed validation (enabling a UX Itch Score), **not** conclusive proof of a market gap.
  - `AnalysisResult.gap_verdict` (`gap_found`, `well_served`, `insufficient_evidence`) is deterministically locked to `"insufficient_evidence"` (and `gap_exists: false`) whenever zero UX evidence passed validation, ensuring authoritative research alone never confirms a market gap or validated user frustration.
- Every response includes `diagnostics` (`domain_recognition`, `source_coverage`, `retrieval`, `validation`) built strictly from observed pipeline counts.

## Shared API Rate Limiting (`lib/rateLimit.ts`, `lib/supabaseServer.ts`)

- Both `POST /api/analyze` and `POST /api/business-ideas` enforce shared rate limits backed by `public.api_rate_limits` and the atomic `public.consume_rate_limit` PostgreSQL RPC (`supabase/migrations/20261211000001_api_rate_limits.sql`).
- Client IPs are extracted from Vercel-populated proxy headers (`x-vercel-forwarded-for` → `x-real-ip` → `x-forwarded-for`) and keyed with HMAC-SHA256 (`hashClientIp`) so plaintext IPs are never stored.
- Initial configurable limits (per 60s window): `/api/analyze` (`5/IP`, `30 global`) and `/api/business-ideas` (`10/IP`, `60 global`).
- **Fail-closed behavior:** Missing `SUPABASE_SERVICE_ROLE_KEY` or RPC timeouts (`3000ms` bounded `AbortController`) / database errors return sanitized `503` without invoking Groq; exceeded limits return `429` with `Retry-After` and `X-RateLimit-*` headers.
