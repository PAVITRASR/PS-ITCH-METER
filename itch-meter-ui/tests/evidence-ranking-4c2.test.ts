import test from "node:test";
import assert from "node:assert/strict";

import { analyzeProblemStatement } from "../lib/evidence/analyzer";
import { getSourceById } from "../lib/evidence/registry";
import type {
  DomainClassification,
  EvidenceCategory,
  RawCandidate,
  SearchAuditEntry,
  SourceType,
} from "../lib/evidence/types";
import {
  AUTH_BASE_QUOTA,
  GLOBAL_EVAL_CAP,
  PER_SOURCE_EVAL_CAP,
  UX_BASE_QUOTA,
  prevalidateCandidates,
  selectBalancedEvalCandidates,
  validateAndSynthesizeEvidence,
  type PrevalidatedCandidate,
} from "../lib/evidence/validator";

function makeClassification(
  overrides: Partial<DomainClassification> = {}
): DomainClassification {
  return {
    domain: "finance",
    domain_label: "Finance",
    subdomain: "payments",
    secondary_domains: [],
    geographic_context: "US",
    confidence: "high",
    is_ambiguous: false,
    clarification_questions: [],
    reasoning: "Payment settlement and billing complaints.",
    search_queries: {
      authoritative: ["payment settlement rules", "wire transfer compliance"],
      user_experience: ["payment settlement delay", "merchant payout freeze"],
    },
    ...overrides,
  };
}

function makePrevalidated(
  overrides: Partial<PrevalidatedCandidate> & { source_id: string; idx: number }
): PrevalidatedCandidate {
  const src = getSourceById(overrides.source_id);
  const category: EvidenceCategory =
    overrides.evidence_category ?? src?.evidence_category ?? "user_experience";
  const sourceType: SourceType =
    overrides.source_type ??
    src?.source_type ??
    (category === "authoritative" ? "research_literature" : "qa_forum");
  const url =
    overrides.url ?? `https://example.com/${overrides.source_id}/${overrides.idx}`;
  return {
    id: overrides.id ?? `${overrides.source_id}-${overrides.idx}`,
    source_id: overrides.source_id,
    source_name: overrides.source_name ?? src?.name ?? overrides.source_id,
    source_type: sourceType,
    evidence_category: category,
    credibility: overrides.credibility ?? "medium",
    url,
    original_url: overrides.original_url ?? url,
    canonical_url: overrides.canonical_url ?? url,
    title:
      overrides.title ??
      `Payment settlement delay item ${overrides.idx} from ${overrides.source_id}`,
    excerpt:
      overrides.excerpt ??
      "Merchants experience multi-day payment settlement delay and unexpected payout freezes.",
    excerpt_kind:
      overrides.excerpt_kind ??
      (category === "authoritative" ? "abstract" : "source_body"),
    content_limitation: overrides.content_limitation ?? null,
    published_at:
      overrides.published_at === undefined
        ? "2026-01-15T00:00:00Z"
        : overrides.published_at,
    freshness_note: overrides.freshness_note ?? "Recent (<1 year)",
    points: overrides.points,
    num_comments: overrides.num_comments,
    metadata: overrides.metadata,
  };
}

function countBySource(items: PrevalidatedCandidate[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item.source_id] = (counts[item.source_id] ?? 0) + 1;
  }
  return counts;
}

