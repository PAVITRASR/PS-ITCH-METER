import assert from "node:assert/strict";
import test from "node:test";
import { analyzeProblemStatement } from "../lib/evidence/analyzer";
import type { AnalysisResult } from "../lib/evidence/types";

function getUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function getBodyPrompt(init?: RequestInit): string {
  if (typeof init?.body !== "string") return "";
  try {
    const parsed = JSON.parse(init.body) as {
      messages?: Array<{ content?: string }>;
    };
    return parsed.messages?.[0]?.content ?? "";
  } catch {
    return "";
  }
}

function groqJsonResponse(obj: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(obj) } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

/**
 * Verifies cross-stage pipeline diagnostics invariants across retrieval, validation, and scoring.
 */
function assertDiagnosticsInvariants(res: AnalysisResult): void {
  const { retrieval, validation } = res.diagnostics;

  assert.equal(
    retrieval.sources_attempted,
    retrieval.sources_succeeded + retrieval.sources_failed,
    "sources_attempted must equal sources_succeeded + sources_failed"
  );
  assert.equal(retrieval.sources_attempted, res.sources_searched.length);
  assert.equal(retrieval.failures.length, retrieval.sources_failed);

  const expectedRaw = res.sources_searched.reduce(
    (sum, s) => sum + s.raw_count,
    0
  );
  assert.equal(retrieval.total_raw_candidates, expectedRaw);

  for (const audit of res.sources_searched) {
    if (audit.error) {
      assert.ok(
        retrieval.failures.some((f) => f.source_id === audit.source_id),
        `Failed source ${audit.source_id} must appear in diagnostics.retrieval.failures`
      );
    }
  }

  assert.equal(
    validation.accepted_authoritative_count,
    res.authoritative_evidence.length
  );
  assert.equal(
    validation.accepted_user_experience_count,
    res.user_experience_evidence.length
  );
  assert.equal(
    validation.accepted_authoritative_count +
      validation.accepted_user_experience_count +
      validation.rejected_count +
      validation.skipped_due_to_eval_cap,
    retrieval.total_raw_candidates,
    "Every retrieved candidate must be accounted for across accepted, rejected, or capped"
  );

  if (res.user_experience_evidence.length === 0) {
    assert.equal(res.itch_score, null);
    assert.equal(res.gap_verdict, "insufficient_evidence");
    assert.equal(res.gap_exists, false);
  }
}

