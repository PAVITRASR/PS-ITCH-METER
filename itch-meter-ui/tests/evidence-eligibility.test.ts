import assert from "node:assert/strict";
import test from "node:test";
import { searchPubMed } from "../lib/evidence/adapters/pubmed";
import { searchSecEdgar } from "../lib/evidence/adapters/secEdgar";
import { searchHackerNews } from "../lib/evidence/adapters/hackerNews";
import { analyzeProblemStatement } from "../lib/evidence/analyzer";
import { hasExplicitTechnologyContext } from "../lib/evidence/classifier";
import { getSourceById } from "../lib/evidence/registry";
import { selectSourcesWithCoverage } from "../lib/evidence/selector";
import type {
  DomainClassification,
  RawCandidate,
  SearchAuditEntry,
  ValidatedEvidence,
} from "../lib/evidence/types";
import {
  prevalidateCandidates,
  validateAndSynthesizeEvidence,
  type PrevalidatedCandidate,
} from "../lib/evidence/validator";

function makeClassification(
  overrides: Partial<DomainClassification>
): DomainClassification {
  return {
    domain: "agriculture",
    domain_label: "Agriculture",
    subdomain: null,
    secondary_domains: [],
    geographic_context: "global",
    confidence: "high",
    is_ambiguous: false,
    clarification_questions: [],
    reasoning: "Domain classification for unit test.",
    search_queries: {
      authoritative: ["crop yield study"],
      user_experience: ["farmer advisory workflow"],
    },
    ...overrides,
  };
}

test("1. India agriculture without tech context blocks Stack Overflow, GitHub, and Hacker News", () => {
  const statement =
    "Smallholder rice farmers in India suffer crop losses from delayed soil salinity testing and lack localized irrigation scheduling advisories.";
  assert.equal(
    hasExplicitTechnologyContext(statement, "agriculture", "irrigation"),
    false
  );

  // Even if an upstream classification includes a spurious "technology" secondary domain,
  // selector must reject ungrounded developer sources.
  const classification = makeClassification({
    domain: "agriculture",
    domain_label: "Agriculture",
    subdomain: "irrigation",
    secondary_domains: ["technology"],
    geographic_context: "India",
    reasoning: "Rice farming soil salinity and irrigation schedule advisory gap in India.",
    search_queries: {
      authoritative: ["soil salinity testing", "irrigation scheduling"],
      user_experience: ["rice farmer irrigation", "salinity testing delays"],
    },
  });

  const selection = selectSourcesWithCoverage(classification);
  const selectedIds = selection.sources.map((s) => s.id);

  assert.equal(selectedIds.includes("se_stackoverflow"), false);
  assert.equal(selectedIds.includes("github_issues"), false);
  assert.equal(selectedIds.includes("hacker_news"), false);
  assert.equal(selectedIds.includes("federal_register"), false);
  assert.equal(selectedIds.includes("openalex"), true);
  assert.equal(selection.coverage.user_experience_coverage, "none");
});

test("2. Healthcare portal problem does not automatically trigger developer-tool sources", () => {
  const statement =
    "Patients experience delayed cancer and rare disease diagnoses when outpatient lab and imaging results sit unreviewed across hospital portals in the US.";
  assert.equal(
    hasExplicitTechnologyContext(statement, "healthcare", "diagnostics"),
    false
  );

  const classification = makeClassification({
    domain: "healthcare",
    domain_label: "Healthcare",
    subdomain: "diagnostics",
    secondary_domains: ["technology"],
    geographic_context: "US",
    reasoning: "Patient diagnostic delays due to unreviewed hospital portal lab results.",
    search_queries: {
      authoritative: ["delayed cancer diagnosis", "unreviewed lab results"],
      user_experience: ["hospital portal latency", "imaging review wait"],
    },
  });

  const selection = selectSourcesWithCoverage(classification);
  const selectedIds = selection.sources.map((s) => s.id);

  assert.equal(selectedIds.includes("pubmed"), true);
  assert.equal(selectedIds.includes("clinical_trials"), true);
  assert.equal(selectedIds.includes("se_medicalsciences"), true);
  assert.equal(selectedIds.includes("github_issues"), false);
  assert.equal(selectedIds.includes("se_stackoverflow"), false);
  assert.equal(selectedIds.includes("hacker_news"), false);
});