test("1, 2, 5, 6 & 7. Four authoritative + three UX sources give all sources round-robin slots without starvation", () => {
  const classification = makeClassification();
  const candidates: PrevalidatedCandidate[] = [
    // 4 auth sources x 4 each = 16 auth candidates (12 after per-source cap of 3)
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({ source_id: "sec_edgar", idx, evidence_category: "authoritative" })
    ),
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({ source_id: "federal_register", idx, evidence_category: "authoritative" })
    ),
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({ source_id: "openalex", idx, evidence_category: "authoritative" })
    ),
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({ source_id: "eric", idx, evidence_category: "authoritative" })
    ),
    // 3 UX sources x 4 each = 12 UX candidates (9 after per-source cap of 3)
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({ source_id: "cfpb_complaints", idx, excerpt_kind: "structured_record" })
    ),
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({ source_id: "se_money", idx })
    ),
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({
        source_id: "hacker_news",
        idx,
        metadata: { native_id: `hn-${idx}`, thread_id: `thread-${idx}`, item_type: "story" },
      })
    ),
  ];

  const { selected, skipped } = selectBalancedEvalCandidates(
    candidates,
    classification
  );

  assert.equal(selected.length, GLOBAL_EVAL_CAP);
  assert.equal(selected.length + skipped.length, candidates.length);

  const authSelected = selected.filter((c) => c.evidence_category === "authoritative");
  const uxSelected = selected.filter((c) => c.evidence_category === "user_experience");
  assert.equal(authSelected.length, AUTH_BASE_QUOTA);
  assert.equal(uxSelected.length, UX_BASE_QUOTA);

  const counts = countBySource(selected);
  assert.equal(counts.sec_edgar, 3);
  assert.equal(counts.federal_register, 3);
  assert.equal(counts.openalex, 2);
  assert.equal(counts.eric, 2);
  assert.equal(counts.cfpb_complaints, 3);
  assert.equal(counts.se_money, 3);
  assert.equal(counts.hacker_news, 2);
  for (const count of Object.values(counts)) {
    assert.ok(count <= PER_SOURCE_EVAL_CAP);
  }
});

test("3 & 4. Category reallocation works when one category has <6 or 0 candidates and respects per-source cap", () => {
  const classification = makeClassification();

  // Case A: 2 auth + 9 UX across 3 sources -> 2 auth + 9 UX = 11 total
  const scarceAuth = [
    ...[1, 2].map((idx) =>
      makePrevalidated({ source_id: "openalex", idx, evidence_category: "authoritative" })
    ),
    ...[1, 2, 3].map((idx) =>
      makePrevalidated({ source_id: "cfpb_complaints", idx, excerpt_kind: "structured_record" })
    ),
    ...[1, 2, 3].map((idx) => makePrevalidated({ source_id: "se_money", idx })),
    ...[1, 2, 3].map((idx) => makePrevalidated({ source_id: "se_stackoverflow", idx })),
  ];
  const resScarce = selectBalancedEvalCandidates(scarceAuth, classification);
  assert.equal(resScarce.selected.length, 11);
  assert.equal(
    resScarce.selected.filter((c) => c.evidence_category === "user_experience").length,
    9
  );

  // Case B: 0 auth + 16 UX across 4 sources (capped 3 each = 12 total)
  const zeroAuth = ["cfpb_complaints", "se_money", "se_stackoverflow", "github_issues"].flatMap(
    (source_id) =>
      [1, 2, 3, 4].map((idx) => makePrevalidated({ source_id, idx }))
  );
  const resZeroAuth = selectBalancedEvalCandidates(zeroAuth, classification);
  assert.equal(resZeroAuth.selected.length, 12);
  assert.equal(resZeroAuth.skipped.length, 4);
  for (const count of Object.values(countBySource(resZeroAuth.selected))) {
    assert.equal(count, 3);
  }

  // Case C: 0 UX + 8 auth across 3 auth sources -> 8 auth selected (<=3 per source)
  const zeroUx = [
    ...[1, 2, 3, 4].map((idx) =>
      makePrevalidated({ source_id: "openalex", idx, evidence_category: "authoritative" })
    ),
    ...[1, 2, 3].map((idx) =>
      makePrevalidated({ source_id: "sec_edgar", idx, evidence_category: "authoritative" })
    ),
    ...[1].map((idx) =>
      makePrevalidated({ source_id: "federal_register", idx, evidence_category: "authoritative" })
    ),
  ];
  const resZeroUx = selectBalancedEvalCandidates(zeroUx, classification);
  assert.equal(resZeroUx.selected.length, 7);
  assert.equal(countBySource(resZeroUx.selected).openalex, 3);
  assert.equal(countBySource(resZeroUx.selected).sec_edgar, 3);
  assert.equal(countBySource(resZeroUx.selected).federal_register, 1);

  // Case D: Unequal UX counts (5 in source A, 1 in source B) -> A=3, B=1 (not 4,0)
  const unequalUx = [
    ...[1, 2, 3, 4, 5].map((idx) => makePrevalidated({ source_id: "se_money", idx })),
    makePrevalidated({ source_id: "se_stackoverflow", idx: 1 }),
  ];
  const resUnequal = selectBalancedEvalCandidates(unequalUx, classification);
  assert.equal(resUnequal.selected.length, 4);
  assert.equal(countBySource(resUnequal.selected).se_money, 3);
  assert.equal(countBySource(resUnequal.selected).se_stackoverflow, 1);
  // First picked in round-robin are one from each source before source A's 2nd and 3rd
  assert.equal(resUnequal.selected[0].source_id, "se_money");
  assert.equal(resUnequal.selected[1].source_id, "se_stackoverflow");
});

