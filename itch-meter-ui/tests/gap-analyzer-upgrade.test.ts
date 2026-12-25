import assert from "node:assert/strict";
import test from "node:test";
import { retrieveCandidatesFromSources } from "../lib/evidence/adapters";
import {
  compactGitHubRepoQuery,
  executeGitHubRepos,
} from "../lib/evidence/adapters/githubRepos";
import {
  compactHackerNewsQuery,
  executeHackerNews,
} from "../lib/evidence/adapters/hackerNews";
import {
  buildPass2ComplaintQueries,
  buildTargetedWebUxQueries,
  enrichThinCandidatesWithJinaReader,
  executeWebSearch,
  fetchJinaReaderExcerpt,
  isCommunityOrReviewUrl,
} from "../lib/evidence/adapters/webSearch";
import {
  buildOpenAlexUrl,
  executeOpenAlex,
} from "../lib/evidence/adapters/openAlex";
import {
  DEFAULT_GROQ_RETRY_WAIT_MS,
  FALLBACK_GROQ_MODEL,
  MAX_GROQ_RETRY_WAIT_MS,
  PRIMARY_GROQ_MODEL,
  callGroqJson,
  getGroqFallbackNote,
  parseGroqRetryAfterMs,
} from "../lib/evidence/groqClient";
import { analyzeProblemStatement } from "../lib/evidence/analyzer";
import {
  ensureReviewForumComplaintQuery,
  sanitizeExpansionQueries,
} from "../lib/evidence/classifier";
import { getSourceById } from "../lib/evidence/registry";
import { selectSourcesWithCoverage } from "../lib/evidence/selector";
import type {
  DomainClassification,
  RawCandidate,
  SearchAuditEntry,
} from "../lib/evidence/types";
import {
  AUTH_BASE_QUOTA,
  AUTHORITATIVE_ONLY_DISCLAIMER,
  GITHUB_REPOS_CAP_WITH_WEB,
  GLOBAL_EVAL_CAP,
  UX_BASE_QUOTA,
  WEB_SEARCH_EVAL_CAP,
  filterValidExistingSolutionItems,
  groundGapExplanation,
  hasMetadataOnlyPopulationMismatch,
  isBugOrIssueReportTitle,
  isDisallowedExistingSolutionUrl,
  prevalidateCandidates,
  resolveExistingSolutionsSummary,
  sanitizeGapExplanation,
  selectBalancedEvalCandidates,
  stripInternalCandidateIndices,
  validateAndSynthesizeEvidence,
} from "../lib/evidence/validator";

function getUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeClassification(
  overrides: Partial<DomainClassification> = {}
): DomainClassification {
  return {
    domain: "technology",
    domain_label: "Technology",
    subdomain: "developer_tools",
    secondary_domains: [],
    geographic_context: "global",
    confidence: "high",
    is_ambiguous: false,
    clarification_questions: [],
    reasoning: "Developer CI/CD caching workflow friction.",
    search_queries: {
      authoritative: ["monorepo build caching", "ci build optimization"],
      user_experience: ["monorepo caching slow", "build cache debugging"],
      direct: ["open source monorepo build cache tool"],
      adjacent: ["ci pipeline artifact caching workaround"],
      complaints: ["monorepo build tool frustrating alternative"],
    },
    ...overrides,
  };
}

test("1. sanitizeExpansionQueries preserves verbs, tool words, and complaint phrasing", () => {
  const result = sanitizeExpansionQueries([
    "Please find open source receipt OCR alternative",
    "spreadsheet invoice workaround frustrating",
    "  Spreadsheet Invoice Workaround Frustrating  ",
    "broken payment webhook platform complaints",
    "fourth query should be capped",
  ]);

  assert.deepEqual(result, [
    "find open source receipt OCR alternative",
    "spreadsheet invoice workaround frustrating",
    "broken payment webhook platform complaints",
  ]);
});