test("3. Climate and water telemetry problem does not automatically trigger generic technology sources", () => {
  const statement =
    "Municipal water utilities lack affordable real-time flood risk sensors and urban stormwater runoff telemetry for flash-flood early warning.";
  assert.equal(
    hasExplicitTechnologyContext(statement, "environment", "water_resources"),
    false
  );

  const classification = makeClassification({
    domain: "environment",
    domain_label: "Environment",
    subdomain: "water_resources",
    secondary_domains: ["technology"],
    geographic_context: "global",
    reasoning: "Municipal stormwater runoff monitoring and urban flood warning sensors.",
    search_queries: {
      authoritative: ["real-time flood risk", "stormwater runoff telemetry"],
      user_experience: ["municipal flood sensor", "flash flood warning"],
    },
  });

  const selection = selectSourcesWithCoverage(classification);
  const selectedIds = selection.sources.map((s) => s.id);

  assert.equal(selectedIds.includes("openalex"), true);
  assert.equal(selectedIds.includes("github_issues"), false);
  assert.equal(selectedIds.includes("se_stackoverflow"), false);
  assert.equal(selectedIds.includes("hacker_news"), false);
});

test("4. Cybersecurity problems retain appropriate security and technology sources", () => {
  const classification = makeClassification({
    domain: "cybersecurity",
    domain_label: "Cybersecurity",
    subdomain: "cloud_security",
    secondary_domains: ["technology"],
    geographic_context: "global",
    reasoning: "Cloud engineering teams misconfigure AWS IAM roles and STS credentials.",
  });

  const selection = selectSourcesWithCoverage(classification);
  const selectedIds = selection.sources.map((s) => s.id);

  assert.equal(selectedIds.includes("se_security"), true);
  assert.equal(selectedIds.includes("hacker_news"), true);
  assert.equal(selectedIds.includes("github_issues"), true);
  assert.equal(selectedIds.includes("openalex"), true);
});

test("5. Explicit software-development problems retain Stack Overflow and GitHub eligibility", () => {
  const statement =
    "TypeScript developers struggle with monorepo build caching and CLI debugging tools.";
  assert.equal(
    hasExplicitTechnologyContext(statement, "technology", "developer_tools"),
    true
  );

  const classification = makeClassification({
    domain: "technology",
    domain_label: "Technology",
    subdomain: "developer_tools",
    geographic_context: "global",
    reasoning: "Developer workflow friction debugging TypeScript CLI tools.",
    search_queries: {
      authoritative: ["monorepo build caching"],
      user_experience: ["typescript debugging cli", "monorepo build errors"],
    },
  });

  const selection = selectSourcesWithCoverage(classification);
  const selectedIds = selection.sources.map((s) => s.id);

  assert.equal(selectedIds.includes("se_stackoverflow"), true);
  assert.equal(selectedIds.includes("github_issues"), true);
  assert.equal(selectedIds.includes("hacker_news"), true);
});