test("8, 9, 10, 11, 12 & 16. Deterministic ranker prioritizes content > relevance > recency > engagement and handles missing dates/engagement", () => {
  const classification = makeClassification({
    search_queries: {
      authoritative: ["soil salinity irrigation"],
      user_experience: ["payment settlement delay"],
    },
  });

  // Same source (openalex) with varying richness, relevance, recency, engagement, and missing dates
  const metaOnlyHighEng = makePrevalidated({
    source_id: "openalex",
    idx: 1,
    evidence_category: "authoritative",
    title: "Soil salinity irrigation meta header",
    excerpt: "Metadata-only scholarly record matching soil salinity irrigation.",
    excerpt_kind: "metadata_only",
    published_at: "2026-02-01T00:00:00Z",
    points: 500,
    num_comments: 200,
  });

  const lowRelAbstract = makePrevalidated({
    source_id: "openalex",
    idx: 2,
    evidence_category: "authoritative",
    title: "Agricultural crop pricing model",
    excerpt: "General market overview with minimal soil connection.",
    excerpt_kind: "abstract",
    published_at: "2026-02-20T00:00:00Z",
  });

  const highRelOlderAbstract = makePrevalidated({
    source_id: "openalex",
    idx: 3,
    evidence_category: "authoritative",
    title: "Soil salinity irrigation scheduling",
    excerpt: "Field trials examine soil salinity and irrigation timing across farms.",
    excerpt_kind: "abstract",
    published_at: "2024-01-01T00:00:00Z",
  });

  const highRelNewerAbstract = makePrevalidated({
    source_id: "openalex",
    idx: 4,
    evidence_category: "authoritative",
    title: "Soil salinity irrigation advisories",
    excerpt: "Empirical evaluation of soil salinity and irrigation management.",
    excerpt_kind: "abstract",
    published_at: "2026-02-15T00:00:00Z",
  });

  const undatedAbstract = makePrevalidated({
    source_id: "openalex",
    idx: 5,
    evidence_category: "authoritative",
    title: "Soil salinity irrigation handbook",
    excerpt: "Technical guide on soil salinity and irrigation drainage.",
    excerpt_kind: "abstract",
    published_at: null,
    freshness_note: "Publication date unavailable",
  });

  const inputOrder = [
    metaOnlyHighEng,
    lowRelAbstract,
    highRelOlderAbstract,
    highRelNewerAbstract,
    undatedAbstract,
  ];

  const run1 = selectBalancedEvalCandidates(inputOrder, classification);
  const run2 = selectBalancedEvalCandidates(inputOrder, classification);

  assert.deepEqual(
    run1.selected.map((c) => c.id),
    run2.selected.map((c) => c.id),
    "Selection order must be deterministic across identical runs"
  );
  // Top 3 substantive abstracts outrank metadata-only despite metadata-only being index 0 with 500 pts
  assert.deepEqual(
    run1.selected.map((c) => c.id),
    [highRelNewerAbstract.id, highRelOlderAbstract.id, undatedAbstract.id]
  );
  assert.ok(!run1.selected.some((c) => c.id === metaOnlyHighEng.id));

  // Missing date candidate is still selected when cap permits (never rejected for missing date)
  const onlyUndatedAndMeta = selectBalancedEvalCandidates(
    [metaOnlyHighEng, undatedAbstract],
    classification
  );
  assert.equal(onlyUndatedAndMeta.selected[0].id, undatedAbstract.id);
  assert.equal(onlyUndatedAndMeta.selected.length, 2);

  // Missing engagement vs explicit zero engagement tie deterministically by originalIndex
  const zeroEng = makePrevalidated({
    source_id: "se_money",
    idx: 10,
    title: "Payment settlement delay issue",
    excerpt: "Payment settlement delay impacts small merchants.",
    points: 0,
    num_comments: 0,
  });
  const missingEng = makePrevalidated({
    source_id: "se_money",
    idx: 11,
    title: "Payment settlement delay issue",
    excerpt: "Payment settlement delay impacts small merchants.",
  });
  const engTie = selectBalancedEvalCandidates(
    [missingEng, zeroEng],
    classification
  );
  assert.deepEqual(
    engTie.selected.map((c) => c.id),
    [missingEng.id, zeroEng.id]
  );
});

