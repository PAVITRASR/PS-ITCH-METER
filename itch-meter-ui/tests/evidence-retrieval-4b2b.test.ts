import assert from "node:assert/strict";
import test from "node:test";
import {
  deduplicateQueries,
  retrieveCandidatesFromSources,
} from "../lib/evidence/adapters";
import { executeHackerNews } from "../lib/evidence/adapters/hackerNews";
import { getSourceById } from "../lib/evidence/registry";
import type { DomainClassification } from "../lib/evidence/types";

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
    reasoning: "Test classification",
    search_queries: {
      authoritative: ["q1 auth", "q2 auth", "q3 auth"],
      user_experience: ["q1 ux", "q2 ux", "q3 ux"],
    },
    ...overrides,
  };
}

test("1 & 7. Single-query adapters dispatch only queries[0] and report only queries[0]", async () => {
  const sec = getSourceById("sec_edgar")!;
  const fed = getSourceById("federal_register")!;
  const pubmed = getSourceById("pubmed")!;
  const ct = getSourceById("clinical_trials")!;
  const eric = getSourceById("eric")!;
  const gh = getSourceById("github_issues")!;

  const calledUrls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    calledUrls.push(url);
    if (url.includes("efts.sec.gov")) {
      return new Response(JSON.stringify({ hits: { hits: [] } }), { status: 200 });
    }
    if (url.includes("federalregister.gov")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (url.includes("esearch.fcgi")) {
      return new Response(
        JSON.stringify({ esearchresult: { idlist: [] } }),
        { status: 200 }
      );
    }
    if (url.includes("clinicaltrials.gov")) {
      return new Response(JSON.stringify({ studies: [] }), { status: 200 });
    }
    if (url.includes("api.ies.ed.gov/eric")) {
      return new Response(JSON.stringify({ response: { docs: [] } }), {
        status: 200,
      });
    }
    if (url.includes("api.github.com")) {
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const cls = makeClassification();
    const res = await retrieveCandidatesFromSources(
      [sec, fed, pubmed, ct, eric, gh],
      cls
    );

    assert.equal(calledUrls.length, 6);
    for (const url of calledUrls) {
      assert.equal(url.includes("q2"), false, `Unexpected q2 dispatch: ${url}`);
      assert.equal(url.includes("q3"), false, `Unexpected q3 dispatch: ${url}`);
    }

    assert.deepEqual(res.auditEntries[0].queries_executed, ["q1 auth"]);
    assert.deepEqual(res.auditEntries[1].queries_executed, ["q1 auth"]);
    assert.deepEqual(res.auditEntries[2].queries_executed, ["q1 auth"]);
    assert.deepEqual(res.auditEntries[3].queries_executed, ["q1 auth"]);
    assert.deepEqual(res.auditEntries[4].queries_executed, ["q1 auth"]);
    assert.deepEqual(res.auditEntries[5].queries_executed, ["q1 ux"]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("2, 3, 4 & 13. CFPB, Stack Exchange, and Hacker News dispatch first two queries cleanly and handle empty responses", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const seMoney = getSourceById("se_money")!;
  const hn = getSourceById("hacker_news")!;

  const cfpbUrls: string[] = [];
  const seUrls: string[] = [];
  const hnUrls: string[] = [];

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("consumerfinance.gov")) {
      cfpbUrls.push(url);
      return new Response(JSON.stringify({ hits: { hits: [] } }), { status: 200 });
    }
    if (url.includes("api.stackexchange.com")) {
      seUrls.push(url);
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }
    if (url.includes("hn.algolia.com")) {
      hnUrls.push(url);
      return new Response(JSON.stringify({ hits: [] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const cls = makeClassification();
    const res = await retrieveCandidatesFromSources([cfpb, seMoney, hn], cls);

    assert.equal(cfpbUrls.length, 2);
    assert.equal(seUrls.length, 2);
    assert.equal(hnUrls.length, 4);

    assert.deepEqual(res.auditEntries[0].queries_executed, ["q1 ux", "q2 ux"]);
    assert.deepEqual(res.auditEntries[1].queries_executed, ["q1 ux", "q2 ux"]);
    assert.deepEqual(res.auditEntries[2].queries_executed, ["q1 ux", "q2 ux"]);

    for (const a of res.auditEntries) {
      assert.equal(a.error, undefined);
      assert.equal(a.raw_count, 0);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("5. OpenAlex reports fallback query ONLY when actually dispatched", async () => {
  const openAlex = getSourceById("openalex")!;
  const origFetch = globalThis.fetch;

  // Case A: Q1 returns 3 works -> Q2 never dispatched and omitted from telemetry
  let callsA = 0;
  globalThis.fetch = async () => {
    callsA += 1;
    return new Response(
      JSON.stringify({
        results: [1, 2, 3].map((n) => ({
          id: `https://openalex.org/W${n}`,
          title: `Paper ${n}`,
          publication_date: "2025-01-01",
          abstract_inverted_index: { Paper: [0], text: [1] },
        })),
      }),
      { status: 200 }
    );
  };

  try {
    const resA = await retrieveCandidatesFromSources(
      [openAlex],
      makeClassification()
    );
    assert.equal(callsA, 1);
    assert.deepEqual(resA.auditEntries[0].queries_executed, ["q1 auth"]);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Case B: Q1 returns 2 works (<3) -> Q2 dispatched and both reported
  let callsB = 0;
  globalThis.fetch = async (input) => {
    callsB += 1;
    const url = getUrl(input);
    const items = url.includes("q1")
      ? [
          { id: "https://openalex.org/W1", title: "P1", publication_date: "2025-01-01" },
          { id: "https://openalex.org/W2", title: "P2", publication_date: "2025-01-01" },
        ]
      : [{ id: "https://openalex.org/W3", title: "P3", publication_date: "2025-01-01" }];
    return new Response(JSON.stringify({ results: items }), { status: 200 });
  };

  try {
    const resB = await retrieveCandidatesFromSources(
      [openAlex],
      makeClassification()
    );
    assert.equal(callsB, 2);
    assert.deepEqual(resB.auditEntries[0].queries_executed, [
      "q1 auth",
      "q2 auth",
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("6. Failed dispatched query stays in executed_queries while unexecuted queries stay excluded", async () => {
  const sec = getSourceById("sec_edgar")!;
  const openAlex = getSourceById("openalex")!;
  const origFetch = globalThis.fetch;

  let calls = 0;
  globalThis.fetch = async (input) => {
    calls += 1;
    const url = getUrl(input);
    if (url.includes("efts.sec.gov")) {
      return new Response("err", { status: 500, statusText: "Internal Server Error" });
    }
    if (url.includes("q1")) {
      return new Response(
        JSON.stringify({
          results: [{ id: "https://openalex.org/W1", title: "Paper 1" }],
        }),
        { status: 200 }
      );
    }
    return new Response("throttled", {
      status: 429,
      statusText: "Too Many Requests",
    });
  };

  try {
    const res = await retrieveCandidatesFromSources(
      [sec, openAlex],
      makeClassification()
    );
    assert.equal(calls, 3); // 1 for sec (q1 failed), 2 for openAlex (q1 ok + q2 failed)
    assert.deepEqual(res.auditEntries[0].queries_executed, ["q1 auth"]);
    assert.ok(res.auditEntries[0].error);

    assert.deepEqual(res.auditEntries[1].queries_executed, [
      "q1 auth",
      "q2 auth",
    ]);
    assert.equal(res.auditEntries[1].error, undefined);
    assert.match(res.auditEntries[1].limitations, /Partial query failure: HTTP 429/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("8 & 9. Query deduplication handles case duplicates and fallback unions without mutating classifier output", async () => {
  assert.deepEqual(
    deduplicateQueries(["Banking Fee", "banking fee", "  BANKING FEE ", "Wire Delay"]),
    ["Banking Fee", "Wire Delay"]
  );

  const cfpb = getSourceById("cfpb_complaints")!;
  const origFetch = globalThis.fetch;
  const seenParams: string[] = [];
  globalThis.fetch = async (input) => {
    const u = new URL(getUrl(input));
    seenParams.push(u.searchParams.get("search_term") ?? "");
    return new Response(JSON.stringify({ hits: { hits: [] } }), { status: 200 });
  };

  try {
    const cls = makeClassification({
      search_queries: {
        authoritative: ["EV charger", "charging billing"],
        user_experience: [],
      },
    });
    // Fallback union check with overlapping case-insensitive query
    const clsOverlap = makeClassification({
      search_queries: {
        authoritative: ["Bank Fee", "Deposit Hold"],
        user_experience: ["bank fee", "BANK FEE"],
      },
    });
    const originalUxSnapshot = [...clsOverlap.search_queries.user_experience];

    const res1 = await retrieveCandidatesFromSources([cfpb], clsOverlap);
    assert.deepEqual(seenParams, ["bank fee"]);
    assert.deepEqual(res1.auditEntries[0].queries_executed, ["bank fee"]);
    assert.deepEqual(clsOverlap.search_queries.user_experience, originalUxSnapshot);

    seenParams.length = 0;
    const res2 = await retrieveCandidatesFromSources([cfpb], cls);
    assert.deepEqual(seenParams, ["EV charger", "charging billing"]);
    assert.deepEqual(res2.auditEntries[0].queries_executed, [
      "EV charger",
      "charging billing",
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("10. CFPB deduplicates by complaint ID without merging distinct complaints", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    const hits = url.includes("q1")
      ? [
          {
            _id: "c1",
            _source: {
              complaint_id: "CMP-100",
              product: "Checking account",
              issue: "Unexpected fees",
              company: "Bank A",
              date_received: "2026-01-01",
            },
          },
          {
            _id: "c2",
            _source: {
              complaint_id: "CMP-200",
              product: "Checking account",
              issue: "Unexpected fees",
              company: "Bank A",
              date_received: "2026-01-02",
            },
          },
        ]
      : [
          {
            _id: "c1-dup",
            _source: {
              complaint_id: "CMP-100",
              product: "Checking account",
              issue: "Unexpected fees (second query)",
              company: "Bank A",
              date_received: "2026-01-01",
            },
          },
        ];
    return new Response(JSON.stringify({ hits: { hits } }), { status: 200 });
  };

  try {
    const res = await retrieveCandidatesFromSources([cfpb], makeClassification());
    assert.equal(res.candidates.length, 2);
    assert.equal(res.auditEntries[0].raw_count, 2);
    assert.match(res.candidates[0].url, /\/CMP-100$/);
    assert.match(res.candidates[0].title, /Unexpected fees$/);
    assert.match(res.candidates[1].url, /\/CMP-200$/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("11. Stack Exchange deduplicates by question_id without merging distinct questions", async () => {
  const seMoney = getSourceById("se_money")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    const items = url.includes("q1")
      ? [
          {
            question_id: 701,
            title: "Wire fees on business accounts",
            body: "<p>First version body text</p>",
            link: "https://money.stackexchange.com/questions/701",
            score: 5,
            answer_count: 1,
            creation_date: 1760000000,
          },
          {
            question_id: 702,
            title: "Wire fees on business accounts",
            body: "<p>Second distinct question body</p>",
            link: "https://money.stackexchange.com/questions/702",
            score: 3,
            answer_count: 0,
            creation_date: 1760000100,
          },
        ]
      : [
          {
            question_id: 701,
            title: "Wire fees duplicate",
            body: "<p>Duplicate copy should be ignored</p>",
            link: "https://money.stackexchange.com/questions/701",
            score: 5,
            answer_count: 1,
            creation_date: 1760000000,
          },
        ];
    return new Response(JSON.stringify({ items }), { status: 200 });
  };

  try {
    const res = await retrieveCandidatesFromSources(
      [seMoney],
      makeClassification()
    );
    assert.equal(res.candidates.length, 2);
    assert.equal(res.auditEntries[0].raw_count, 2);
    assert.equal(res.candidates[0].title, "Wire fees on business accounts");
    assert.equal(res.candidates[1].url, "https://money.stackexchange.com/questions/702");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("12. Hacker News partial story/comment task failures are visible in adapter result and audit limitations", async () => {
  const hn = getSourceById("hacker_news")!;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = getUrl(input);
    if (url.includes("tags=story")) {
      return new Response(
        JSON.stringify({
          hits: [
            {
              objectID: "9001",
              title: "Merchant banking settlement complaint thread",
              story_text: "We waited five days for settlement reconciliation.",
              points: 20,
              num_comments: 4,
              created_at: "2026-02-01T00:00:00Z",
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response("upstream timeout", {
      status: 503,
      statusText: "Service Unavailable",
    });
  };

  try {
    const direct = await executeHackerNews(hn, ["settlement delay"]);
    assert.equal(direct.candidates.length, 1);
    assert.deepEqual(direct.executed_queries, ["settlement delay"]);
    assert.deepEqual(direct.partial_errors, ["HTTP 503 Service Unavailable"]);

    const retrieved = await retrieveCandidatesFromSources(
      [hn],
      makeClassification({
        search_queries: { authoritative: [], user_experience: ["settlement delay"] },
      })
    );
    assert.equal(retrieved.candidates.length, 1);
    assert.equal(retrieved.auditEntries[0].error, undefined);
    assert.deepEqual(retrieved.auditEntries[0].queries_executed, ["settlement delay"]);
    assert.match(
      retrieved.auditEntries[0].limitations,
      /\[Partial query failure: HTTP 503 Service Unavailable\]/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