test("2. retrieveCandidatesFromSources routes direct, adjacent, and complaints buckets accurately", async () => {
  const webSearch = getSourceById("web_search")!;
  const ghRepos = getSourceById("github_repos")!;
  const hn = getSourceById("hacker_news")!;
  const openAlex = getSourceById("openalex")!;

  const origFetch = globalThis.fetch;
  const origExa = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = "test-exa-key";

  const seenUrls: string[] = [];
  const exaBodies: string[] = [];

  globalThis.fetch = async (input, init) => {
    const url = getUrl(input);
    seenUrls.push(url);
    if (url.includes("api.exa.ai/search")) {
      if (typeof init?.body === "string") exaBodies.push(init.body);
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (url.includes("api.github.com/search/repositories")) {
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }
    if (url.includes("hn.algolia.com")) {
      return new Response(JSON.stringify({ hits: [] }), { status: 200 });
    }
    if (url.includes("api.openalex.org")) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const cls = makeClassification();
    const res = await retrieveCandidatesFromSources(
      [webSearch, ghRepos, hn, openAlex],
      cls
    );

    const webAudit = res.auditEntries.find((a) => a.source_id === "web_search")!;
    assert.deepEqual(webAudit.queries_executed, [
      "open source monorepo build cache tool",
      "ci pipeline artifact caching workaround",
      "monorepo build tool frustrating alternative",
    ]);
    assert.equal(exaBodies.length, 3);

    const repoAudit = res.auditEntries.find((a) => a.source_id === "github_repos")!;
    assert.deepEqual(repoAudit.queries_executed, [
      "monorepo build cache",
      "ci pipeline artifact",
    ]);

    const hnAudit = res.auditEntries.find((a) => a.source_id === "hacker_news")!;
    assert.deepEqual(hnAudit.queries_executed, [
      "monorepo build",
      "monorepo caching slow",
    ]);

    const oaAudit = res.auditEntries.find((a) => a.source_id === "openalex")!;
    assert.deepEqual(oaAudit.queries_executed, [
      "monorepo build caching",
      "ci build optimization",
    ]);
  } finally {
    globalThis.fetch = origFetch;
    if (origExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origExa;
  }
});

test("3. webSearch gracefully skips when neither EXA_API_KEY nor TAVILY_API_KEY is set", async () => {
  const webSearch = getSourceById("web_search")!;
  const origExa = process.env.EXA_API_KEY;
  const origTavily = process.env.TAVILY_API_KEY;
  const origFetch = globalThis.fetch;
  delete process.env.EXA_API_KEY;
  delete process.env.TAVILY_API_KEY;

  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("Should not fetch without keys");
  };

  try {
    const result = await executeWebSearch(webSearch, ["expense OCR software"]);
    assert.equal(fetchCalled, false);
    assert.deepEqual(result.candidates, []);
    assert.deepEqual(result.executed_queries, []);
    assert.equal(result.partial_errors.length, 1);
    assert.match(result.partial_errors[0], /EXA_API_KEY.*TAVILY_API_KEY/);

    // Verify selector also skips web_search gracefully when unconfigured
    const sel = selectSourcesWithCoverage(
      makeClassification({
        domain: "fashion_retail",
        domain_label: "Fashion & Retail",
      })
    );
    assert.equal(
      sel.sources.some((s) => s.id === "web_search"),
      false
    );
  } finally {
    globalThis.fetch = origFetch;
    if (origExa !== undefined) process.env.EXA_API_KEY = origExa;
    if (origTavily !== undefined) process.env.TAVILY_API_KEY = origTavily;
  }
});

test("4. webSearch supports Exa & Tavily provenance and never inflates UX score", async () => {
  const webSearch = getSourceById("web_search")!;
  const origExa = process.env.EXA_API_KEY;
  const origTavily = process.env.TAVILY_API_KEY;
  const origFetch = globalThis.fetch;

  // Case A: Tavily with real content + empty-snippet item
  delete process.env.EXA_API_KEY;
  process.env.TAVILY_API_KEY = "tvly-test-key";
  globalThis.fetch = async (input, init) => {
    const url = getUrl(input);
    assert.equal(url, "https://api.tavily.com/search");
    const parsedBody = JSON.parse(String(init?.body)) as {
      search_depth?: string;
      api_key?: string;
    };
    assert.equal(parsedBody.search_depth, "basic");
    assert.equal(parsedBody.api_key, "tvly-test-key");
    return new Response(
      JSON.stringify({
        results: [
          {
            url: "https://turborepo.org/",
            title: "Turborepo — High-performance monorepo build system",
            content: "Remote caching and incremental task execution for JavaScript and TypeScript monorepos.",
            published_date: "2026-02-10",
          },
          {
            url: "https://empty-snippet.example.com",
            title: "Empty Snippet Tool",
            content: "",
          },
        ],
      }),
      { status: 200 }
    );
  };

  try {
    const res = await executeWebSearch(webSearch, ["monorepo build cache tool"]);
    assert.equal(res.candidates.length, 2);
    assert.equal(res.candidates[0].evidence_category, "authoritative");
    assert.equal(res.candidates[0].excerpt_kind, "source_body");
    assert.equal(res.candidates[1].excerpt_kind, "metadata_only");

    // Verify commercial product pages alone do NOT inflate UX count or UX Itch Score
    const cls = makeClassification({
      domain: "fashion_retail",
      domain_label: "Fashion & Retail",
    });
    const audit: SearchAuditEntry[] = [
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        evidence_category: webSearch.evidence_category,
        queries_executed: res.executed_queries,
        raw_count: 1,
        accepted_count: 0,
        rejected_count: 0,
        limitations: webSearch.technical_limitations,
      },
    ];
    const pre = prevalidateCandidates([res.candidates[0]], [webSearch], audit);
    assert.equal(pre.prevalidated.length, 1);

    // Run end-to-end analyzer with only web_search commercial result -> score must stay null
    const analysis = await analyzeProblemStatement(
      "Teams struggle with slow monorepo builds.",
      {
        classify: async () => cls,
        selectSources: () => ({
          sources: [webSearch],
          coverage: {
            authoritative_coverage: "cross_domain_fallback",
            user_experience_coverage: "none",
            available_authoritative_sources: [],
            available_user_experience_sources: [],
            selected_sources: [],
            secondary_domain_coverage: {
              covered_domains: [],
              authoritative_sources: [],
              user_experience_sources: [],
            },
            cross_domain_fallback_used: true,
            domain_specific_sources: [],
            fallback_sources: ["web_search"],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
        retrieveCandidates: async () => ({
          candidates: [res.candidates[0]],
          auditEntries: audit,
        }),
        validateAndSynthesize: async () => ({
          accepted: [
            {
              ...pre.prevalidated[0],
              relationship: "Existing build caching solution.",
            },
          ],
          rejected: [],
          auditEntries: audit,
          gapVerdict: "gap_found",
          gapExplanation: "Commercial tool found.",
          existingSolutions: "Turborepo",
          affectedUsers: "Engineers",
          existingSolutionItems: [
            {
              name: "Turborepo",
              coverage: "direct",
              summary: "Remote build caching for JS/TS monorepos.",
              source_urls: ["https://turborepo.org/"],
            },
          ],
          unmetPainItems: [],
        }),
      }
    );

    assert.equal(analysis.itch_score, null);
    assert.equal(analysis.user_experience_evidence.length, 0);
    assert.equal(analysis.gap_verdict, "insufficient_evidence");
    assert.equal(analysis.existing_solution_items?.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    if (origExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origExa;
    if (origTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = origTavily;
  }
});

test("5. githubRepos adapter queries repositories, passes optional GITHUB_TOKEN, and maps fields", async () => {
  const ghRepos = getSourceById("github_repos")!;
  const origFetch = globalThis.fetch;
  const origToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "ghp_test_token";

  let seenUrl = "";
  let seenAuth: string | undefined;

  globalThis.fetch = async (input, init) => {
    seenUrl = getUrl(input);
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    seenAuth = hdrs.Authorization;
    return new Response(
      JSON.stringify({
        items: [
          {
            full_name: "vercel/turborepo",
            html_url: "https://github.com/vercel/turborepo",
            description: "Build system optimized for JavaScript and TypeScript monorepos",
            stargazers_count: 27400,
            updated_at: "2026-02-20T12:00:00Z",
            language: "Rust",
          },
          {
            full_name: "empty/repo",
            html_url: "https://github.com/empty/repo",
            description: null,
            stargazers_count: 12,
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
      }),
      { status: 200 }
    );
  };

  assert.equal(
    compactGitHubRepoQuery("open source eye tracking web scroll"),
    "eye tracking web"
  );
  assert.equal(
    compactGitHubRepoQuery("open source eye gaze scrolling assistant"),
    "eye gaze scrolling"
  );

  try {
    const res = await executeGitHubRepos(ghRepos, [
      "open source monorepo build cache tool",
      "workspace task runner alternative",
    ]);
    assert.ok(seenUrl.startsWith("https://api.github.com/search/repositories?"));
    assert.equal(seenAuth, "Bearer ghp_test_token");
    assert.deepEqual(res.executed_queries, [
      "monorepo build cache",
      "workspace task runner",
    ]);
    assert.equal(res.candidates.length, 2);
    assert.equal(res.candidates[0].evidence_category, "authoritative");
    assert.equal(res.candidates[0].excerpt_kind, "structured_record");
    assert.equal(res.candidates[0].points, 27400);
    assert.equal(res.candidates[0].metadata?.repo_name, "vercel/turborepo");
    assert.equal(res.candidates[1].excerpt_kind, "metadata_only");
  } finally {
    globalThis.fetch = origFetch;
    if (origToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = origToken;
  }
});

test("6. validator.ts deterministically intersects structured source_urls against accepted evidence", async () => {
  const ghRepos = getSourceById("github_repos")!;
  const hn = getSourceById("hacker_news")!;
  const cls = makeClassification();
  const audit: SearchAuditEntry[] = [
    {
      source_id: ghRepos.id,
      source_name: ghRepos.name,
      evidence_category: ghRepos.evidence_category,
      queries_executed: ["monorepo build cache"],
      raw_count: 1,
      accepted_count: 0,
      rejected_count: 0,
      limitations: ghRepos.technical_limitations,
    },
    {
      source_id: hn.id,
      source_name: hn.name,
      evidence_category: hn.evidence_category,
      queries_executed: ["monorepo caching slow"],
      raw_count: 1,
      accepted_count: 0,
      rejected_count: 0,
      limitations: hn.technical_limitations,
    },
  ];

  const { prevalidated, rejected } = prevalidateCandidates(
    [
      {
        source_id: ghRepos.id,
        source_name: ghRepos.name,
        source_type: ghRepos.source_type,
        evidence_category: "authoritative",
        credibility: "high",
        url: "https://github.com/vercel/turborepo",
        title: "vercel/turborepo (27400 stars)",
        excerpt: "Incremental remote caching for monorepos.",
        excerpt_kind: "structured_record",
        published_at: "2026-02-20T00:00:00Z",
      },
      {
        source_id: hn.id,
        source_name: hn.name,
        source_type: hn.source_type,
        evidence_category: "user_experience",
        credibility: "medium",
        url: "https://news.ycombinator.com/item?id=99001",
        title: "Why monorepo cache invalidation keeps failing in CI",
        excerpt: "Our CI cache misses constantly across branch builds and wastes 20 minutes per PR.",
        excerpt_kind: "source_body",
        published_at: "2026-02-15T00:00:00Z",
        points: 45,
        num_comments: 14,
      },
    ],
    [ghRepos, hn],
    audit
  );

  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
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
                    relationship: "Existing OSS monorepo caching tool.",
                    reject_reason: null,
                  },
                  {
                    index: 1,
                    domain_match: true,
                    problem_relevant: true,
                    relationship: "Developers report cache misses in CI.",
                    reject_reason: null,
                  },
                ],
                gap_verdict: "gap_found",
                gap_explanation: "Tools exist, yet CI cache invalidation remains painful.",
                existing_solutions: "Turborepo",
                affected_users: "Monorepo CI users",
                existing_solution_items: [
                  {
                    name: "Turborepo",
                    coverage: "open_source",
                    summary: "Remote build cache for JS/TS monorepos.",
                    source_urls: [
                      "https://github.com/vercel/turborepo",
                      "https://hallucinated-url.example.com/fake",
                    ],
                  },
                  {
                    name: "Hallucinated Product",
                    coverage: "direct",
                    summary: "Invented product with no real citation.",
                    source_urls: ["https://completely-invented.example.com/tool"],
                  },
                ],
                unmet_pain_items: [
                  {
                    theme: "CI cache invalidation misses",
                    summary: "Developers see cache misses across branch builds.",
                    severity: "high",
                    source_urls: [
                      "https://news.ycombinator.com/item?id=99001",
                      "https://github.com/vercel/turborepo", // authoritative URL must NOT leak into UX pain urls
                    ],
                  },
                  {
                    theme: "Fabricated pain theme",
                    summary: "No valid UX URL.",
                    severity: "low",
                    source_urls: ["https://fake-forum.example.com/post"],
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );

  try {
    const validated = await validateAndSynthesizeEvidence(
      "Monorepo CI caching fails across branches.",
      cls,
      prevalidated,
      audit,
      rejected
    );

    assert.equal(validated.existingSolutionItems.length, 1);
    assert.equal(validated.existingSolutionItems[0].name, "Turborepo");
    assert.deepEqual(validated.existingSolutionItems[0].source_urls, [
      "https://github.com/vercel/turborepo",
    ]);

    assert.equal(validated.unmetPainItems.length, 1);
    assert.equal(validated.unmetPainItems[0].theme, "CI cache invalidation misses");
    assert.deepEqual(validated.unmetPainItems[0].source_urls, [
      "https://news.ycombinator.com/item?id=99001",
    ]);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("7. selectBalancedEvalCandidates reserves web_search slots ahead of github_repos and caps github_repos at 2", () => {
  const ghRepos = getSourceById("github_repos")!;
  const webSearch = getSourceById("web_search")!;
  const openAlex = getSourceById("openalex")!;
  const hn = getSourceById("hacker_news")!;
  const so = getSourceById("se_stackoverflow")!;

  const cls = makeClassification();
  const audit: SearchAuditEntry[] = [ghRepos, openAlex, webSearch, hn, so].map((src) => ({
    source_id: src.id,
    source_name: src.name,
    evidence_category: src.evidence_category,
    queries_executed: ["monorepo build cache tool"],
    raw_count: 3,
    accepted_count: 0,
    rejected_count: 0,
    limitations: src.technical_limitations,
  }));

  // Place github_repos and openalex BEFORE web_search in candidate order, with 6 UX items
  // across 2 UX sources (3 HN + 3 Stack Overflow) filling all 6 UX slots so auth gets 6 slots.
  const rawCandidates = [
    ...[1, 2, 3, 4].map((i) => ({
      source_id: ghRepos.id,
      source_name: ghRepos.name,
      source_type: ghRepos.source_type,
      evidence_category: "authoritative" as const,
      credibility: "high" as const,
      url: `https://github.com/oss/monorepo-tool-${i}`,
      title: `oss/monorepo-tool-${i} (${1000 * i} stars)`,
      excerpt: "Monorepo build cache OSS tool in Go.",
      excerpt_kind: "structured_record" as const,
      published_at: "2026-02-01T00:00:00Z",
      points: 1000 * i,
    })),
    ...[1, 2, 3].map((i) => ({
      source_id: openAlex.id,
      source_name: openAlex.name,
      source_type: openAlex.source_type,
      evidence_category: "authoritative" as const,
      credibility: "high" as const,
      url: `https://openalex.org/W900${i}`,
      title: `Empirical monorepo caching paper ${i}`,
      excerpt: "Empirical evaluation of monorepo build cache architectures.",
      excerpt_kind: "abstract" as const,
      published_at: "2026-01-15T00:00:00Z",
    })),
    ...[1, 2, 3].map((i) => ({
      source_id: webSearch.id,
      source_name: webSearch.name,
      source_type: webSearch.source_type,
      evidence_category: "authoritative" as const,
      credibility: "medium" as const,
      url: `https://saas-product-${i}.example.com/pricing`,
      title: `Commercial BuildCache ${i} — Managed Remote Cache`,
      excerpt: `Commercial SaaS platform ${i} for monorepo CI remote caching.`,
      excerpt_kind: "source_body" as const,
      published_at: "2026-02-10T00:00:00Z",
    })),
    ...[1, 2, 3].map((i) => ({
      source_id: hn.id,
      source_name: hn.name,
      source_type: hn.source_type,
      evidence_category: "user_experience" as const,
      credibility: "medium" as const,
      url: `https://news.ycombinator.com/item?id=7700${i}`,
      title: `HN complaint about slow monorepo cache ${i}`,
      excerpt: "Developers complain about stale build cache invalidation.",
      excerpt_kind: "source_body" as const,
      published_at: "2026-02-15T00:00:00Z",
      points: 20,
      num_comments: 5,
      metadata: { thread_id: `thread-${i}`, item_type: "story" },
    })),
    ...[1, 2, 3].map((i) => ({
      source_id: so.id,
      source_name: so.name,
      source_type: so.source_type,
      evidence_category: "user_experience" as const,
      credibility: "medium" as const,
      url: `https://stackoverflow.com/questions/8800${i}`,
      title: `SO question about monorepo cache errors ${i}`,
      excerpt: "Engineers struggle debugging remote cache mismatches in CI.",
      excerpt_kind: "source_body" as const,
      published_at: "2026-02-12T00:00:00Z",
      points: 10,
      num_comments: 2,
    })),
  ];

  const { prevalidated } = prevalidateCandidates(
    rawCandidates,
    [ghRepos, openAlex, webSearch, hn, so],
    audit
  );
  const { selected } = selectBalancedEvalCandidates(prevalidated, cls);

  const authSelected = selected.filter((c) => c.evidence_category === "authoritative");
  const webCount = authSelected.filter((c) => c.source_id === "web_search").length;
  const ghCount = authSelected.filter((c) => c.source_id === "github_repos").length;
  const oaCount = authSelected.filter((c) => c.source_id === "openalex").length;

  assert.equal(GLOBAL_EVAL_CAP, 18);
  assert.equal(AUTH_BASE_QUOTA, 10);
  assert.equal(UX_BASE_QUOTA, 8);
  assert.equal(authSelected.length, 8);
  assert.equal(webCount, 3, "All 3 web_search slots must be preserved");
  assert.equal(ghCount, GITHUB_REPOS_CAP_WITH_WEB, "github_repos capped at 2 when non-GitHub web exists");
  assert.equal(oaCount, 3);

  // Verify web_search + github_repos appear ahead of openalex for domain === "technology"
  const lastToolIdx = Math.max(
    ...authSelected
      .map((c, idx) =>
        c.source_id === "web_search" || c.source_id === "github_repos" ? idx : -1
      )
      .filter((idx) => idx >= 0)
  );
  const firstOpenAlexIdx = authSelected.findIndex((c) => c.source_id === "openalex");
  assert.ok(
    lastToolIdx < firstOpenAlexIdx,
    "For technology domain, web_search and github_repos must precede openalex scholarly papers"
  );

  // When only web_search + github_repos exist in authoritative slots, github_repos is capped at 2
  const webAndGhOnly = prevalidated.filter(
    (c) => c.source_id === "web_search" || c.source_id === "github_repos"
  );
  const resCap = selectBalancedEvalCandidates(webAndGhOnly, cls);
  assert.equal(
    resCap.selected.filter((c) => c.source_id === "web_search").length,
    3
  );
  assert.equal(
    resCap.selected.filter((c) => c.source_id === "github_repos").length,
    GITHUB_REPOS_CAP_WITH_WEB
  );
});

test("8. web_search allows up to 8 eval slots and deprioritizes github.com mirrors ahead of product pages", () => {
  const webSearch = getSourceById("web_search")!;
  const cls = makeClassification();
  const audit: SearchAuditEntry[] = [
    {
      source_id: webSearch.id,
      source_name: webSearch.name,
      evidence_category: "authoritative",
      queries_executed: ["monorepo build cache tool"],
      raw_count: 10,
      accepted_count: 0,
      rejected_count: 0,
      limitations: webSearch.technical_limitations,
    },
  ];

  // Give GitHub mirrors exact query matches first so only mirror-penalty ensures non-GitHub wins
  const nonGithubPages = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
    source_id: webSearch.id,
    source_name: webSearch.name,
    source_type: webSearch.source_type,
    evidence_category: "authoritative" as const,
    credibility: "medium" as const,
    url: `https://product-${i}.saas.example.com/features`,
    title: `Commercial Cache Product ${i}`,
    excerpt: `Managed workspace caching and build acceleration product ${i}.`,
    excerpt_kind: "source_body" as const,
    published_at: "2026-01-10T00:00:00Z",
  }));

  const candidates = [
    {
      source_id: webSearch.id,
      source_name: webSearch.name,
      source_type: webSearch.source_type,
      evidence_category: "authoritative" as const,
      credibility: "medium" as const,
      url: "https://github.com/mirror-org/monorepo-build-cache-tool",
      title: "open source monorepo build cache tool mirror 1",
      excerpt: "open source monorepo build cache tool README mirror on GitHub.",
      excerpt_kind: "source_body" as const,
      published_at: "2026-02-22T00:00:00Z",
    },
    {
      source_id: webSearch.id,
      source_name: webSearch.name,
      source_type: webSearch.source_type,
      evidence_category: "authoritative" as const,
      credibility: "medium" as const,
      url: "https://gist.github.com/dev/cache-config",
      title: "open source monorepo build cache tool gist",
      excerpt: "monorepo build cache tool snippet on GitHub Gist.",
      excerpt_kind: "source_body" as const,
      published_at: "2026-02-22T00:00:00Z",
    },
    ...nonGithubPages,
  ];

  const { prevalidated } = prevalidateCandidates(candidates, [webSearch], audit);
  const { selected } = selectBalancedEvalCandidates(prevalidated, cls);

  assert.equal(WEB_SEARCH_EVAL_CAP, 8);
  assert.equal(selected.length, WEB_SEARCH_EVAL_CAP);
  assert.equal(
    selected.some((c) => c.url.includes("github.com")),
    false,
    "Non-GitHub store/SaaS/product pages must fill all 8 web_search slots ahead of github.com mirrors"
  );
});

test("9. classifier ensures review/forum complaint phrasing at index 0 and webSearch routes community reviews to user_experience", async () => {
  // Part A: deterministic review/forum complaint fallback placed at index 0
  const augmented = ensureReviewForumComplaintQuery(
    ["monorepo build slow", "ci cache broken"],
    ["monorepo caching"]
  );
  assert.equal(augmented.length, 3);
  assert.match(augmented[0], /reddit|review/i);

  const reordered = ensureReviewForumComplaintQuery([
    "monorepo build slow",
    "ci cache broken",
    "monorepo cache review OR reddit OR frustrating",
  ]);
  assert.deepEqual(reordered, [
    "monorepo cache review OR reddit OR frustrating",
    "monorepo build slow",
    "ci cache broken",
  ]);

  const preserved = ensureReviewForumComplaintQuery([
    "monorepo cache review OR reddit OR frustrating",
  ]);
  assert.deepEqual(preserved, ["monorepo cache review OR reddit OR frustrating"]);

  // Part B: URL classification keeps product landing pages authoritative and reviews/forums user_experience
  assert.equal(
    isCommunityOrReviewUrl("https://www.reddit.com/r/devops/comments/abc/cache/"),
    true
  );
  assert.equal(isCommunityOrReviewUrl("https://news.ycombinator.com/item?id=123"), true);
  assert.equal(
    isCommunityOrReviewUrl("https://chromewebstore.google.com/detail/ext/abc/reviews"),
    true
  );
  assert.equal(
    isCommunityOrReviewUrl("https://chromewebstore.google.com/detail/ext/abc"),
    false
  );
  assert.equal(isCommunityOrReviewUrl("https://www.g2.com/products/nx/reviews"), true);
  assert.equal(isCommunityOrReviewUrl("https://www.trustpilot.com/review/nx.dev"), true);
  assert.equal(isCommunityOrReviewUrl("https://vendor.example.com/pricing"), false);

  // Part C: retrieveCandidatesFromSources preserves complaints sweep even with 3 direct + 2 adjacent queries
  const webSearch = getSourceById("web_search")!;
  const origFetch = globalThis.fetch;
  const origExa = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = "test-exa-key";

  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { query?: string };
    const q = body.query ?? "";
    if (q.includes("reddit")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              url: "https://www.reddit.com/r/devops/comments/xyz/ci_cache_pain/",
              title: "CI cache keeps breaking every week",
              highlights: [
                "Users complain our remote cache misses after minor lockfile edits.",
              ],
              publishedDate: "2026-02-12",
            },
            {
              url: "https://www.g2.com/products/cachetool/reviews",
              title: "CacheTool Reviews & Complaints",
              highlights: ["Pricing jumps steeply and setup docs are incomplete."],
              publishedDate: "2026-01-20",
            },
            {
              url: "https://www.reddit.com/r/devops/comments/empty/no_body/",
              title: "Empty snippet community link",
              text: "",
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        results: [
          {
            url: "https://commercial-cache.example.com/product",
            title: "Commercial Cache SaaS",
            highlights: ["Managed distributed build cache for engineering teams."],
            publishedDate: "2026-02-01",
          },
        ],
      }),
      { status: 200 }
    );
  };

  try {
    const cls = makeClassification({
      domain: "devtools",
      domain_label: "Developer Tools",
      search_queries: {
        authoritative: ["build cache architecture"],
        user_experience: ["build cache slow"],
        direct: ["direct tool 1", "direct tool 2", "direct tool 3"],
        adjacent: ["adjacent tool 1", "adjacent tool 2"],
        complaints: [
          "build cache issues",
          "monorepo slow workaround",
          "build cache reddit OR review frustrating",
        ],
      },
    });

    const retrieved = await retrieveCandidatesFromSources([webSearch], cls);
    const audit = retrieved.auditEntries[0];
    assert.ok(
      audit.queries_executed.includes("build cache reddit OR review frustrating"),
      "Complaints query sweep must not be starved by 3 direct + 2 adjacent queries"
    );

    const redditPost = retrieved.candidates.find((c) => c.url.includes("xyz/ci_cache_pain"))!;
    const g2Review = retrieved.candidates.find((c) => c.url.includes("g2.com"))!;
    const emptyReddit = retrieved.candidates.find((c) => c.url.includes("empty/no_body"))!;
    const productPage = retrieved.candidates.find((c) => c.url.includes("commercial-cache"))!;

    assert.equal(redditPost.evidence_category, "user_experience");
    assert.equal(redditPost.excerpt_kind, "source_body");
    assert.equal(g2Review.evidence_category, "user_experience");
    assert.equal(emptyReddit.excerpt_kind, "metadata_only");
    assert.equal(productPage.evidence_category, "authoritative");

    // Prevalidation keeps substantive community UX & authoritative product, rejects metadata-only UX,
    // and blocks spoofed UX category on a commercial product landing page.
    const spoofedLandingPage = {
      ...productPage,
      evidence_category: "user_experience" as const,
    };
    const pre = prevalidateCandidates(
      [redditPost, g2Review, emptyReddit, productPage, spoofedLandingPage],
      [webSearch],
      retrieved.auditEntries
    );
    assert.equal(pre.prevalidated.length, 3);
    assert.equal(
      pre.prevalidated.filter((c) => c.evidence_category === "user_experience").length,
      2
    );
    assert.equal(
      pre.prevalidated.filter((c) => c.evidence_category === "authoritative").length,
      1
    );
    assert.equal(pre.rejected.length, 2);
  } finally {
    globalThis.fetch = origFetch;
    if (origExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origExa;
  }
});

test("10. validator populates existing_solutions from accepted web/repo prior art instead of 'unknown'", async () => {
  const webSearch = getSourceById("web_search")!;
  const ghRepos = getSourceById("github_repos")!;
  const cls = makeClassification({
    domain: "technology",
    domain_label: "Technology",
    subdomain: "accessibility",
  });

  const audit: SearchAuditEntry[] = [webSearch, ghRepos].map((src) => ({
    source_id: src.id,
    source_name: src.name,
    evidence_category: src.evidence_category,
    queries_executed: ["eye gaze web scrolling assistant"],
    raw_count: 1,
    accepted_count: 0,
    rejected_count: 0,
    limitations: src.technical_limitations,
  }));

  const { prevalidated, rejected } = prevalidateCandidates(
    [
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        source_type: webSearch.source_type,
        evidence_category: "authoritative",
        credibility: "medium",
        url: "https://chromewebstore.google.com/detail/handsfree-web/xyz",
        title: "HandsFree Web — Eye Gaze Browser Extension",
        excerpt: "Hands-free webcam eye tracking extension for scrolling and clicking web pages.",
        excerpt_kind: "source_body",
        published_at: "2026-01-12T00:00:00Z",
        metadata: { web_role: "web_page" },
      },
      {
        source_id: ghRepos.id,
        source_name: ghRepos.name,
        source_type: ghRepos.source_type,
        evidence_category: "authoritative",
        credibility: "high",
        url: "https://github.com/accessibility-oss/gaze-scroller",
        title: "accessibility-oss/gaze-scroller (420 stars)",
        excerpt: "Webcam gaze tracking browser scroll assistant built with MediaPipe.",
        excerpt_kind: "structured_record",
        published_at: "2026-02-01T00:00:00Z",
        points: 420,
        metadata: { repo_name: "accessibility-oss/gaze-scroller" },
      },
    ],
    [webSearch, ghRepos],
    audit
  );

  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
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
                    relationship: "Chrome Web Store eye-gaze scrolling extension.",
                    reject_reason: null,
                  },
                  {
                    index: 1,
                    domain_match: true,
                    problem_relevant: true,
                    relationship: "Open-source webcam gaze scroll assistant.",
                    reject_reason: null,
                  },
                ],
                gap_verdict: "insufficient_evidence",
                gap_explanation: "Existing extensions and OSS tools exist.",
                // Simulate Groq erroneously returning "unknown" despite accepted tools
                existing_solutions: "unknown",
                affected_users: "Hands-free web users",
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );

  try {
    const validated = await validateAndSynthesizeEvidence(
      "eye gaze web scrolling assistant",
      cls,
      prevalidated,
      audit,
      rejected
    );

    assert.notEqual(validated.existingSolutions.toLowerCase(), "unknown");
    assert.match(validated.existingSolutions, /HandsFree Web/);
    assert.match(validated.existingSolutions, /accessibility-oss\/gaze-scroller/);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("11. Single UX item with zero unmet_pain_items locks gap_verdict to insufficient_evidence and gap_exists=false", async () => {
  const so = getSourceById("se_stackoverflow")!;
  const hn = getSourceById("hacker_news")!;
  const cls = makeClassification({
    domain: "technology",
    domain_label: "Technology",
  });

  const soCandidate = {
    source_id: so.id,
    source_name: so.name,
    source_type: so.source_type,
    evidence_category: "user_experience" as const,
    credibility: "medium" as const,
    url: "https://stackoverflow.com/questions/991122/webcam-compatibility",
    title: "Does WebGazer still work with Safari permissions?",
    excerpt: "Asking whether browser webcam permissions changed in recent releases.",
    excerpt_kind: "source_body" as const,
    published_at: "2026-01-15T00:00:00Z",
    points: 3,
    num_comments: 1,
  };

  const singleAudit: SearchAuditEntry[] = [
    {
      source_id: so.id,
      source_name: so.name,
      evidence_category: "user_experience",
      queries_executed: ["eye gaze scrolling"],
      raw_count: 1,
      accepted_count: 0,
      rejected_count: 0,
      limitations: so.technical_limitations,
    },
  ];

  const pre = prevalidateCandidates([soCandidate], [so], singleAudit);
  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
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
                    relationship: "Old compatibility question about webcam permissions.",
                    reject_reason: null,
                  },
                ],
                gap_verdict: "gap_found",
                gap_explanation: "Single discussion asks about browser webcam compatibility.",
                existing_solutions: "WebGazer",
                affected_users: "Web developers",
                existing_solution_items: [],
                unmet_pain_items: [],
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );

  try {
    // Direct validator check: 1 UX item + 0 unmet_pain_items -> cannot yield gap_found
    const validated = await validateAndSynthesizeEvidence(
      "eye gaze web scrolling assistant",
      cls,
      pre.prevalidated,
      pre.auditEntries,
      pre.rejected
    );
    assert.equal(validated.accepted.length, 1);
    assert.equal(validated.unmetPainItems.length, 0);
    assert.equal(validated.gapVerdict, "insufficient_evidence");
    assert.match(validated.gapExplanation, /Single accepted UX item/i);

    // Analyzer guard check even when injected validateAndSynthesize tries to return gapVerdict="gap_found"
    const analysisThin = await analyzeProblemStatement(
      "eye gaze web scrolling assistant",
      {
        classify: async () => cls,
        selectSources: () => ({
          sources: [so],
          coverage: {
            authoritative_coverage: "none",
            user_experience_coverage: "domain_specific",
            available_authoritative_sources: [],
            available_user_experience_sources: [
              {
                id: so.id,
                name: so.name,
                category: so.evidence_category,
                scope: "domain_specific",
              },
            ],
            selected_sources: [],
            secondary_domain_coverage: {
              covered_domains: [],
              authoritative_sources: [],
              user_experience_sources: [],
            },
            cross_domain_fallback_used: false,
            domain_specific_sources: [so.id],
            fallback_sources: [],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
        retrieveCandidates: async () => ({
          candidates: [soCandidate],
          auditEntries: singleAudit,
        }),
        validateAndSynthesize: async () => ({
          accepted: [
            {
              ...pre.prevalidated[0],
              relationship: "Old compatibility question about webcam permissions.",
            },
          ],
          rejected: [],
          auditEntries: singleAudit.map((a) => ({ ...a, accepted_count: 1 })),
          gapVerdict: "gap_found",
          gapExplanation: "Single question found.",
          existingSolutions: "WebGazer",
          affectedUsers: "Developers",
          existingSolutionItems: [],
          unmetPainItems: [],
        }),
      }
    );

    assert.equal(analysisThin.gap_verdict, "insufficient_evidence");
    assert.equal(analysisThin.gap_exists, false);
    assert.ok(analysisThin.itch_score !== null && analysisThin.itch_score > 0);
    assert.match(analysisThin.itch_score_note, /Single-source UX signal/i);

    // Contrast: 2 UX items OR 1 UX item + >= 1 grounded unmet_pain_item MAY confirm gap_found
    const analysisWithTwoUx = await analyzeProblemStatement(
      "eye gaze web scrolling assistant",
      {
        classify: async () => cls,
        selectSources: () => ({
          sources: [so, hn],
          coverage: {
            authoritative_coverage: "none",
            user_experience_coverage: "domain_specific",
            available_authoritative_sources: [],
            available_user_experience_sources: [
              {
                id: so.id,
                name: so.name,
                category: so.evidence_category,
                scope: "domain_specific",
              },
              {
                id: hn.id,
                name: hn.name,
                category: hn.evidence_category,
                scope: "domain_specific",
              },
            ],
            selected_sources: [],
            secondary_domain_coverage: {
              covered_domains: [],
              authoritative_sources: [],
              user_experience_sources: [],
            },
            cross_domain_fallback_used: false,
            domain_specific_sources: [so.id, hn.id],
            fallback_sources: [],
            excluded_geo_sources: [],
            coverage_gaps: [],
          },
        }),
        retrieveCandidates: async () => ({
          candidates: [soCandidate],
          auditEntries: singleAudit,
        }),
        validateAndSynthesize: async () => ({
          accepted: [
            {
              ...pre.prevalidated[0],
              relationship: "Compatibility friction.",
            },
            {
              ...pre.prevalidated[0],
              source_id: hn.id,
              source_name: hn.name,
              url: "https://news.ycombinator.com/item?id=554433",
              title: "HN thread on shaky gaze scrolling",
              relationship: "Users report fatigue with cursor jitter.",
            },
          ],
          rejected: [],
          auditEntries: singleAudit,
          gapVerdict: "gap_found",
          gapExplanation: "Two independent UX discussions report gaze tracking friction.",
          existingSolutions: "WebGazer",
          affectedUsers: "Accessibility users",
          existingSolutionItems: [],
          unmetPainItems: [],
        }),
      }
    );
    assert.equal(analysisWithTwoUx.gap_verdict, "gap_found");
    assert.equal(analysisWithTwoUx.gap_exists, true);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("12. compactHackerNewsQuery strips complaint/tool filler words and executeHackerNews caps/dedupes HN queries", async () => {
  assert.equal(
    compactHackerNewsQuery("eye gaze web scrolling lag complaints review"),
    "eye gaze web"
  );
  assert.equal(
    compactHackerNewsQuery("eye gaze scrolling assistant software alternative"),
    "eye gaze scrolling"
  );
  assert.equal(compactHackerNewsQuery("AWS IAM role"), "AWS IAM role");
  assert.equal(compactHackerNewsQuery("settlement delay"), "settlement delay");

  const hn = getSourceById("hacker_news")!;
  const origFetch = globalThis.fetch;
  const seenQueries: string[] = [];

  globalThis.fetch = async (input) => {
    const u = new URL(getUrl(input));
    const q = u.searchParams.get("query") ?? "";
    if (u.searchParams.get("tags") === "story") {
      seenQueries.push(q);
    }
    return new Response(JSON.stringify({ hits: [] }), { status: 200 });
  };

  try {
    const res = await executeHackerNews(hn, [
      "eye gaze scrolling lag review",
      "eye gaze scrolling complaint tool",
      "hands free scrolling software alternative",
    ]);
    assert.deepEqual(res.executed_queries, [
      "eye gaze scrolling",
      "hands free scrolling",
    ]);
    assert.deepEqual(seenQueries, [
      "eye gaze scrolling",
      "hands free scrolling",
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("13. web_search is always reserved on healthcare alongside pubmed/clinical_trials/openalex and outranks openalex globally", () => {
  const origExa = process.env.EXA_API_KEY;
  const origTavily = process.env.TAVILY_API_KEY;
  process.env.EXA_API_KEY = "test-exa-key";
  delete process.env.TAVILY_API_KEY;

  try {
    for (const domain of ["healthcare", "education", "finance"] as const) {
      const cls = makeClassification({
        domain,
        domain_label: domain[0].toUpperCase() + domain.slice(1),
        subdomain: domain === "healthcare" ? "patient_experience" : "general",
        geographic_context: "US",
        search_queries: {
          authoritative: ["elderly medication adherence"],
          user_experience: ["pill reminder confusion"],
        },
      });
      const sel = selectSourcesWithCoverage(cls);
      const selectedIds = sel.sources.map((s) => s.id);
      assert.equal(
        selectedIds.includes("web_search"),
        true,
        `web_search must be reserved on domain=${domain} whenever Exa/Tavily is configured`
      );
      if (domain === "healthcare") {
        assert.equal(selectedIds.includes("pubmed"), true);
        assert.equal(selectedIds.includes("clinical_trials"), true);
      }

      // On domains where both web_search and openalex appear, web_search must precede openalex
      const availableAuth = sel.coverage.available_authoritative_sources.map((s) => s.id);
      assert.ok(
        availableAuth.indexOf("web_search") < availableAuth.indexOf("openalex"),
        `web_search must rank ahead of openalex on domain=${domain}`
      );
    }

    // Also verify selectBalancedEvalCandidates prioritizes web_search ahead of openalex on healthcare
    const webSearch = getSourceById("web_search")!;
    const openAlex = getSourceById("openalex")!;
    const hcCls = makeClassification({
      domain: "healthcare",
      domain_label: "Healthcare",
      subdomain: "patient_experience",
      geographic_context: "global",
      search_queries: {
        authoritative: ["elderly medication adherence"],
        user_experience: ["elderly pill reminder"],
      },
    });
    const audit: SearchAuditEntry[] = [openAlex, webSearch].map((s) => ({
      source_id: s.id,
      source_name: s.name,
      evidence_category: s.evidence_category,
      queries_executed: ["elderly medication adherence"],
      raw_count: 2,
      accepted_count: 0,
      rejected_count: 0,
      limitations: s.technical_limitations,
    }));
    const { prevalidated } = prevalidateCandidates(
      [
        {
          source_id: openAlex.id,
          source_name: openAlex.name,
          source_type: openAlex.source_type,
          evidence_category: "authoritative",
          credibility: "high",
          url: "https://openalex.org/W555",
          title: "Elderly Medication Adherence Systematic Review",
          excerpt: "Study of elderly medication adherence reminders.",
          excerpt_kind: "abstract",
          published_at: "2026-01-10T00:00:00Z",
        },
        {
          source_id: webSearch.id,
          source_name: webSearch.name,
          source_type: webSearch.source_type,
          evidence_category: "authoritative",
          credibility: "medium",
          url: "https://medisafe.example.com/",
          title: "Medisafe — Medication Reminder App",
          excerpt: "Consumer pill reminder mobile application.",
          excerpt_kind: "source_body",
          published_at: "2026-02-01T00:00:00Z",
        },
      ],
      [openAlex, webSearch],
      audit
    );
    const { selected } = selectBalancedEvalCandidates(prevalidated, hcCls);
    assert.equal(selected[0].source_id, "web_search");
  } finally {
    if (origExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origExa;
    if (origTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = origTavily;
  }
});

test("14. Pass 2 complaint sweep triggers when Pass 1 has 0 UX items and named solutions, upgrading via grounded community UX", async () => {
  const origFetch = globalThis.fetch;
  const origExa = process.env.EXA_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  process.env.EXA_API_KEY = "test-exa-key";
  process.env.GROQ_API_KEY = "test-groq-key";

  const pass2Expected = buildPass2ComplaintQueries(["Medisafe"]);
  assert.deepEqual(pass2Expected, [
    '"Medisafe" review OR frustrating OR alternative reddit',
  ]);

  const seenExaQueries: string[] = [];
  let groqCallCount = 0;

  globalThis.fetch = async (input, init) => {
    const url = getUrl(input);
    if (url.startsWith("https://r.jina.ai/")) {
      return new Response(
        "Title: Medisafe Pill Reminder\nMarkdown Content: Medisafe helps patients track complex daily medication schedules with caregiver alerts and interaction warnings.",
        { status: 200 }
      );
    }

    if (url.includes("api.exa.ai/search")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      const q = body.query ?? "";
      seenExaQueries.push(q);
      if (q.includes("Medisafe")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                url: "https://www.reddit.com/r/eldercare/comments/abc123/medisafe_ads/",
                title: "Medisafe app update frustration for elderly mom",
                highlights: [
                  "Since the paywall update my elderly mother accidentally dismisses tiny refill reminders and gets confused by full-screen ads.",
                ],
                publishedDate: "2026-02-15",
              },
              {
                url: "https://www.trustpilot.com/review/medisafeapp.com",
                title: "Medisafe Reviews — Trustpilot",
                highlights: [
                  "Elderly users complain reminders stop silently after OS updates and customer support does not respond.",
                ],
                publishedDate: "2026-02-10",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              url: "https://medisafe.example.com/",
              title: "Medisafe — Medication Reminder App",
              highlights: ["Pill reminder app."],
              publishedDate: "2026-01-20",
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (url.includes("api.openalex.org")) {
      // Simulate OpenAlex 429 rate-limit failure; sibling sources must continue cleanly
      return new Response("Too Many Requests", {
        status: 429,
        statusText: "Too Many Requests",
      });
    }

    if (url.includes("api.ncbi.nlm.nih.gov") || url.includes("clinicaltrials.gov") || url.includes("api.stackexchange.com")) {
      if (url.includes("esearch")) {
        return new Response(JSON.stringify({ esearchresult: { idlist: [] } }), { status: 200 });
      }
      if (url.includes("clinicaltrials.gov")) {
        return new Response(JSON.stringify({ studies: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }

    if (url.includes("api.groq.com")) {
      groqCallCount += 1;
      const prompt = JSON.parse(String(init?.body ?? "{}")).messages?.[0]?.content ?? "";
      if (prompt.includes("open-domain problem classifier")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    domain: "healthcare",
                    domain_label: "Healthcare",
                    subdomain: "patient_experience",
                    secondary_domains: [],
                    geographic_context: "US",
                    confidence: "high",
                    is_ambiguous: false,
                    clarification_questions: [],
                    reasoning: "Elderly medication adherence reminders and caregiver coordination.",
                    search_queries: {
                      authoritative: ["elderly medication adherence"],
                      user_experience: ["elderly pill reminder"],
                      direct: ["elderly medication reminder app"],
                      adjacent: ["smart pill dispenser adherence"],
                      complaints: ["medication reminder app confusing review OR reddit OR frustrating"],
                    },
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      // Pass 1 validation vs Pass 2 validation
      if (prompt.includes("medisafe.example.com")) {
        return new Response(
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
                        relationship: "Commercial medication reminder app (Medisafe).",
                        reject_reason: null,
                      },
                    ],
                    gap_verdict: "insufficient_evidence",
                    gap_explanation: "Medisafe offers reminder tracking, though UX reviews are unverified.",
                    existing_solutions: "Medisafe",
                    affected_users: "Elderly patients",
                    existing_solution_items: [
                      {
                        name: "Medisafe",
                        coverage: "direct",
                        summary: "Medication reminder and caregiver alert app.",
                        source_urls: ["https://medisafe.example.com/"],
                      },
                    ],
                    unmet_pain_items: [],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response(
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
                      relationship: "Caregiver Reddit thread citing paywall ads confusing elderly user.",
                      reject_reason: null,
                    },
                    {
                      index: 1,
                      domain_match: true,
                      problem_relevant: true,
                      relationship: "Trustpilot complaints reporting missed reminders after OS updates.",
                      reject_reason: null,
                    },
                  ],
                  gap_verdict: "gap_found",
                  gap_explanation: "Caregivers and elderly users report ad clutter and missed reminders on Medisafe.",
                  existing_solutions: "Medisafe",
                  affected_users: "Elderly patients and family caregivers",
                  existing_solution_items: [],
                  unmet_pain_items: [
                    {
                      theme: "Confusing UI ads and silent missed reminders",
                      summary: "Elderly users accidentally dismiss reminders amidst paywall prompts.",
                      severity: "high",
                      source_urls: [
                        "https://www.reddit.com/r/eldercare/comments/abc123/medisafe_ads/",
                        "https://www.trustpilot.com/review/medisafeapp.com",
                      ],
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }

    throw new Error(`Unexpected fetch URL in Test 14: ${url}`);
  };

  try {
    const res = await analyzeProblemStatement(
      "Elderly patients miss complex medication schedules due to confusing mobile reminder interfaces."
    );

    assert.ok(
      seenExaQueries.includes('"Medisafe" review OR frustrating OR alternative reddit'),
      "Pass 2 must trigger targeted complaint search for Pass 1 product name 'Medisafe'"
    );
    assert.ok(groqCallCount >= 3); // classify + Pass 1 validate + Pass 2 validate
    assert.equal(res.status, "verified");
    assert.equal(res.user_experience_evidence.length, 2);
    assert.equal(res.gap_verdict, "gap_found");
    assert.equal(res.gap_exists, true);
    assert.ok(res.itch_score !== null && res.itch_score > 0);
    assert.equal(res.existing_solution_items?.length, 1);
    assert.equal(res.unmet_pain_items?.length, 1);
    // Verify diagnostics reconciliation holds across Pass 1 + Pass 2 merged audit entries
    const totalAccRejSkip =
      res.diagnostics.validation.accepted_authoritative_count +
      res.diagnostics.validation.accepted_user_experience_count +
      res.diagnostics.validation.rejected_count +
      res.diagnostics.validation.skipped_due_to_eval_cap;
    assert.equal(totalAccRejSkip, res.diagnostics.retrieval.total_raw_candidates);
  } finally {
    globalThis.fetch = origFetch;
    if (origExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origExa;
    if (origGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origGroq;
  }
});

test("15. Jina Reader gracefully falls back on timeout/errors while enriching valid thin snippets", async () => {
  const webSearch = getSourceById("web_search")!;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const url = getUrl(input);
    if (url === "https://r.jina.ai/https://slow-site.example.com/tool") {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }
    if (url === "https://r.jina.ai/https://good-site.example.com/app") {
      return new Response(
        "Title: GoodSite\nURL Source: https://good-site.example.com/app\nMarkdown Content: # Overview\nThis workflow app automates complex elder-care medication schedules and caregiver pill verification without full-screen ads.",
        { status: 200 }
      );
    }
    return new Response("Forbidden", { status: 403 });
  };

  try {
    const timedOut = await fetchJinaReaderExcerpt(
      "https://slow-site.example.com/tool",
      20
    );
    assert.equal(timedOut, null);

    const inputCandidates: RawCandidate[] = [
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        source_type: webSearch.source_type,
        evidence_category: "authoritative" as const,
        credibility: "medium" as const,
        url: "https://slow-site.example.com/tool",
        title: "Slow Site Tool",
        excerpt: "Short original snippet retained on timeout.",
        excerpt_kind: "source_body" as const,
        published_at: "2026-02-01T00:00:00Z",
        metadata: { web_role: "web_page" },
      },
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        source_type: webSearch.source_type,
        evidence_category: "authoritative" as const,
        credibility: "medium" as const,
        url: "https://good-site.example.com/app",
        title: "GoodSite Tool",
        excerpt: "Tiny snippet.",
        excerpt_kind: "source_body" as const,
        published_at: "2026-02-01T00:00:00Z",
        metadata: { web_role: "web_page" },
      },
    ];

    const enriched = await enrichThinCandidatesWithJinaReader(inputCandidates, {
      maxCandidates: 2,
      timeoutMs: 25,
    });
    assert.equal(
      enriched[0].excerpt,
      "Short original snippet retained on timeout.",
      "Timed-out URL must fall back gracefully to original excerpt"
    );
    assert.match(enriched[1].excerpt, /automates complex elder-care medication schedules/);
    assert.equal(enriched[1].metadata?.jina_enriched, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("16. validator strips leaked #N indices, rejects metadata-only cohort mismatch, aligns prose, and decodes HTML entities", async () => {
  assert.equal(
    stripInternalCandidateIndices("Tools (#3, #8) show demand [2] via candidate #4 and index 5, 6."),
    "Tools show demand via and."
      .replace("via and.", "via and.")
  );
  const cleanedLeak = stripInternalCandidateIndices(
    "Medisafe (#3) and PubMed (#8) discuss medication tracking, while indices 1, 2 show gaps."
  );
  assert.doesNotMatch(cleanedLeak, /#\d+|indices?\s+\d+|\[\d+\]/i);

  const sanitizedAuthProse = sanitizeGapExplanation(
    "Accepted user-experience evidence on product blog #3 confirms a market gap.",
    "insufficient_evidence",
    0
  );
  assert.doesNotMatch(
    sanitizedAuthProse,
    /#3|user-experience evidence|confirms a market gap/i
  );
  assert.match(sanitizedAuthProse, /^Insufficient validated UX evidence/);

  const pubmed = getSourceById("pubmed")!;
  const webSearch = getSourceById("web_search")!;
  const cls = makeClassification({
    domain: "healthcare",
    domain_label: "Healthcare",
    subdomain: "patient_experience",
    geographic_context: "US",
  });

  // Verify population mismatch guard deterministically rejects metadata-only pediatric study for elderly adherence
  assert.equal(
    hasMetadataOnlyPopulationMismatch(
      "Elderly medication adherence challenges in US home care",
      {
        excerpt_kind: "metadata_only",
        title: "Pediatric Asthma Inhaler Compliance Study",
      }
    ),
    true
  );
  assert.equal(
    hasMetadataOnlyPopulationMismatch(
      "Elderly medication adherence challenges in US home care",
      {
        excerpt_kind: "metadata_only",
        title: "Elderly Medication Adherence Study",
      }
    ),
    false
  );

  const audit: SearchAuditEntry[] = [pubmed, webSearch].map((s) => ({
    source_id: s.id,
    source_name: s.name,
    evidence_category: s.evidence_category,
    queries_executed: ["elderly medication adherence"],
    raw_count: 1,
    accepted_count: 0,
    rejected_count: 0,
    limitations: s.technical_limitations,
  }));

  const pre = prevalidateCandidates(
    [
      {
        source_id: pubmed.id,
        source_name: pubmed.name,
        source_type: pubmed.source_type,
        evidence_category: "authoritative",
        credibility: "high",
        url: "https://pubmed.ncbi.nlm.nih.gov/555666/",
        title: "Pediatric Asthma &amp; &apos;Spacer&apos; Compliance Trial",
        excerpt: "Metadata-only PubMed bibliographic record. No abstract returned.",
        excerpt_kind: "metadata_only",
        published_at: "2025-11-01T00:00:00Z",
        metadata: { native_id: "555666" },
      },
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        source_type: webSearch.source_type,
        evidence_category: "authoritative",
        credibility: "medium",
        url: "https://caregiverblog.example.com/guide",
        title: "Caregiver&apos;s Guide &amp; &quot;PillBox&quot; Overview",
        excerpt: "Detailed overview of commercial elder-care pill dispensers and adherence apps.",
        excerpt_kind: "source_body",
        published_at: "2026-01-15T00:00:00Z",
      },
    ],
    [pubmed, webSearch],
    audit
  );

  // HTML entities decoded in displayed candidate titles
  assert.equal(pre.prevalidated[0].title, "Pediatric Asthma & 'Spacer' Compliance Trial");
  assert.equal(pre.prevalidated[1].title, 'Caregiver\'s Guide & "PillBox" Overview');

  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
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
                    // Even if LLM erroneously accepts the metadata-only pediatric paper, code must reject it
                    index: 0,
                    domain_match: true,
                    problem_relevant: true,
                    relationship: "Mentions compliance.",
                    reject_reason: null,
                  },
                  {
                    index: 1,
                    domain_match: true,
                    problem_relevant: true,
                    relationship: "Overview of commercial pill dispenser tools.",
                    reject_reason: null,
                  },
                ],
                gap_verdict: "gap_found",
                gap_explanation:
                  "Blog #1 provides user-experience evidence confirming a market gap in PillBox (#0).",
                existing_solutions: "PillBox (#1)",
                affected_users: "Elderly patients",
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );

  try {
    const validated = await validateAndSynthesizeEvidence(
      "Elderly patients struggle with complex daily medication adherence at home.",
      cls,
      pre.prevalidated,
      pre.auditEntries,
      pre.rejected
    );

    assert.equal(validated.accepted.length, 1);
    assert.equal(validated.accepted[0].source_id, "web_search");
    assert.equal(validated.rejected.some((r) => r.url.includes("555666")), true);
    assert.equal(validated.gapVerdict, "insufficient_evidence");
    assert.doesNotMatch(
      validated.gapExplanation,
      /#\d+|provides\s+authoritative\/web context\s+confirming|confirms a market gap/i
    );
    assert.doesNotMatch(validated.gapExplanation, /provides\s+user-experience/i);
    assert.match(validated.gapExplanation, /Authoritative context only/i);
    assert.ok(
      validated.gapExplanation.includes(
        "no validated user-experience evidence is available to confirm user frustration or a market gap."
      )
    );
    // Re-running sanitizeGapExplanation (as analyzer.ts does) must preserve the exact disclaimer wording
    const reSanitized = sanitizeGapExplanation(
      validated.gapExplanation,
      validated.gapVerdict,
      0
    );
    assert.ok(
      reSanitized.includes(
        "(Authoritative context only; no validated user-experience evidence is available to confirm user frustration or a market gap.)"
      ),
      "Re-sanitizing authoritative-only gap explanation must not rewrite the disclaimer"
    );
    assert.doesNotMatch(reSanitized, /no authoritative\/web context is available/i);
    assert.doesNotMatch(validated.existingSolutions, /#\d+/);
    assert.equal(validated.existingSolutions, "PillBox");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("17. Existing Solutions filter rejects GitHub issues/pull/discussions & bug-report titles, keeps valid repos/tools, and grounds summary narrative", async () => {
  // Part A: Direct URL and bug-title predicate checks
  assert.equal(isDisallowedExistingSolutionUrl("https://github.com/vercel/turborepo"), false);
  assert.equal(isDisallowedExistingSolutionUrl("https://github.com/vercel/next.js/blob/main/README.md"), false);
  assert.equal(isDisallowedExistingSolutionUrl("https://vercel.com/docs/caching"), false);
  assert.equal(isDisallowedExistingSolutionUrl("https://github.com/vercel/next.js/issues/54321"), true);
  assert.equal(isDisallowedExistingSolutionUrl("https://github.com/vercel/next.js/pull/9876"), true);
  assert.equal(isDisallowedExistingSolutionUrl("https://github.com/vercel/next.js/discussions/4321"), true);

  assert.equal(isBugOrIssueReportTitle("Preview Server Action POST returns stale x-vercel-cache: HIT from another deployment"), true);
  assert.equal(isBugOrIssueReportTitle("Vercel Preview Build Error"), true);
  assert.equal(isBugOrIssueReportTitle("[Bug] Hydration mismatch on SSR"), true);
  assert.equal(isBugOrIssueReportTitle("Issue #4212: Next.js cache not invalidating"), true);
  assert.equal(isBugOrIssueReportTitle("Vercel"), false);
  assert.equal(isBugOrIssueReportTitle("vercel/turborepo"), false);
  assert.equal(isBugOrIssueReportTitle("Sentry Error Monitoring"), false);

  // Part B: filterValidExistingSolutionItems keeps valid repos/tools and drops issues/PRs/discussions/bugs
  const filtered = filterValidExistingSolutionItems([
    {
      name: "Vercel Skew Protection",
      coverage: "direct",
      summary: "Built-in deployment skew handling.",
      source_urls: [
        "https://vercel.com/docs/deployments/skew-protection",
        "https://github.com/vercel/next.js/issues/54321",
      ],
    },
    {
      name: "Turborepo",
      coverage: "open_source",
      summary: "Monorepo remote build cache.",
      source_urls: ["https://github.com/vercel/turborepo"],
    },
    {
      name: "Preview Server Action POST returns stale x-vercel-cache: HIT from another deployment",
      coverage: "direct",
      summary: "Bug thread describing stale cache.",
      source_urls: ["https://github.com/vercel/next.js/issues/54321"],
    },
    {
      name: "Vercel Preview Build Error",
      coverage: "direct",
      summary: "Build error report.",
      source_urls: ["https://github.com/vercel/next.js/discussions/4321"],
    },
    {
      name: "Next Cache PR Fix",
      coverage: "open_source",
      summary: "PR addressing preview cache header.",
      source_urls: ["https://github.com/vercel/next.js/pull/9876"],
    },
  ]);

  assert.equal(filtered.length, 2);
  assert.deepEqual(
    filtered.map((f) => f.name),
    ["Vercel Skew Protection", "Turborepo"]
  );
  assert.deepEqual(filtered[0].source_urls, [
    "https://vercel.com/docs/deployments/skew-protection",
  ]);

  // Part C: resolveExistingSolutionsSummary stays synchronized with all 4 matrix items
  const webSearch = getSourceById("web_search")!;
  const ghRepos = getSourceById("github_repos")!;
  const hn = getSourceById("hacker_news")!;
  const cls = makeClassification({
    domain: "devtools",
    domain_label: "Developer Tools",
  });

  const audit: SearchAuditEntry[] = [webSearch, ghRepos, hn].map((s) => ({
    source_id: s.id,
    source_name: s.name,
    evidence_category: s.evidence_category,
    queries_executed: ["deployment cache preview"],
    raw_count: 1,
    accepted_count: 0,
    rejected_count: 0,
    limitations: s.technical_limitations,
  }));

  const pre = prevalidateCandidates(
    [
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        source_type: webSearch.source_type,
        evidence_category: "authoritative",
        credibility: "medium",
        url: "https://vercel.com/docs/skew-protection",
        title: "Vercel Skew Protection Docs",
        excerpt: "Official documentation on version skew protection across deployments.",
        excerpt_kind: "source_body",
        published_at: "2026-01-10T00:00:00Z",
      },
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        source_type: webSearch.source_type,
        evidence_category: "authoritative",
        credibility: "medium",
        url: "https://netlify.com/docs/skew",
        title: "Netlify Atomic Deploys",
        excerpt: "Atomic deployment snapshots prevent cross-version asset drift.",
        excerpt_kind: "source_body",
        published_at: "2026-01-11T00:00:00Z",
      },
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        source_type: webSearch.source_type,
        evidence_category: "authoritative",
        credibility: "medium",
        url: "https://cloudflare.com/workers/deployments",
        title: "Cloudflare Gradual Deployments",
        excerpt: "Versioned routing across edge worker deployments.",
        excerpt_kind: "source_body",
        published_at: "2026-01-12T00:00:00Z",
      },
      {
        source_id: ghRepos.id,
        source_name: ghRepos.name,
        source_type: ghRepos.source_type,
        evidence_category: "authoritative",
        credibility: "high",
        url: "https://github.com/vercel/turborepo",
        title: "vercel/turborepo (27400 stars)",
        excerpt: "Monorepo build cache and deployment pipeline acceleration.",
        excerpt_kind: "structured_record",
        published_at: "2026-02-01T00:00:00Z",
        points: 27400,
      },
      {
        source_id: hn.id,
        source_name: hn.name,
        source_type: hn.source_type,
        evidence_category: "user_experience",
        credibility: "medium",
        url: "https://news.ycombinator.com/item?id=881122",
        title: "Unrelated Hacker News post about vintage keyboards",
        excerpt: "Mechanical switch restoration discussion unrelated to cloud deploys.",
        excerpt_kind: "source_body",
        published_at: "2026-02-10T00:00:00Z",
      },
    ],
    [webSearch, ghRepos, hn],
    audit
  );

  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-groq-key";
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                evaluations: [
                  { index: 0, domain_match: true, problem_relevant: true, relationship: "Skew protection docs.", reject_reason: null },
                  { index: 1, domain_match: true, problem_relevant: true, relationship: "Atomic deploy docs.", reject_reason: null },
                  { index: 2, domain_match: true, problem_relevant: true, relationship: "Gradual deploy docs.", reject_reason: null },
                  { index: 3, domain_match: true, problem_relevant: true, relationship: "Turborepo repo.", reject_reason: null },
                  { index: 4, domain_match: false, problem_relevant: false, relationship: "", reject_reason: "Off-topic mechanical keyboards" },
                ],
                gap_verdict: "insufficient_evidence",
                // Simulate Groq leaking the rejected HN post AND listing only 1 of 4 solutions
                gap_explanation:
                  'A Hacker News post ("Unrelated Hacker News post about vintage keyboards") did not show deploy pain, while Vercel Skew Protection docs cover version skew.',
                existing_solutions: "Vercel Skew Protection",
                affected_users: "Web engineers",
                existing_solution_items: [
                  {
                    name: "Vercel Skew Protection",
                    coverage: "direct",
                    summary: "Deployment version skew protection.",
                    source_urls: ["https://vercel.com/docs/skew-protection"],
                  },
                  {
                    name: "Netlify Atomic Deploys",
                    coverage: "direct",
                    summary: "Atomic deploy snapshots.",
                    source_urls: ["https://netlify.com/docs/skew"],
                  },
                  {
                    name: "Cloudflare Gradual Deployments",
                    coverage: "adjacent",
                    summary: "Versioned edge routing.",
                    source_urls: ["https://cloudflare.com/workers/deployments"],
                  },
                  {
                    name: "Turborepo",
                    coverage: "open_source",
                    summary: "Monorepo build cache.",
                    source_urls: ["https://github.com/vercel/turborepo"],
                  },
                  {
                    name: "Vercel Preview Build Error",
                    coverage: "direct",
                    summary: "Bug report that must be filtered.",
                    source_urls: ["https://github.com/vercel/turborepo"],
                  },
                ],
                unmet_pain_items: [],
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );

  try {
    const validated = await validateAndSynthesizeEvidence(
      "Preview deployments suffer from version skew and build cache errors.",
      cls,
      pre.prevalidated,
      pre.auditEntries,
      pre.rejected
    );

    // 4 valid solutions remain; bug report dropped
    assert.equal(validated.existingSolutionItems.length, 4);
    assert.equal(
      validated.existingSolutions,
      "Vercel Skew Protection, Netlify Atomic Deploys, Cloudflare Gradual Deployments, Turborepo"
    );

    // gapExplanation must not mention rejected HN post/title when 0 UX passed, and must keep disclaimer
    assert.doesNotMatch(validated.gapExplanation, /vintage keyboards|Hacker News/i);
    assert.ok(validated.gapExplanation.includes(AUTHORITATIVE_ONLY_DISCLAIMER));

    // Direct helper coverage checks
    const summaryFallback = resolveExistingSolutionsSummary(
      "Vercel Preview Build Error",
      [],
      validated.accepted,
      validated.rejected
    );
    assert.notEqual(summaryFallback, "Vercel Preview Build Error");

    const grounded = groundGapExplanation(
      'Unrelated Hacker News post about vintage keyboards was checked.',
      "insufficient_evidence",
      validated.accepted,
      validated.rejected
    );
    assert.doesNotMatch(grounded, /vintage keyboards|Hacker News/i);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("18. Groq 429 waits capped retry-after delay and succeeds on single primary-model retry", async () => {
  assert.equal(parseGroqRetryAfterMs(null), DEFAULT_GROQ_RETRY_WAIT_MS);
  assert.equal(parseGroqRetryAfterMs("invalid"), DEFAULT_GROQ_RETRY_WAIT_MS);
  assert.equal(parseGroqRetryAfterMs("2"), 2000);
  assert.equal(parseGroqRetryAfterMs("12"), MAX_GROQ_RETRY_WAIT_MS);

  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-groq-key";

  const modelsCalled: string[] = [];
  const waitsMs: number[] = [];

  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
    modelsCalled.push(body.model ?? "");

    if (modelsCalled.length === 1) {
      return new Response("Rate limit exceeded", {
        status: 429,
        statusText: "Too Many Requests",
        headers: { "retry-after": "15" },
      });
    }

    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
      }),
      { status: 200 }
    );
  };

  try {
    const result = await callGroqJson<{ ok: boolean }>("test prompt", {
      sleepFn: async (ms) => {
        waitsMs.push(ms);
      },
    });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(modelsCalled, [PRIMARY_GROQ_MODEL, PRIMARY_GROQ_MODEL]);
    assert.deepEqual(waitsMs, [MAX_GROQ_RETRY_WAIT_MS]);
    assert.equal(getGroqFallbackNote(result), null);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("19. Groq persistent 429 falls back once to openai/gpt-oss-20b and records a clear note", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "test-groq-key";

  const modelsCalled: string[] = [];
  const waitsMs: number[] = [];
  const recordedNotes: string[] = [];

  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
    const model = body.model ?? "";
    modelsCalled.push(model);

    if (model === PRIMARY_GROQ_MODEL) {
      return new Response("Rate limit exceeded", {
        status: 429,
        statusText: "Too Many Requests",
      });
    }

    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({ answer: "served from fallback" }),
            },
          },
        ],
      }),
      { status: 200 }
    );
  };

  try {
    const result = await callGroqJson<{ answer: string }>("test prompt", {
      sleepFn: async (ms) => {
        waitsMs.push(ms);
      },
      onFallback: (note) => recordedNotes.push(note),
    });

    assert.equal(result.answer, "served from fallback");
    assert.deepEqual(modelsCalled, [
      PRIMARY_GROQ_MODEL,
      PRIMARY_GROQ_MODEL,
      FALLBACK_GROQ_MODEL,
    ]);
    assert.deepEqual(waitsMs, [DEFAULT_GROQ_RETRY_WAIT_MS]);
    assert.equal(recordedNotes.length, 1);
    assert.match(recordedNotes[0], /openai\/gpt-oss-20b/);
    assert.equal(getGroqFallbackNote(result), recordedNotes[0]);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("20. Groq non-429 client errors (401/403/400) fail immediately without retry or fallback", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "bad-key";

  let fetchCount = 0;
  let sleepCalled = false;

  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response("Unauthorized", {
      status: 401,
      statusText: "Unauthorized",
    });
  };

  try {
    await assert.rejects(
      () =>
        callGroqJson("test prompt", {
          sleepFn: async () => {
            sleepCalled = true;
          },
        }),
      /Groq API error \(401\)/
    );
    assert.equal(fetchCount, 1);
    assert.equal(sleepCalled, false);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});

test("21. OpenAlex URL builder attaches api_key when set, omits it when unset, and reports clear unauthenticated 429 note", async () => {
  const origOaKey = process.env.OPENALEX_API_KEY;
  const origFetch = globalThis.fetch;

  try {
    delete process.env.OPENALEX_API_KEY;
    const unauthUrl = new URL(buildOpenAlexUrl("elderly medication adherence"));
    assert.equal(unauthUrl.searchParams.has("api_key"), false);
    assert.equal(unauthUrl.searchParams.has("mailto"), false);

    process.env.OPENALEX_API_KEY = "oa_test_secret_key";
    const authUrl = new URL(buildOpenAlexUrl("elderly medication adherence"));
    assert.equal(authUrl.searchParams.get("api_key"), "oa_test_secret_key");
    assert.equal(authUrl.searchParams.has("mailto"), false);

    // Explicit empty override omits api_key even if env var exists
    const forcedUnauthUrl = new URL(buildOpenAlexUrl("elderly medication adherence", ""));
    assert.equal(forcedUnauthUrl.searchParams.has("api_key"), false);

    // Unauthenticated 429 surfaces clear diagnostic message mentioning OPENALEX_API_KEY is unset
    delete process.env.OPENALEX_API_KEY;
    const openAlex = getSourceById("openalex")!;
    globalThis.fetch = async () =>
      new Response("Too Many Requests", {
        status: 429,
        statusText: "Too Many Requests",
      });

    await assert.rejects(
      () => executeOpenAlex(openAlex, ["elderly medication adherence"]),
      /429.*OPENALEX_API_KEY is unset/i
    );
  } finally {
    globalThis.fetch = origFetch;
    if (origOaKey === undefined) delete process.env.OPENALEX_API_KEY;
    else process.env.OPENALEX_API_KEY = origOaKey;
  }
});

test("22. buildTargetedWebUxQueries generates feedback-platform queries for Education, Healthcare, Accessibility, and Finance/India", async () => {
  // Pure dev-tools domain returns [] (no change to dev workflow)
  assert.deepEqual(
    buildTargetedWebUxQueries(makeClassification({ domain: "technology", subdomain: "developer_tools" })),
    []
  );

  const eduQueries = buildTargetedWebUxQueries(
    makeClassification({
      domain: "education",
      domain_label: "Education",
      subdomain: "learning_management",
      search_queries: {
        authoritative: ["spaced repetition flashcards"],
        user_experience: ["flashcard study fatigue"],
        direct: ["spaced repetition flashcard app"],
        adjacent: ["manual quizlet flashcards"],
        complaints: ["flashcard app frustrating"],
      },
    })
  );
  assert.equal(eduQueries.length, 2);
  assert.match(eduQueries[0], /site:reddit\.com.*flashcard/i);
  assert.match(eduQueries[1], /site:apps\.apple\.com.*site:trustpilot\.com/i);

  const hcQueries = buildTargetedWebUxQueries(
    makeClassification({
      domain: "healthcare",
      domain_label: "Healthcare",
      subdomain: "patient_experience",
      search_queries: {
        authoritative: ["elderly medication adherence"],
        user_experience: ["pill reminder confusion"],
        direct: ["medication reminder app"],
        adjacent: ["paper pill chart"],
        complaints: ["pill reminder frustrating"],
      },
    })
  );
  assert.equal(hcQueries.length, 2);
  assert.match(hcQueries[0], /site:reddit\.com.*pill reminder/i);
  assert.match(hcQueries[1], /site:apps\.apple\.com/i);

  const a11yQueries = buildTargetedWebUxQueries(
    makeClassification({
      domain: "technology",
      domain_label: "Accessibility Hardware",
      subdomain: "accessibility",
      reasoning: "Eye-gaze assistive hardware cursor drift.",
      search_queries: {
        authoritative: ["eye gaze assistive hardware"],
        user_experience: ["eye gaze fatigue"],
        direct: ["eye tracking hardware"],
        adjacent: ["head mouse alternative"],
        complaints: ["eye gaze frustrating"],
      },
    })
  );
  assert.equal(a11yQueries.length, 2);
  assert.match(a11yQueries[0], /site:reddit\.com.*eye gaze/i);
  assert.match(a11yQueries[1], /site:apps\.apple\.com|site:g2\.com/i);

  const indiaFinQueries = buildTargetedWebUxQueries(
    makeClassification({
      domain: "finance",
      domain_label: "Finance",
      subdomain: "small_business_tax",
      geographic_context: "India",
      search_queries: {
        authoritative: ["GST filing compliance"],
        user_experience: ["GST invoice filing small retailer"],
        direct: ["GST billing software India"],
        adjacent: ["excel GST reconciliation"],
        complaints: ["GST software frustrating"],
      },
    })
  );
  assert.equal(indiaFinQueries.length, 2);
  assert.match(indiaFinQueries[0], /site:reddit\.com.*GST.*India/i);
  assert.match(indiaFinQueries[1], /site:capterra\.com.*site:g2\.com.*site:trustpilot\.com.*India/i);

  // Verify retrieveCandidatesFromSources dispatches targeted UX queries to Exa/Tavily for Finance/India
  const webSearch = getSourceById("web_search")!;
  const origFetch = globalThis.fetch;
  const origExa = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = "test-exa-key";

  const seenExaQueries: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = getUrl(input);
    if (url.includes("api.exa.ai/search")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      if (body.query) seenExaQueries.push(body.query);
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    await retrieveCandidatesFromSources(
      [webSearch],
      makeClassification({
        domain: "finance",
        domain_label: "Finance",
        subdomain: "small_business_tax",
        geographic_context: "India",
        search_queries: {
          authoritative: ["GST filing compliance"],
          user_experience: ["GST invoice reconciliation"],
          direct: ["GST billing software India"],
          adjacent: ["excel GST tally"],
          complaints: ["GST filing frustrating"],
        },
      })
    );
    assert.ok(seenExaQueries.some((q) => q.includes("site:reddit.com")));
    assert.ok(seenExaQueries.some((q) => q.includes("site:capterra.com")));
  } finally {
    globalThis.fetch = origFetch;
    if (origExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origExa;
  }
});

test("23. Feedback/forum URLs (Reddit, Capterra, Trustpilot, G2, App Store reviews, Quora) route strictly as UX and never into Existing Solutions", async () => {
  const feedbackUrls = [
    "https://www.reddit.com/r/medicalschoolanki/comments/xyz/anki_mobile_sync/",
    "https://www.capterra.com/p/188923/Zoho-Books/reviews/",
    "https://www.trustpilot.com/review/cleartax.in",
    "https://www.g2.com/products/tallyprime/reviews",
    "https://apps.apple.com/us/app/anki-mobile-flashcards/id373493387?see-all=reviews",
    "https://www.quora.com/Why-is-GST-filing-hard-for-small-kirana-stores",
    "https://academia.stackexchange.com/questions/99881/spaced-repetition-burnout",
  ];
  for (const u of feedbackUrls) {
    assert.equal(isCommunityOrReviewUrl(u), true, `Expected UX community/review URL: ${u}`);
  }

  // Commercial product / store overview without reviews stays authoritative (not UX)
  assert.equal(
    isCommunityOrReviewUrl("https://apps.apple.com/us/app/anki-mobile-flashcards/id373493387"),
    false
  );
  assert.equal(
    isCommunityOrReviewUrl("https://www.zoho.com/in/books/gst-software/"),
    false
  );

  // Verify executeWebSearch + prevalidateCandidates tags all feedback domains as user_experience
  // and filterValidExistingSolutionItems blocks them from Existing Solutions
  const webSearch = getSourceById("web_search")!;
  const origFetch = globalThis.fetch;
  const origExa = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = "test-exa-key";

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        results: [
          {
            url: "https://www.reddit.com/r/IndianRetail/comments/101/gst_pain/",
            title: "Small retail shop GST reconciliation errors every month",
            highlights: ["Small shop owners complain invoice mismatch penalties block ITC claims."],
            publishedDate: "2026-02-01",
          },
          {
            url: "https://www.capterra.com/p/188923/Zoho-Books/reviews/",
            title: "Zoho Books Reviews — GST billing sync issues",
            highlights: ["Shopkeepers report confusing GSTR-2B reconciliation errors on mobile."],
            publishedDate: "2026-01-20",
          },
          {
            url: "https://apps.apple.com/in/app/vyapar-billing/id123456?see-all=reviews",
            title: "Vyapar App Store Reviews",
            highlights: ["Users report crashes when exporting monthly GST JSON reports."],
            publishedDate: "2026-01-18",
          },
          {
            url: "https://www.zoho.com/in/books/gst-software/",
            title: "Zoho Books — GST Accounting Software",
            highlights: ["Automated GST billing and return filing for Indian SMEs."],
            publishedDate: "2026-01-10",
          },
          {
            url: "https://www.g2.com/products/empty-tool/reviews",
            title: "Empty metadata-only G2 review stub",
            text: "",
          },
        ],
      }),
      { status: 200 }
    );

  try {
    const exec = await executeWebSearch(webSearch, ["GST billing software India"], {
      complaintQueries: ["site:reddit.com GST India issue"],
    });
    const audit: SearchAuditEntry[] = [
      {
        source_id: webSearch.id,
        source_name: webSearch.name,
        evidence_category: webSearch.evidence_category,
        queries_executed: exec.executed_queries,
        raw_count: exec.candidates.length,
        accepted_count: 0,
        rejected_count: 0,
        limitations: webSearch.technical_limitations,
      },
    ];
    const pre = prevalidateCandidates(exec.candidates, [webSearch], audit);
    const uxItems = pre.prevalidated.filter((c) => c.evidence_category === "user_experience");
    const authItems = pre.prevalidated.filter((c) => c.evidence_category === "authoritative");

    // 3 substantive feedback items routed to UX; empty G2 metadata-only UX rejected; Zoho product page stayed authoritative
    assert.equal(uxItems.length, 3);
    assert.equal(authItems.length, 1);
    assert.equal(authItems[0].url, "https://www.zoho.com/in/books/gst-software");
    assert.equal(pre.rejected.length, 1);

    // Filter blocks any attempt to place review/forum URLs into Existing Solutions
    const filteredSolutions = filterValidExistingSolutionItems([
      {
        name: "Zoho Books",
        coverage: "direct",
        summary: "GST accounting software for Indian SMEs.",
        source_urls: ["https://www.zoho.com/in/books/gst-software/"],
      },
      {
        name: "Capterra Feedback",
        coverage: "direct",
        summary: "User reviews.",
        source_urls: ["https://www.capterra.com/p/188923/Zoho-Books/reviews/"],
      },
      {
        name: "App Store Reviews",
        coverage: "direct",
        summary: "App Store review list.",
        source_urls: ["https://apps.apple.com/in/app/vyapar-billing/id123456?see-all=reviews"],
      },
    ]);
    assert.deepEqual(
      filteredSolutions.map((s) => s.name),
      ["Zoho Books"]
    );
  } finally {
    globalThis.fetch = origFetch;
    if (origExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = origExa;
  }
});

test("24. sec_edgar is excluded for Geo: India and retained for Geo: US", () => {
  const indiaFin = makeClassification({
    domain: "finance",
    domain_label: "Finance",
    subdomain: "small_business_tax",
    geographic_context: "India",
    search_queries: {
      authoritative: ["GST compliance"],
      user_experience: ["GST invoice filing"],
    },
  });
  const selIndia = selectSourcesWithCoverage(indiaFin);
  assert.equal(
    selIndia.sources.some((s) => s.id === "sec_edgar"),
    false,
    "sec_edgar must not be selected for Geo: India"
  );
  assert.equal(
    selIndia.coverage.excluded_geo_sources.some((e) => e.source_id === "sec_edgar"),
    true
  );

  const usFin = makeClassification({
    domain: "finance",
    domain_label: "Finance",
    subdomain: "banking",
    geographic_context: "US",
    search_queries: {
      authoritative: ["bank overdraft rules"],
      user_experience: ["checking account freeze"],
    },
  });
  const selUs = selectSourcesWithCoverage(usFin);
  assert.equal(
    selUs.sources.some((s) => s.id === "sec_edgar"),
    true,
    "sec_edgar must remain eligible for Geo: US"
  );
});

test("25. Single UX source with grounded theme stays insufficient_evidence and unaccepted platform mentions (e.g. Mouthshut) are stripped", async () => {
  const webSearch = getSourceById("web_search")!;
  const cls = makeClassification({
    domain: "finance",
    domain_label: "Finance",
    subdomain: "small_business_tax",
    geographic_context: "India",
  });

  const capterraCandidate = {
    source_id: webSearch.id,
    source_name: webSearch.name,
    source_type: "qa_forum" as const,
    evidence_category: "user_experience" as const,
    credibility: "medium" as const,
    url: "https://www.capterra.com/p/188923/Zoho-Books/reviews/",
    original_url: "https://www.capterra.com/p/188923/Zoho-Books/reviews/",
    title: "Zoho Books Reviews — GST sync complaints",
    excerpt: "Small retailers struggle with GST portal reconciliation timeouts during monthly GSTR-2B matching.",
    excerpt_kind: "source_body" as const,
    published_at: "2026-01-20T00:00:00Z",
    metadata: { web_role: "community_review" },
  };

  const audit: SearchAuditEntry[] = [
    {
      source_id: webSearch.id,
      source_name: webSearch.name,
      evidence_category: webSearch.evidence_category,
      queries_executed: ["site:capterra.com GST India review"],
      raw_count: 1,
      accepted_count: 0,
      rejected_count: 0,
      limitations: webSearch.technical_limitations,
    },
  ];

  const pre = prevalidateCandidates([capterraCandidate], [webSearch], audit);
  const origFetch = globalThis.fetch;
  const origKey = process.env.GROQ_API_KEY;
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
                    relationship: "Capterra user reviews report GST reconciliation timeouts.",
                    reject_reason: null,
                  },
                ],
                // Deliberately claim gap_found with 1 UX source + 1 unmet pain theme AND mention unaccepted Mouthshut
                gap_verdict: "gap_found",
                gap_explanation:
                  "Capterra reviews report GST reconciliation friction. Users on Mouthshut also reported similar issues.",
                existing_solutions: "Zoho Books",
                affected_users: "Small Indian retailers",
                existing_solution_items: [],
                unmet_pain_items: [
                  {
                    theme: "GSTR-2B reconciliation timeouts",
                    summary: "Retailers face timeouts during monthly invoice matching.",
                    severity: "high",
                    source_urls: ["https://www.capterra.com/p/188923/Zoho-Books/reviews/"],
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200 }
    );

  try {
    const validated = await validateAndSynthesizeEvidence(
      "Small retailers in India struggle with monthly GST filing and reconciliation.",
      cls,
      pre.prevalidated,
      pre.auditEntries,
      pre.rejected
    );

    assert.equal(validated.accepted.length, 1);
    assert.equal(validated.unmetPainItems.length, 1);
    assert.equal(validated.gapVerdict, "insufficient_evidence");
    assert.doesNotMatch(validated.gapExplanation, /Mouthshut/i);
    assert.match(validated.gapExplanation, /Capterra/i);
    assert.match(validated.gapExplanation, /at least 2 independent validated UX sources/i);

    const analysis = await analyzeProblemStatement(
      "Small retailers in India struggle with monthly GST filing and reconciliation.",
      {
        classify: async () => cls,
        selectSources: () => selectSourcesWithCoverage(cls),
        retrieveCandidates: async () => ({
          candidates: [capterraCandidate],
          auditEntries: audit,
        }),
        validateAndSynthesize: async () => validated,
      }
    );

    assert.equal(analysis.gap_verdict, "insufficient_evidence");
    assert.equal(analysis.gap_exists, false);
    assert.doesNotMatch(analysis.gap_explanation, /Mouthshut/i);
    assert.match(analysis.itch_score_note, /Single-source UX signal/i);
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origKey;
  }
});