test("13, 14 & 15. HN thread-concentration rule prevents one thread from monopolising UX slots across story-only, comment-only, and multi-thread inputs", () => {
  const classification = makeClassification();

  // Case A: Story + 3 comments on thread T1 + 2 other independent threads T2, T3
  const hnStoryPlusComments: PrevalidatedCandidate[] = [
    makePrevalidated({
      source_id: "hacker_news",
      idx: 1,
      title: "Payment settlement delay comment 1",
      excerpt: "Payment settlement delay comment on thread 7000.",
      points: 99,
      metadata: { native_id: "7001", thread_id: "7000", item_type: "comment" },
    }),
    makePrevalidated({
      source_id: "hacker_news",
      idx: 2,
      title: "Payment settlement delay story",
      excerpt: "Payment settlement delay full story on thread 7000.",
      points: 50,
      metadata: { native_id: "7000", thread_id: "7000", item_type: "story" },
    }),
    makePrevalidated({
      source_id: "hacker_news",
      idx: 3,
      title: "Payment settlement delay comment 2",
      excerpt: "Another comment on thread 7000.",
      metadata: { native_id: "7002", thread_id: "7000", item_type: "comment" },
    }),
    makePrevalidated({
      source_id: "hacker_news",
      idx: 4,
      title: "Payment settlement delay separate thread B",
      excerpt: "Independent discussion about payment settlement delay.",
      metadata: { native_id: "8000", thread_id: "8000", item_type: "story" },
    }),
    makePrevalidated({
      source_id: "hacker_news",
      idx: 5,
      title: "Payment settlement delay separate thread C",
      excerpt: "Third independent discussion on payment settlement delay.",
      metadata: { native_id: "9000", thread_id: "9000", item_type: "story" },
    }),
  ];

  const multiThreadRes = selectBalancedEvalCandidates(
    hnStoryPlusComments,
    classification
  );
  // 3 independent threads selected: substantive story 7000 beats comment 7001, plus 8000 & 9000
  assert.deepEqual(
    multiThreadRes.selected.map((c) => c.metadata?.native_id),
    ["7000", "8000", "9000"]
  );
  assert.equal(multiThreadRes.skipped.length, 2);

  // Case B: Comment-only single thread -> strongest 1 comment represents the thread, rest skipped
  const commentOnly = [1, 2, 3].map((idx) =>
    makePrevalidated({
      source_id: "hacker_news",
      idx,
      title: "Merchant payout freeze thread",
      excerpt:
        idx === 2
          ? "Detailed payment settlement delay report with payout freeze dates."
          : "Short reply mentioning freeze.",
      metadata: { native_id: `710${idx}`, thread_id: "7100", item_type: "comment" },
    })
  );
  const commentOnlyRes = selectBalancedEvalCandidates(commentOnly, classification);
  assert.equal(commentOnlyRes.selected.length, 1);
  assert.equal(commentOnlyRes.selected[0].metadata?.native_id, "7102");
  assert.equal(commentOnlyRes.skipped.length, 2);

  // Case C: Story-only single thread remains valid
  const storyOnly = [
    makePrevalidated({
      source_id: "hacker_news",
      idx: 1,
      metadata: { native_id: "7200", thread_id: "7200", item_type: "story" },
    }),
  ];
  const storyOnlyRes = selectBalancedEvalCandidates(storyOnly, classification);
  assert.equal(storyOnlyRes.selected.length, 1);
  assert.equal(storyOnlyRes.selected[0].metadata?.native_id, "7200");
});