async function withMockedPipelineEnv(
  fetchHandler: (url: string, init?: RequestInit) => Promise<Response> | Response,
  fn: () => Promise<void>
): Promise<void> {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-groq-key";
  globalThis.fetch = async (input, init) => {
    const url = getUrl(input);
    return fetchHandler(url, init);
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
}

test("E2E A & H: Successful multi-source retrieval reconciles queries, deduplicates HN objectIDs, and computes UX score", async () => {
  const dispatchedUrls: string[] = [];

  await withMockedPipelineEnv(
    (url, init) => {
      dispatchedUrls.push(url);
      if (url.includes("api.groq.com")) {
        const prompt = getBodyPrompt(init);
        if (prompt.includes("open-domain problem classifier")) {
          return groqJsonResponse({
            domain: "cybersecurity",
            domain_label: "Cybersecurity",
            subdomain: "cloud_security",
            secondary_domains: ["technology"],
            geographic_context: "global",
            confidence: "high",
            is_ambiguous: false,
            clarification_questions: [],
            reasoning: "Cloud engineering AWS IAM misconfiguration issue.",
            search_queries: {
              authoritative: ["IAM role governance", "IAM role security", "unused third query"],
              user_experience: ["AWS IAM role", "aws iam role", "STS credentials"],
            },
          });
        }
        return groqJsonResponse({
          evaluations: [
            {
              index: 0,
              domain_match: true,
              problem_relevant: true,
              relationship: "Studies IAM external ID governance (1).",
              reject_reason: null,
            },
            {
              index: 1,
              domain_match: true,
              problem_relevant: true,
              relationship: "Studies STS auditing governance (2).",
              reject_reason: null,
            },
            {
              index: 2,
              domain_match: true,
              problem_relevant: true,
              relationship: "Studies automated cloud access controls (3).",
              reject_reason: null,
            },
            {
              index: 3,
              domain_match: true,
              problem_relevant: true,
              relationship: "Issue detailing CI IAM role assumption bug.",
              reject_reason: null,
            },
            {
              index: 4,
              domain_match: true,
              problem_relevant: true,
              relationship: "Practitioner thread about STS temporary roles.",
              reject_reason: null,
            },
            {
              index: 5,
              domain_match: true,
              problem_relevant: true,
              relationship: "Security SE Q&A on AssumeRole permissions.",
              reject_reason: null,
            },
          ],
          gap_verdict: "gap_found",
          gap_explanation: "Security practitioners report recurring IAM assumption bugs.",
          existing_solutions: "AWS IAM Access Analyzer",
          affected_users: "Cloud DevOps and security engineers",
        });
      }

      if (url.includes("api.openalex.org")) {
        return groqStyleJson({
          results: [
            {
              id: "https://openalex.org/W100",
              title: "Cross-Account IAM Security Controls",
              publication_date: "2026-01-15",
              doi: "https://doi.org/10.1000/iam100",
              abstract_inverted_index: { IAM: [0], role: [1], policies: [2], fail: [3] },
            },
            {
              id: "https://openalex.org/W101",
              title: "Least Privilege STS Auditing",
              publication_date: "2025-11-01",
              doi: "https://doi.org/10.1000/iam101",
              abstract_inverted_index: { STS: [0], audits: [1], uncover: [2], risk: [3] },
            },
            {
              id: "https://openalex.org/W102",
              title: "Automated Cloud Access Controls",
              publication_date: "2025-05-10",
              doi: "https://doi.org/10.1000/iam102",
              abstract_inverted_index: { Cloud: [0], roles: [1], drift: [2] },
            },
          ],
        });
      }

      if (url.includes("api.github.com")) {
        return groqStyleJson({
          items: [
            {
              html_url: "https://github.com/org/repo/issues/1",
              title: "Cross-account STS AssumeRole fails in CI runners",
              body: "Engineers see persistent AccessDenied errors during short-lived STS handoffs.",
              created_at: "2026-02-01T00:00:00Z",
              comments: 5,
              reactions: { total_count: 14 },
              state: "open",
            },
          ],
        });
      }

      if (url.includes("hn.algolia.com")) {
        // Overlapping objectID 8801 across story and comment searches must dedupe in HN adapter
        return groqStyleJson({
          hits: [
            {
              objectID: "8801",
              title: "Debugging cross-account AWS STS trust policies",
              story_text: "Our security team hit subtle external-id trust policy bugs across staging accounts.",
              points: 42,
              num_comments: 11,
              created_at: "2026-02-10T00:00:00Z",
            },
          ],
        });
      }

      if (url.includes("api.stackexchange.com")) {
        return groqStyleJson({
          items: [
            {
              question_id: 910,
              title: "How to restrict STS PassRole in CI pipelines?",
              body: "<p>Developers keep triggering privilege escalation warnings on temporary IAM tokens.</p>",
              link: "https://security.stackexchange.com/questions/910",
              score: 6,
              answer_count: 3,
              creation_date: 1769000000,
              tags: ["aws", "iam"],
            },
          ],
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    },
    async () => {
      const res = await analyzeProblemStatement(
        "Engineering teams misconfigure cross-account AWS IAM roles and temporary STS credentials in CI/CD pipelines."
      );

      assertDiagnosticsInvariants(res);
      assert.equal(res.status, "verified");
      assert.equal(res.gap_verdict, "gap_found");
      assert.ok(res.itch_score !== null && res.itch_score > 0);
      assert.equal(res.diagnostics.retrieval.sources_attempted, 4);
      assert.equal(res.diagnostics.retrieval.sources_succeeded, 4);
      assert.equal(res.diagnostics.retrieval.sources_failed, 0);

      // OpenAlex returned >=3 hits on Q1 -> Q2 omitted; GitHub single-query -> Q2 omitted;
      // HN & SE received deduplicated ["AWS IAM role", "STS credentials"] ("aws iam role" dropped)
      const openAlexAudit = res.sources_searched.find((s) => s.source_id === "openalex")!;
      assert.deepEqual(openAlexAudit.queries_executed, ["IAM role governance"]);
      const ghAudit = res.sources_searched.find((s) => s.source_id === "github_issues")!;
      assert.deepEqual(ghAudit.queries_executed, ["AWS IAM role"]);
      const hnAudit = res.sources_searched.find((s) => s.source_id === "hacker_news")!;
      assert.deepEqual(hnAudit.queries_executed, ["AWS IAM role", "STS credentials"]);
      // Verify HN objectID "8801" deduplicated across 4 story/comment requests into 1 raw candidate
      assert.equal(hnAudit.raw_count, 1);

      const caseDupCalls = dispatchedUrls.filter((u) => u.includes("aws+iam+role"));
      assert.equal(caseDupCalls.length, 0, "Case-insensitive duplicate query must not dispatch");
    }
  );
});

test("E2E B: Successful empty retrieval across all selected sources yields insufficient_evidence (not retrieval_failed)", async () => {
  let groqCallCount = 0;

  await withMockedPipelineEnv(
    (url, init) => {
      if (url.includes("api.groq.com")) {
        groqCallCount += 1;
        assert.ok(getBodyPrompt(init).includes("open-domain problem classifier"));
        return groqJsonResponse({
          domain: "fashion_retail",
          domain_label: "Fashion & Retail",
          subdomain: "apparel_sizing",
          secondary_domains: [],
          geographic_context: "global",
          confidence: "high",
          is_ambiguous: false,
          clarification_questions: [],
          reasoning: "Global e-commerce apparel sizing domain.",
          search_queries: {
            authoritative: ["apparel size chart", "garment fit standard"],
            user_experience: ["clothing sizing returns"],
          },
        });
      }
      if (url.includes("api.openalex.org")) {
        return groqStyleJson({ results: [] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    async () => {
      const res = await analyzeProblemStatement(
        "Online clothing retailers see high return rates from inconsistent garment sizing."
      );

      assertDiagnosticsInvariants(res);
      assert.equal(groqCallCount, 1, "Empty retrieval skips validation LLM call");
      assert.equal(res.status, "insufficient_evidence");
      assert.equal(res.itch_score, null);
      assert.equal(res.gap_verdict, "insufficient_evidence");
      assert.equal(res.diagnostics.retrieval.sources_attempted, 1);
      assert.equal(res.diagnostics.retrieval.sources_succeeded, 1);
      assert.equal(res.diagnostics.retrieval.sources_failed, 0);
      assert.equal(res.diagnostics.retrieval.total_raw_candidates, 0);
      assert.deepEqual(res.sources_searched[0].queries_executed, [
        "apparel size chart",
        "garment fit standard",
      ]);
    }
  );
});

test("E2E C, E & I: Partial source failure + partial query failure + capping/eligibility preserve diagnostics & block tech leak", async () => {
  await withMockedPipelineEnv(
    (url, init) => {
      if (url.includes("api.groq.com")) {
        const prompt = getBodyPrompt(init);
        if (prompt.includes("open-domain problem classifier")) {
          // Deliberately try to leak "technology" secondary domain for Agriculture India
          return groqJsonResponse({
            domain: "agriculture",
            domain_label: "Agriculture",
            subdomain: "irrigation",
            secondary_domains: ["technology"],
            geographic_context: "India",
            confidence: "high",
            is_ambiguous: false,
            clarification_questions: [],
            reasoning: "India smallholder rice irrigation advisories.",
            search_queries: {
              authoritative: ["salinity irrigation", "rice advisory"],
              user_experience: ["rice farmer advisory"],
            },
          });
        }
        return groqJsonResponse({
          evaluations: [
            {
              index: 0,
              domain_match: true,
              problem_relevant: true,
              relationship: "Studies soil salinity irrigation scheduling.",
              reject_reason: null,
            },
            {
              index: 1,
              domain_match: false,
              problem_relevant: false,
              relationship: "",
              reject_reason: "Unrelated marine biology study.",
            },
          ],
          // Deliberately attempt gap_found with 0 UX evidence to test deterministic override
          gap_verdict: "gap_found",
          gap_explanation: "Irrigation study discusses salinity measurement.",
          existing_solutions: "Manual soil kits",
          affected_users: "Rice farmers",
        });
      }

      if (url.includes("api.openalex.org")) {
        // Primary returns 2 works + 3rd-cap candidate test? Return 2 (<3) so fallback fires and fails!
        if (url.includes("salinity+irrigation")) {
          return groqStyleJson({
            results: [
              {
                id: "https://openalex.org/W201",
                title: "Rice Soil Salinity Scheduling",
                publication_date: "2025-07-01",
                doi: "https://doi.org/10.1000/r1",
                abstract_inverted_index: { Rice: [0], salinity: [1], scheduling: [2] },
              },
              {
                id: "https://openalex.org/W202",
                title: "Kelp Marine Salinity Survey",
                publication_date: "2025-08-01",
                doi: "https://doi.org/10.1000/r2",
                abstract_inverted_index: { Coastal: [0], kelp: [1], survey: [2] },
              },
            ],
          });
        }
        return new Response("throttled", {
          status: 429,
          statusText: "Too Many Requests",
        });
      }

      throw new Error(`Should not have dispatched tech URL for India agriculture: ${url}`);
    },
    async () => {
      const res = await analyzeProblemStatement(
        "Smallholder rice farmers in India suffer crop losses from delayed soil salinity testing and lack irrigation advisories."
      );

      assertDiagnosticsInvariants(res);
      // Secondary "technology" filtered out -> only OpenAlex dispatched (never GitHub/SO/HN)
      assert.deepEqual(res.classification.secondary_domains, []);
      assert.deepEqual(
        res.sources_searched.map((s) => s.source_id),
        ["openalex"]
      );
      assert.equal(res.status, "partial_evidence");
      assert.equal(res.gap_verdict, "insufficient_evidence");
      assert.equal(res.gap_exists, false);
      assert.equal(res.itch_score, null);
      assert.equal(res.diagnostics.retrieval.sources_succeeded, 1);
      assert.equal(res.diagnostics.retrieval.sources_failed, 0);
      assert.equal(res.diagnostics.validation.accepted_authoritative_count, 1);
      assert.equal(res.diagnostics.validation.rejected_count, 1);
      assert.deepEqual(res.sources_searched[0].queries_executed, [
        "salinity irrigation",
        "rice advisory",
      ]);
      assert.match(
        res.sources_searched[0].limitations,
        /\[Partial query failure: HTTP 429 Too Many Requests\]/
      );
    }
  );
});

test("E2E C & Validation Accounting: Sibling source failure + eval capping + metadata-only/query-echo rejection", async () => {
  await withMockedPipelineEnv(
    (url, init) => {
      if (url.includes("api.groq.com")) {
        const prompt = getBodyPrompt(init);
        if (prompt.includes("open-domain problem classifier")) {
          return groqJsonResponse({
            domain: "education",
            domain_label: "Education",
            subdomain: "assessment",
            secondary_domains: [],
            geographic_context: "global",
            confidence: "high",
            is_ambiguous: false,
            clarification_questions: [],
            reasoning: "University online grading rubric inconsistency.",
            search_queries: {
              authoritative: ["grading rubric"],
              user_experience: ["rubric grading delay"],
            },
          });
        }
        return groqJsonResponse({
          evaluations: [
            {
              index: 0,
              domain_match: true,
              problem_relevant: true,
              relationship: "Studies grading rubric reliability.",
              reject_reason: null,
            },
            {
              index: 1,
              domain_match: true,
              problem_relevant: true,
              relationship: "Higher ed assessment consistency paper.",
              reject_reason: null,
            },
            {
              index: 2,
              domain_match: true,
              problem_relevant: true,
              relationship: "Rubric calibration research.",
              reject_reason: null,
            },
          ],
          gap_verdict: "gap_found",
          gap_explanation: "ERIC papers confirm rubric grading variance.",
          existing_solutions: "Manual moderation",
          affected_users: "University instructors",
        });
      }

      if (url.includes("api.ies.ed.gov/eric")) {
        // Return 5 ERIC records -> 3 evaluated (cap=3 per source), 2 skipped_due_to_eval_cap
        return groqStyleJson({
          response: {
            docs: [1, 2, 3, 4, 5].map((n) => ({
              id: `ED100${n}`,
              title: `Rubric Reliability Study ${n}`,
              description: `Empirical study ${n} analyzing inconsistent grading rubrics across courses.`,
              publicationdateyear: 2025,
            })),
          },
        });
      }

      if (url.includes("api.openalex.org")) {
        return new Response("upstream down", {
          status: 503,
          statusText: "Service Unavailable",
        });
      }

      if (url.includes("api.stackexchange.com")) {
        // Metadata-only UX (empty body) -> rejected deterministically before LLM eval
        return groqStyleJson({
          items: [
            {
              question_id: 505,
              title: "Grading delay in large course",
              body: "",
              link: "https://academia.stackexchange.com/questions/505",
              score: 4,
              answer_count: 1,
              creation_date: 1760000000,
              tags: ["grading"],
            },
          ],
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    },
    async () => {
      const res = await analyzeProblemStatement(
        "University instructors struggle with inconsistent grading rubrics across large online courses."
      );

      assertDiagnosticsInvariants(res);
      // Selected: eric, openalex, se_academia
      assert.equal(res.diagnostics.retrieval.sources_attempted, 3);
      assert.equal(res.diagnostics.retrieval.sources_succeeded, 2); // eric + se_academia
      assert.equal(res.diagnostics.retrieval.sources_failed, 1); // openalex
      assert.equal(res.diagnostics.retrieval.total_raw_candidates, 6); // 5 eric + 1 se_academia
      assert.equal(res.diagnostics.validation.skipped_due_to_eval_cap, 2); // 2 capped from eric
      assert.equal(res.diagnostics.validation.rejected_count, 1); // metadata-only UX rejected
      assert.equal(res.diagnostics.validation.accepted_authoritative_count, 3);
      assert.equal(res.diagnostics.validation.accepted_user_experience_count, 0);
      assert.equal(res.status, "partial_evidence");
      assert.equal(res.gap_verdict, "insufficient_evidence");
      assert.equal(res.itch_score, null);
      assert.equal(res.diagnostics.retrieval.failures[0].source_id, "openalex");
    }
  );
});

test("E2E D: Total retrieval failure across all selected sources returns retrieval_failed with null score and no gap_found", async () => {
  await withMockedPipelineEnv(
    (url) => {
      if (url.includes("api.groq.com")) {
        return groqJsonResponse({
          domain: "finance",
          domain_label: "Finance",
          subdomain: "banking",
          secondary_domains: [],
          geographic_context: "US",
          confidence: "high",
          is_ambiguous: false,
          clarification_questions: [],
          reasoning: "US consumer checking account problem.",
          search_queries: {
            authoritative: ["checking fee rules", "overdraft rules"],
            user_experience: ["bank overdraft fee", "account freeze"],
          },
        });
      }
      if (url.includes("efts.sec.gov")) {
        return new Response("bad gateway", { status: 502, statusText: "Bad Gateway" });
      }
      if (url.includes("federalregister.gov")) {
        return new Response("<html>not json</html>", { status: 200 });
      }
      if (url.includes("consumerfinance.gov")) {
        return new Response("throttled", { status: 429, statusText: "Too Many Requests" });
      }
      if (url.includes("api.stackexchange.com")) {
        return groqStyleJson({
          error_id: 502,
          error_name: "throttle_violation",
          error_message: "IP throttled",
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    async () => {
      const res = await analyzeProblemStatement(
        "Consumers in the US face unexpected overdraft fees and sudden checking account freezes."
      );

      assertDiagnosticsInvariants(res);
      assert.equal(res.status, "retrieval_failed");
      assert.equal(res.itch_score, null);
      assert.equal(res.gap_verdict, "insufficient_evidence");
      assert.equal(res.gap_exists, false);
      assert.equal(res.diagnostics.retrieval.sources_attempted, 4);
      assert.equal(res.diagnostics.retrieval.sources_succeeded, 0);
      assert.equal(res.diagnostics.retrieval.sources_failed, 4);

      const sec = res.sources_searched.find((s) => s.source_id === "sec_edgar")!;
      const cfpb = res.sources_searched.find((s) => s.source_id === "cfpb_complaints")!;
      assert.deepEqual(sec.queries_executed, ["checking fee rules"]);
      assert.deepEqual(cfpb.queries_executed, ["bank overdraft fee", "account freeze"]);
    }
  );
});

function groqStyleJson(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