test("6. Genuine multi-domain problems retain appropriate secondary-domain sources", () => {
  // PropTech + legal_gov retains Law Stack Exchange
  const propClassification = makeClassification({
    domain: "proptech",
    domain_label: "PropTech",
    subdomain: "property_records",
    secondary_domains: ["legal_gov"],
    geographic_context: "India",
    reasoning: "Property deed verification and encumbrance disputes in India.",
  });
  const propSelection = selectSourcesWithCoverage(propClassification);
  const propIds = propSelection.sources.map((s) => s.id);
  assert.equal(propIds.includes("se_law"), true);
  assert.deepEqual(
    propSelection.coverage.secondary_domain_coverage.covered_domains,
    ["legal_gov"]
  );

  // Finance + explicit API/webhook technology problem retains Stack Overflow
  const apiStatement =
    "Fintech engineers hit Stripe REST API webhook signature failures in Node microservices.";
  assert.equal(
    hasExplicitTechnologyContext(apiStatement, "finance", "payments"),
    true
  );
  const fintechApi = makeClassification({
    domain: "finance",
    domain_label: "Finance",
    subdomain: "apis",
    secondary_domains: ["technology"],
    geographic_context: "global",
    reasoning: "Software engineers debugging payment REST API webhook verification.",
    search_queries: {
      authoritative: ["payment api standards"],
      user_experience: ["stripe webhook signature", "payment rest api"],
    },
  });
  const fintechIds = selectSourcesWithCoverage(fintechApi).sources.map((s) => s.id);
  assert.equal(fintechIds.includes("se_stackoverflow"), true);
});

