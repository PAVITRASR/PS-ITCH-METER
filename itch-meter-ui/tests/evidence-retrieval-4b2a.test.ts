import assert from "node:assert/strict";
import test from "node:test";
import { retrieveCandidatesFromSources } from "../lib/evidence/adapters";
import { searchCfpbComplaints } from "../lib/evidence/adapters/cfpb";
import {
  fetchJsonWithTimeout,
  getPartialFailures,
} from "../lib/evidence/adapters/http";
import { searchOpenAlex } from "../lib/evidence/adapters/openAlex";
import { searchStackExchange } from "../lib/evidence/adapters/stackExchange";
import {
  analyzeProblemStatement,
  sanitizeErrorReason,
} from "../lib/evidence/analyzer";
import { getSourceById } from "../lib/evidence/registry";
import type { DomainClassification, ValidatedEvidence } from "../lib/evidence/types";

function getUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeClassification(
  overrides?: Partial<DomainClassification>
): DomainClassification {
  return {
    domain: "finance",
    domain_label: "Finance",
    subdomain: "banking",
    secondary_domains: [],
    geographic_context: "US",
    confidence: "high",
    is_ambiguous: false,
    clarification_questions: [],
    reasoning: "US banking and merchant payment test classification.",
    search_queries: {
      authoritative: ["banking fee rules", "merchant payment"],
      user_experience: ["hidden bank fees", "settlement delay"],
    },
    ...overrides,
  };
}