test("17 & 18. Prevalidation-rejected candidates never enter evaluation selection and end-to-end accounting reconciles cleanly", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-groq-key";

  let evaluatedIndicesCount = 0;

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("api.groq.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const prompt: string = body?.messages?.[0]?.content ?? "";
      if (prompt.includes("open-domain problem classifier")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    domain: "cybersecurity",
                    domain_label: "Cybersecurity",
                    subdomain: "cloud_security",
                    secondary_domains: ["technology"],
                    geographic_context: "global",
                    confidence: "high",
                    is_ambiguous: false,
                    clarification_questions: [],
                    reasoning: "Cloud IAM STS token governance issue.",
                    search_queries: {
                      authoritative: ["IAM role governance"],
                      user_experience: ["AWS STS role bug"],
                    },
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      // Verify validator received 3 OpenAlex + 1 GitHub + 1 HN (only 1 from thread 8801) + 2 SE = 7 eval candidates
      // (and rejected 1 HN metadata-only comment? no, metadata-only UX dropped in prevalidate;
      //  plus 1 extra HN comment from same thread skipped by thread cap!)
      const matches = prompt.match(/\[\d+\]\s/g) ?? [];
      evaluatedIndicesCount = matches.length;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  evaluations: matches.map((_, index) => ({
                    index,
                    domain_match: true,
                    problem_relevant: index !== 0, // reject 1 authoritative item via LLM
                    relationship: index !== 0 ? "Relevant IAM evidence." : "",
                    reject_reason: index === 0 ? "Too generic" : null,
                  })),
                  gap_verdict: "gap_found",
                  gap_explanation: "UX sources report STS IAM friction.",
                  existing_solutions: "AWS IAM Access Analyzer",
                  affected_users: "Cloud security engineers",
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (url.includes("api.openalex.org")) {
      return new Response(
        JSON.stringify({
          results: [1, 2, 3, 4].map((n) => ({
            id: `https://openalex.org/W${n}`,
            title: `IAM Role Governance Paper ${n}`,
            publication_date: `2026-01-0${n}`,
            doi: `https://doi.org/10.1000/iam${n}`,
            abstract_inverted_index: { IAM: [0], role: [1], governance: [2] },
          })),
        }),
        { status: 200 }
      );
    }

    if (url.includes("api.github.com")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              html_url: "https://github.com/org/repo/issues/1",
              title: "AWS STS role bug in CI",
              body: "Engineers see STS AssumeRole permission boundary failures.",
              created_at: "2026-02-01T00:00:00Z",
              comments: 4,
              reactions: { total_count: 10 },
              state: "open",
            },
            {
              html_url: "https://github.com/org/repo/issues/2",
              title: "Empty body metadata-only issue",
              body: "",
              created_at: "2026-02-02T00:00:00Z",
              comments: 1,
              state: "open",
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (url.includes("hn.algolia.com")) {
      if (url.includes("tags=story")) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                objectID: "8801",
                title: "AWS STS role bug in multi-account CI",
                story_text: "STS temporary credentials break cross-account pipelines.",
                points: 40,
                num_comments: 12,
                created_at: "2026-02-05T00:00:00Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          hits: [
            {
              objectID: "8802",
              story_id: 8801,
              parent_id: 8801,
              story_title: "AWS STS role bug in multi-account CI",
              comment_text: "Comment confirming AWS STS role bug in CI deployments.",
              created_at: "2026-02-05T01:00:00Z",
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (url.includes("api.stackexchange.com")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              question_id: 901,
              title: "AWS STS role bug in AssumeRole?",
              body: "<p>Our STS role assumption fails across AWS accounts.</p>",
              link: "https://security.stackexchange.com/questions/901",
              score: 5,
              answer_count: 2,
              creation_date: 1769000000,
              tags: ["aws", "sts"],
            },
          ],
        }),
        { status: 200 }
      );
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const res = await analyzeProblemStatement(
      "Engineering teams face AWS STS role bugs across cross-account CI/CD pipelines."
    );

    // Raw: OpenAlex=4 (3 eval, 1 skipped_cap), GitHub=2 (1 eval, 1 prevalidation-rejected metadata-only),
    //      HN=2 (1 eval story 8801, 1 skipped comment 8802 from same thread), SE=1 (1 eval) => raw=9
    assert.equal(res.diagnostics.retrieval.total_raw_candidates, 9);
    assert.equal(evaluatedIndicesCount, 6);
    assert.equal(res.diagnostics.validation.accepted_authoritative_count, 2);
    assert.equal(res.diagnostics.validation.accepted_user_experience_count, 3);
    assert.equal(res.diagnostics.validation.rejected_count, 2); // 1 prevalidation + 1 LLM
    assert.equal(res.diagnostics.validation.skipped_due_to_eval_cap, 2); // 1 OpenAlex + 1 HN thread comment

    // Conservation invariant: accepted + rejected + skipped === total_raw_candidates
    const v = res.diagnostics.validation;
    assert.equal(
      v.accepted_authoritative_count +
        v.accepted_user_experience_count +
        v.rejected_count +
        v.skipped_due_to_eval_cap,
      res.diagnostics.retrieval.total_raw_candidates
    );

    // Prevalidation-rejected metadata-only GH issue and cap-skipped HN comment never leak into accepted
    assert.ok(
      !res.user_experience_evidence.some((e) => e.url.includes("/issues/2"))
    );
    assert.ok(
      !res.user_experience_evidence.some((e) => e.metadata?.native_id === "8802")
    );
    // Skipped items are not misclassified as rejected_samples
    assert.ok(!res.rejected_samples.some((r) => r.url.includes("id=8802")));
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("Prevalidation-rejected candidates excluded before selectBalancedEvalCandidates never enter LLM prompt", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  let sawRejectedUrl = false;
  process.env.GROQ_API_KEY = "test-groq-key";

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
                    relationship: "Valid complaint.",
                    reject_reason: null,
                  },
                ],
                gap_verdict: "gap_found",
                gap_explanation: "Valid.",
                existing_solutions: "Bank",
                affected_users: "Consumers",
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );

  // Override fetch wrapper to inspect prompt safely
  const origFetch2 = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const prompt = JSON.parse(String(init?.body ?? "{}")).messages?.[0]?.content ?? "";
    if (prompt.includes("Rejected Wrapper")) sawRejectedUrl = true;
    return origFetch2(input, init);
  };

  try {
    const valid: RawCandidate = {
      source_id: cfpb.id,
      source_name: cfpb.name,
      source_type: cfpb.source_type,
      evidence_category: "user_experience",
      credibility: "high",
      url: "https://www.consumerfinance.gov/data-research/consumer-complaints/search/detail/CMP-1",
      title: "Checking: Fees",
      excerpt: "Consumer reported repeated unexpected checking account fees.",
      excerpt_kind: "structured_record",
      published_at: "2026-01-10T00:00:00Z",
      metadata: { native_id: "CMP-1" },
    };
    const rejectedCandidate: RawCandidate = {
      source_id: cfpb.id,
      source_name: cfpb.name,
      source_type: cfpb.source_type,
      evidence_category: "user_experience",
      credibility: "high",
      url: "https://www.consumerfinance.gov/data-research/consumer-complaints/search/detail/CMP-2",
      title: "Rejected Wrapper",
      excerpt: "Metadata-only CFPB entry with no narrative.",
      excerpt_kind: "metadata_only",
      published_at: "2026-01-10T00:00:00Z",
      metadata: { native_id: "CMP-2" },
    };

    const audit: SearchAuditEntry[] = [
      {
        source_id: cfpb.id,
        source_name: cfpb.name,
        evidence_category: "user_experience",
        queries_executed: ["checking fees"],
        raw_count: 2,
        accepted_count: 0,
        rejected_count: 0,
        limitations: cfpb.technical_limitations,
      },
    ];

    const pre = prevalidateCandidates([valid, rejectedCandidate], [cfpb], audit);
    assert.equal(pre.prevalidated.length, 1);
    assert.equal(pre.rejected.length, 1);

    const val = await validateAndSynthesizeEvidence(
      "Checking account fee complaints",
      makeClassification(),
      pre.prevalidated,
      pre.auditEntries,
      pre.rejected
    );
    assert.equal(sawRejectedUrl, false);
    assert.equal(val.accepted.length, 1);
    assert.equal(val.rejected.length, 1);
    assert.equal(val.auditEntries[0].skipped_count ?? 0, 0);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});