test("7. Query-echo wrappers are rejected deterministically and never treated as substantive", () => {
  const secSource = getSourceById("sec_edgar")!;
  const audit: SearchAuditEntry[] = [
    {
      source_id: "sec_edgar",
      source_name: secSource.name,
      evidence_category: "authoritative",
      queries_executed: ["equity settlement cycles"],
      raw_count: 1,
      accepted_count: 0,
      rejected_count: 0,
      limitations: secSource.technical_limitations,
    },
  ];
  const fakeEcho: RawCandidate = {
    source_id: "sec_edgar",
    source_name: secSource.name,
    source_type: secSource.source_type,
    evidence_category: "authoritative",
    credibility: "high",
    url: "https://www.sec.gov/Archives/edgar/data/123/0001/doc.htm",
    title: "GENERIC CORP — 8-K (CONFERENCE SLIDES)",
    excerpt:
      'Official SEC 8-K filing submitted by GENERIC CORP matching query "equity settlement cycles".',
    published_at: "2024-01-10T00:00:00.000Z",
  };

  const result = prevalidateCandidates([fakeEcho], [secSource], audit);
  assert.equal(result.prevalidated.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.match(result.rejected[0].reason, /Query-echo/i);
});

test("8. Metadata-only adapters mark provenance transparently and omit query echoes", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.includes("efts.sec.gov")) {
      return new Response(
        JSON.stringify({
          hits: {
            hits: [
              {
                _id: "0001:slides.htm",
                _source: {
                  ciks: ["0000073124"],
                  display_names: ["NORTHERN TRUST CORP"],
                  form: "8-K",
                  file_date: "2024-05-01",
                  adsh: "0000073124-24-000001",
                  file_description: "CONFERENCE SLIDES",
                },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.includes("esearch.fcgi")) {
      return new Response(
        JSON.stringify({ esearchresult: { idlist: ["999999"] } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.includes("esummary.fcgi")) {
      return new Response(
        JSON.stringify({
          result: {
            "999999": {
              uid: "999999",
              title: "Delayed outpatient diagnostic follow-up in US clinics",
              fulljournalname: "Journal of Clinical Medicine",
              epubdate: "2025-02-01",
              authors: [{ name: "Doe J" }],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.includes("hn.algolia.com")) {
      return new Response(
        JSON.stringify({
          hits: [
            {
              objectID: "424242",
              title: "Show HN: External article without inline text",
              url: "https://example.com/post",
              points: 12,
              num_comments: 3,
              created_at: "2026-01-05T00:00:00Z",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const secItems = await searchSecEdgar(getSourceById("sec_edgar")!, [
      "equity settlement cycles",
    ]);
    assert.equal(secItems.length, 1);
    assert.equal(secItems[0].excerpt_kind, "metadata_only");
    assert.ok(secItems[0].content_limitation);
    assert.equal(/matching query/i.test(secItems[0].excerpt), false);

    const pubmedItems = await searchPubMed(getSourceById("pubmed")!, [
      "diagnostic delay",
    ]);
    assert.equal(pubmedItems.length, 1);
    assert.equal(pubmedItems[0].excerpt_kind, "metadata_only");
    assert.ok(pubmedItems[0].content_limitation);

    const hnItems = await searchHackerNews(getSourceById("hacker_news")!, [
      "external article",
    ]);
    assert.equal(hnItems.length, 1);
    assert.equal(hnItems[0].excerpt_kind, "metadata_only");
    assert.ok(hnItems[0].content_limitation);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("9 & 10. Zero UX evidence never yields gap_found and keeps status/gap_verdict consistent", async () => {
  const authOnlyItem: ValidatedEvidence = {
    id: "openalex-1",
    source_id: "openalex",
    source_name: "OpenAlex Scholarly & Policy Research",
    source_type: "research_literature",
    evidence_category: "authoritative",
    credibility: "high",
    url: "https://openalex.org/W123",
    title: "Charging reliability study",
    excerpt: "Empirical evaluation of public DC fast chargers.",
    excerpt_kind: "abstract",
    content_limitation: null,
    published_at: "2024-06-01T00:00:00.000Z",
    relationship: "Examines public EV fast-charger uptime.",
    freshness_note: "1–3 years old",
  };

  const openAlex = getSourceById("openalex")!;
  const partialRes = await analyzeProblemStatement(
    "Commercial EV fleets face public charger downtime in the US.",
    {
      classify: async () =>
        makeClassification({
          domain: "transportation",
          domain_label: "Transportation",
          geographic_context: "US",
        }),
      selectSources: () => ({
        sources: [openAlex],
        coverage: {
          authoritative_coverage: "cross_domain_fallback",
          user_experience_coverage: "none",
          available_authoritative_sources: [
            {
              id: "openalex",
              name: openAlex.name,
              category: "authoritative",
              scope: "cross_domain_fallback",
            },
          ],
          available_user_experience_sources: [],
          selected_sources: [
            {
              id: "openalex",
              name: openAlex.name,
              category: "authoritative",
              scope: "cross_domain_fallback",
            },
          ],
          secondary_domain_coverage: {
            covered_domains: [],
            authoritative_sources: [],
            user_experience_sources: [],
          },
          cross_domain_fallback_used: true,
          domain_specific_sources: [],
          fallback_sources: ["openalex"],
          excluded_geo_sources: [],
          coverage_gaps: [],
        },
      }),
      retrieveCandidates: async () => ({
        candidates: [authOnlyItem],
        auditEntries: [
          {
            source_id: "openalex",
            source_name: openAlex.name,
            evidence_category: "authoritative",
            queries_executed: ["public fast charger"],
            raw_count: 1,
            accepted_count: 0,
            rejected_count: 0,
            limitations: openAlex.technical_limitations,
          },
        ],
      }),
      // Even if a faulty validator step returns gapVerdict="gap_found" with 0 UX evidence,
      // analyzer must enforce insufficient_evidence & gap_exists=false.
      validateAndSynthesize: async () => ({
        accepted: [authOnlyItem],
        rejected: [],
        auditEntries: [
          {
            source_id: "openalex",
            source_name: openAlex.name,
            evidence_category: "authoritative",
            queries_executed: ["public fast charger"],
            raw_count: 1,
            accepted_count: 1,
            rejected_count: 0,
            limitations: openAlex.technical_limitations,
          },
        ],
        gapVerdict: "gap_found",
        gapExplanation: "Authoritative paper discusses charger uptime.",
        existingSolutions: "unknown",
        affectedUsers: "insufficient evidence",
      }),
    }
  );

  assert.equal(partialRes.status, "partial_evidence");
  assert.equal(partialRes.itch_score, null);
  assert.equal(partialRes.gap_verdict, "insufficient_evidence");
  assert.equal(partialRes.gap_exists, false);

  // Ambiguous status consistency check
  const ambRes = await analyzeProblemStatement("portal", {
    classify: async () =>
      makeClassification({
        domain: "ambiguous",
        domain_label: "Ambiguous",
        is_ambiguous: true,
        clarification_questions: ["Which industry?"],
      }),
  });
  assert.equal(ambRes.status, "ambiguous");
  assert.equal(ambRes.itch_score, null);
  assert.equal(ambRes.gap_verdict, "insufficient_evidence");
  assert.equal(ambRes.gap_exists, false);
});

test("11. Metadata-only candidates cannot become accepted UX evidence", async () => {
  const hnSource = getSourceById("hacker_news")!;
  const metadataOnlyUx: RawCandidate = {
    source_id: "hacker_news",
    source_name: hnSource.name,
    source_type: hnSource.source_type,
    evidence_category: "user_experience",
    credibility: "medium",
    url: "https://example.com/aws-iam-post",
    title: "AWS IAM Roles, a tale of unnecessary complexity",
    excerpt:
      "Metadata-only Hacker News thread header (255 points, 87 comments). External link story without inline post body.",
    excerpt_kind: "metadata_only",
    content_limitation:
      "Metadata-only record: Hacker News story has no inline story_text or comment_text.",
    published_at: "2024-05-01T00:00:00.000Z",
    points: 255,
    num_comments: 87,
  };

  const sourceBodyUx: RawCandidate = {
    ...metadataOnlyUx,
    url: "https://news.ycombinator.com/item?id=999001",
    title: "Engineers struggle debugging cross-account STS assumeRole errors",
    excerpt:
      "We hit constant AccessDenied errors whenever CI jobs assume cross-account IAM roles with short STS session limits.",
    excerpt_kind: "source_body",
    content_limitation: null,
  };

  const baseAudit: SearchAuditEntry[] = [
    {
      source_id: "hacker_news",
      source_name: hnSource.name,
      evidence_category: "user_experience",
      queries_executed: ["AWS IAM role"],
      raw_count: 2,
      accepted_count: 0,
      rejected_count: 0,
      limitations: hnSource.technical_limitations,
    },
  ];

  // A. Structural prevalidation rejects metadata-only UX while preserving substantive source_body UX
  const preResult = prevalidateCandidates(
    [metadataOnlyUx, sourceBodyUx],
    [hnSource],
    baseAudit
  );
  assert.equal(preResult.prevalidated.length, 1);
  assert.equal(preResult.prevalidated[0].excerpt_kind, "source_body");
  assert.equal(preResult.rejected.length, 1);
  assert.match(preResult.rejected[0].reason, /Metadata-only UX/i);

  // B. Defense-in-depth: even if prevalidation is bypassed and Groq attempts to accept
  // a metadata_only UX candidate, validateAndSynthesizeEvidence must reject it and refuse gap_found.
  const bypassedCandidate: PrevalidatedCandidate = {
    ...metadataOnlyUx,
    id: "hacker_news-bypass",
    canonical_url: metadataOnlyUx.url,
    freshness_note: "1–3 years old",
  };

  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "mock-groq-key";
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                evaluations: [
                  {
                    index: 0,
                    domain_match: true,
                    problem_relevant: true,
                    relationship: "Title mentions AWS IAM complexity.",
                    reject_reason: null,
                  },
                ],
                gap_verdict: "gap_found",
                gap_explanation: "Accepted metadata-only story.",
                existing_solutions: "unknown",
                affected_users: "cloud engineers",
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  try {
    const semResult = await validateAndSynthesizeEvidence(
      "Engineering teams misconfigure cross-account AWS IAM roles.",
      makeClassification({
        domain: "cybersecurity",
        domain_label: "Cybersecurity",
      }),
      [bypassedCandidate],
      baseAudit,
      []
    );

    assert.equal(semResult.accepted.length, 0);
    assert.equal(semResult.rejected.length, 1);
    assert.match(semResult.rejected[0].reason, /Metadata-only/i);
    assert.equal(semResult.gapVerdict, "insufficient_evidence");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});