test("1. CFPB: all dispatched queries fail with HTTP 429 -> source failure", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("rate limited", { status: 429, statusText: "Too Many Requests" });

  try {
    await assert.rejects(
      () => searchCfpbComplaints(cfpb, ["hidden bank fees", "settlement delay"]),
      /429/
    );

    const analysis = await analyzeProblemStatement(
      "Bank account fee problem in the US.",
      {
        classify: async () => makeClassification(),
        selectSources: () => ({
          sources: [cfpb],
          coverage: {
            authoritative_coverage: "none",
            user_experience_coverage: "domain_specific",
            available_authoritative_sources: [],
            available_user_experience_sources: [
              {
                id: cfpb.id,
                name: cfpb.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            selected_sources: [
              {
                id: cfpb.id,
                name: cfpb.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            secondary_domain_coverage: {
              covered_domains: [],
              authoritative_sources: [],
              user_experience_sources: [],
            },
            cross_domain_fallback_used: false,
            domain_specific_sources: [cfpb.id],
            fallback_sources: [],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
      }
    );

    assert.equal(analysis.status, "retrieval_failed");
    assert.equal(analysis.gap_verdict, "insufficient_evidence");
    assert.equal(analysis.itch_score, null);
    assert.equal(analysis.diagnostics.retrieval.sources_attempted, 1);
    assert.equal(analysis.diagnostics.retrieval.sources_succeeded, 0);
    assert.equal(analysis.diagnostics.retrieval.sources_failed, 1);
    assert.match(analysis.diagnostics.retrieval.failures[0].reason, /429/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("2. CFPB: one query succeeds and another fails -> results preserved and partial failure visible", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("hidden+bank+fees")) {
      return new Response(
        JSON.stringify({
          hits: {
            hits: [
              {
                _id: "c1",
                _source: {
                  complaint_id: "C1001",
                  product: "Checking account",
                  issue: "Unexpected fees",
                  company: "Example Bank",
                  date_received: "2026-01-10",
                },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("upstream error", {
      status: 500,
      statusText: "Internal Server Error",
    });
  };

  try {
    const direct = await searchCfpbComplaints(cfpb, [
      "hidden bank fees",
      "settlement delay",
    ]);
    assert.equal(direct.length, 1);
    assert.equal(direct[0].source_id, "cfpb_complaints");
    assert.equal(getPartialFailures(direct).length, 1);
    assert.match(getPartialFailures(direct)[0], /500/);

    const retrieved = await retrieveCandidatesFromSources(
      [cfpb],
      makeClassification()
    );
    assert.equal(retrieved.candidates.length, 1);
    assert.equal(retrieved.auditEntries[0].raw_count, 1);
    assert.equal(retrieved.auditEntries[0].error, undefined);
    assert.match(
      retrieved.auditEntries[0].limitations,
      /Partial query failure: HTTP 500/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("3. Stack Exchange: all queries fail -> source failure", async () => {
  const seMoney = getSourceById("se_money")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("service unavailable", {
      status: 503,
      statusText: "Service Unavailable",
    });

  try {
    await assert.rejects(
      () => searchStackExchange(seMoney, "money", ["bank fee", "settlement"]),
      /503/
    );

    const retrieved = await retrieveCandidatesFromSources(
      [seMoney],
      makeClassification()
    );
    assert.equal(retrieved.candidates.length, 0);
    assert.equal(retrieved.auditEntries[0].raw_count, 0);
    assert.ok(retrieved.auditEntries[0].error);
    assert.match(retrieved.auditEntries[0].error!, /503/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("4. Stack Exchange: HTTP 200 with error_id and error_message -> failure, not zero results", async () => {
  const seMoney = getSourceById("se_money")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        error_id: 502,
        error_name: "throttle_violation",
        error_message: "too many requests from this IP",
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  try {
    await assert.rejects(
      () => searchStackExchange(seMoney, "money", ["bank fee", "settlement"]),
      /throttle_violation/
    );

    const retrieved = await retrieveCandidatesFromSources(
      [seMoney],
      makeClassification()
    );
    assert.equal(retrieved.candidates.length, 0);
    assert.ok(retrieved.auditEntries[0].error);
    assert.match(retrieved.auditEntries[0].error!, /throttle_violation/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("5. Stack Exchange: one query succeeds and another fails -> results preserved and partial failure visible", async () => {
  const seMoney = getSourceById("se_money")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("q=hidden+bank+fees")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              question_id: 551,
              title: "Why do merchant wire fees differ across banks?",
              body: "<p>Our business keeps getting surprise intermediary wire deductions.</p>",
              link: "https://money.stackexchange.com/questions/551",
              score: 7,
              answer_count: 2,
              creation_date: 1760000000,
              tags: ["banking"],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({
        error_id: 502,
        error_name: "throttle_violation",
        error_message: "second query throttled",
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  try {
    const direct = await searchStackExchange(seMoney, "money", [
      "hidden bank fees",
      "settlement delay",
    ]);
    assert.equal(direct.length, 1);
    assert.equal(direct[0].excerpt_kind, "source_body");
    assert.equal(getPartialFailures(direct).length, 1);
    assert.match(getPartialFailures(direct)[0], /throttle_violation/);

    const retrieved = await retrieveCandidatesFromSources(
      [seMoney],
      makeClassification()
    );
    assert.equal(retrieved.candidates.length, 1);
    assert.equal(retrieved.auditEntries[0].raw_count, 1);
    assert.equal(retrieved.auditEntries[0].error, undefined);
    assert.match(
      retrieved.auditEntries[0].limitations,
      /Partial query failure: Stack Exchange API error \(throttle_violation\)/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("6. OpenAlex: first query succeeds (<3 hits) and fallback fails -> first-query results preserved", async () => {
  const openAlex = getSourceById("openalex")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("banking+fee+rules")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "https://openalex.org/W1",
              title: "Merchant Payment Transparency Study",
              publication_date: "2025-03-10",
              doi: "https://doi.org/10.1000/test1",
              abstract_inverted_index: { Merchant: [0], fees: [1], vary: [2] },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("throttled", {
      status: 429,
      statusText: "Too Many Requests",
    });
  };

  try {
    const direct = await searchOpenAlex(openAlex, [
      "banking fee rules",
      "merchant payment",
    ]);
    assert.equal(direct.length, 1);
    assert.equal(direct[0].title, "Merchant Payment Transparency Study");
    assert.equal(getPartialFailures(direct).length, 1);
    assert.match(getPartialFailures(direct)[0], /429/);

    const retrieved = await retrieveCandidatesFromSources(
      [openAlex],
      makeClassification()
    );
    assert.equal(retrieved.candidates.length, 1);
    assert.equal(retrieved.auditEntries[0].raw_count, 1);
    assert.equal(retrieved.auditEntries[0].error, undefined);
    assert.match(
      retrieved.auditEntries[0].limitations,
      /Partial query failure: HTTP 429/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("7. OpenAlex: primary query fails -> total source failure", async () => {
  const openAlex = getSourceById("openalex")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("bad gateway", { status: 502, statusText: "Bad Gateway" });

  try {
    await assert.rejects(
      () => searchOpenAlex(openAlex, ["banking fee rules", "merchant payment"]),
      /502/
    );

    const retrieved = await retrieveCandidatesFromSources(
      [openAlex],
      makeClassification()
    );
    assert.equal(retrieved.candidates.length, 0);
    assert.ok(retrieved.auditEntries[0].error);
    assert.match(retrieved.auditEntries[0].error!, /502/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("8. Malformed JSON -> failure, not empty success", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const openAlex = getSourceById("openalex")!;
  const seMoney = getSourceById("se_money")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("<html>not json</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });

  try {
    await assert.rejects(() => searchCfpbComplaints(cfpb, ["bank fee"]));
    await assert.rejects(() => searchOpenAlex(openAlex, ["bank fee"]));
    await assert.rejects(() => searchStackExchange(seMoney, "money", ["bank fee"]));

    const retrieved = await retrieveCandidatesFromSources(
      [openAlex, cfpb, seMoney],
      makeClassification()
    );
    assert.equal(retrieved.candidates.length, 0);
    assert.equal(retrieved.auditEntries.length, 3);
    for (const entry of retrieved.auditEntries) {
      assert.ok(entry.error, `Expected JSON parse failure error for ${entry.source_id}`);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("9. Timeout / AbortError -> failure with meaningful timeout diagnostics", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("The operation was aborted");
        err.name = "AbortError";
        reject(err);
      });
    });

  try {
    await assert.rejects(
      () => fetchJsonWithTimeout("https://example.test/api", { timeoutMs: 25 }),
      /Request timed out after 25ms/
    );

    assert.equal(
      sanitizeErrorReason("AbortError: The operation was aborted"),
      "Request timed out (15000ms configured timeout)"
    );
    assert.equal(
      sanitizeErrorReason("Request timed out after 25ms"),
      "Request timed out after 25ms"
    );

    const openAlex = getSourceById("openalex")!;
    globalThis.fetch = async () => {
      const err = new Error("This operation was aborted");
      err.name = "AbortError";
      throw err;
    };

    const res = await analyzeProblemStatement(
      "US banking fee tracking problem across accounts.",
      {
        classify: async () => makeClassification(),
        selectSources: () => ({
          sources: [openAlex],
          coverage: {
            authoritative_coverage: "cross_domain_fallback",
            user_experience_coverage: "none",
            available_authoritative_sources: [
              {
                id: openAlex.id,
                name: openAlex.name,
                category: "authoritative",
                scope: "cross_domain_fallback",
              },
            ],
            available_user_experience_sources: [],
            selected_sources: [
              {
                id: openAlex.id,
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
            fallback_sources: [openAlex.id],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
      }
    );

    assert.equal(res.status, "retrieval_failed");
    assert.equal(res.gap_verdict, "insufficient_evidence");
    assert.match(
      res.diagnostics.retrieval.failures[0].reason,
      /Request timed out/i
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("10. One adapter fails while another succeeds -> sibling results preserved & failed source disclosed", async () => {
  const openAlex = getSourceById("openalex")!;
  const seMoney = getSourceById("se_money")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("api.openalex.org")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "https://openalex.org/W42",
              title: "US Merchant Fee Disclosure Analysis",
              publication_date: "2025-06-01",
              doi: "https://doi.org/10.1000/w42",
              abstract_inverted_index: { Merchant: [0], disclosure: [1], rules: [2] },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("throttled", {
      status: 429,
      statusText: "Too Many Requests",
    });
  };

  try {
    const res = await analyzeProblemStatement(
      "US merchant banking fee transparency problem.",
      {
        classify: async () => makeClassification(),
        selectSources: () => ({
          sources: [openAlex, seMoney],
          coverage: {
            authoritative_coverage: "cross_domain_fallback",
            user_experience_coverage: "domain_specific",
            available_authoritative_sources: [
              {
                id: openAlex.id,
                name: openAlex.name,
                category: "authoritative",
                scope: "cross_domain_fallback",
              },
            ],
            available_user_experience_sources: [
              {
                id: seMoney.id,
                name: seMoney.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            selected_sources: [
              {
                id: openAlex.id,
                name: openAlex.name,
                category: "authoritative",
                scope: "cross_domain_fallback",
              },
              {
                id: seMoney.id,
                name: seMoney.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            secondary_domain_coverage: {
              covered_domains: [],
              authoritative_sources: [],
              user_experience_sources: [],
            },
            cross_domain_fallback_used: true,
            domain_specific_sources: [seMoney.id],
            fallback_sources: [openAlex.id],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
        validateAndSynthesize: async (
          _st,
          _cls,
          candidates,
          auditEntries,
          priorRejected
        ) => {
          assert.equal(candidates.length, 1);
          const acceptedAuth: ValidatedEvidence = {
            ...candidates[0],
            relationship: "Examines merchant fee disclosures.",
          };
          const updatedAudit = auditEntries.map((a) =>
            a.source_id === "openalex" ? { ...a, accepted_count: 1 } : a
          );
          return {
            accepted: [acceptedAuth],
            rejected: priorRejected,
            auditEntries: updatedAudit,
            gapVerdict: "gap_found",
            gapExplanation: "Authoritative disclosure paper only.",
            existingSolutions: "unknown",
            affectedUsers: "insufficient evidence",
          };
        },
      }
    );

    assert.equal(res.diagnostics.retrieval.sources_attempted, 2);
    assert.equal(res.diagnostics.retrieval.sources_succeeded, 1);
    assert.equal(res.diagnostics.retrieval.sources_failed, 1);
    assert.equal(res.diagnostics.retrieval.failures[0].source_id, "se_money");
    assert.match(res.diagnostics.retrieval.failures[0].reason, /429/);
    assert.equal(res.authoritative_evidence.length, 1);
    assert.equal(res.user_experience_evidence.length, 0);
    assert.equal(res.status, "partial_evidence");
    assert.equal(res.gap_verdict, "insufficient_evidence");
    assert.equal(res.itch_score, null);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("11. CFPB: Q1 valid 0 hits + Q2 HTTP 429 -> empty success with 1 visible partial failure", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("hidden+bank+fees")) {
      return new Response(JSON.stringify({ hits: { hits: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("rate limited", {
      status: 429,
      statusText: "Too Many Requests",
    });
  };

  try {
    const direct = await searchCfpbComplaints(cfpb, [
      "hidden bank fees",
      "settlement delay",
    ]);
    assert.equal(direct.length, 0);
    assert.deepEqual(getPartialFailures(direct), ["HTTP 429 Too Many Requests"]);
    // Confirm metadata lives on the exact returned array instance
    assert.deepEqual(getPartialFailures([...direct]), []);

    const analysis = await analyzeProblemStatement(
      "Bank fee inquiry with sparse results.",
      {
        classify: async () => makeClassification(),
        selectSources: () => ({
          sources: [cfpb],
          coverage: {
            authoritative_coverage: "none",
            user_experience_coverage: "domain_specific",
            available_authoritative_sources: [],
            available_user_experience_sources: [
              {
                id: cfpb.id,
                name: cfpb.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            selected_sources: [
              {
                id: cfpb.id,
                name: cfpb.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            secondary_domain_coverage: {
              covered_domains: [],
              authoritative_sources: [],
              user_experience_sources: [],
            },
            cross_domain_fallback_used: false,
            domain_specific_sources: [cfpb.id],
            fallback_sources: [],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
      }
    );

    assert.equal(analysis.status, "insufficient_evidence");
    assert.equal(analysis.diagnostics.retrieval.sources_attempted, 1);
    assert.equal(analysis.diagnostics.retrieval.sources_succeeded, 1);
    assert.equal(analysis.diagnostics.retrieval.sources_failed, 0);
    assert.equal(analysis.diagnostics.retrieval.failures.length, 0);
    assert.equal(analysis.sources_searched.length, 1);
    assert.match(
      analysis.sources_searched[0].limitations,
      /\[Partial query failure: HTTP 429 Too Many Requests\]/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("12. Stack Exchange: Q1 valid empty items[] + Q2 HTTP 503 -> empty success with 1 visible partial failure", async () => {
  const seMoney = getSourceById("se_money")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("q=hidden+bank+fees")) {
      return new Response(JSON.stringify({ items: [], has_more: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("service unavailable", {
      status: 503,
      statusText: "Service Unavailable",
    });
  };

  try {
    const direct = await searchStackExchange(seMoney, "money", [
      "hidden bank fees",
      "settlement delay",
    ]);
    assert.equal(direct.length, 0);
    assert.deepEqual(getPartialFailures(direct), ["HTTP 503 Service Unavailable"]);

    const analysis = await analyzeProblemStatement(
      "Bank fee inquiry on Stack Exchange.",
      {
        classify: async () => makeClassification(),
        selectSources: () => ({
          sources: [seMoney],
          coverage: {
            authoritative_coverage: "none",
            user_experience_coverage: "domain_specific",
            available_authoritative_sources: [],
            available_user_experience_sources: [
              {
                id: seMoney.id,
                name: seMoney.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            selected_sources: [
              {
                id: seMoney.id,
                name: seMoney.name,
                category: "user_experience",
                scope: "domain_specific",
              },
            ],
            secondary_domain_coverage: {
              covered_domains: [],
              authoritative_sources: [],
              user_experience_sources: [],
            },
            cross_domain_fallback_used: false,
            domain_specific_sources: [seMoney.id],
            fallback_sources: [],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
      }
    );

    assert.equal(analysis.status, "insufficient_evidence");
    assert.equal(analysis.diagnostics.retrieval.sources_attempted, 1);
    assert.equal(analysis.diagnostics.retrieval.sources_succeeded, 1);
    assert.equal(analysis.diagnostics.retrieval.sources_failed, 0);
    assert.equal(analysis.diagnostics.retrieval.failures.length, 0);
    assert.equal(analysis.sources_searched.length, 1);
    assert.match(
      analysis.sources_searched[0].limitations,
      /\[Partial query failure: HTTP 503 Service Unavailable\]/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
