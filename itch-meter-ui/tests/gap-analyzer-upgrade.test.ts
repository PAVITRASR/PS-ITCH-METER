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
  executeWebSearch,
  isCommunityOrReviewUrl,
} from "../lib/evidence/adapters/webSearch";
import { analyzeProblemStatement } from "../lib/evidence/analyzer";
import {
  ensureReviewForumComplaintQuery,
  sanitizeExpansionQueries,
} from "../lib/evidence/classifier";
import { getSourceById } from "../lib/evidence/registry";
import { selectSourcesWithCoverage } from "../lib/evidence/selector";
import type { DomainClassification, SearchAuditEntry } from "../lib/evidence/types";
import {
  AUTH_BASE_QUOTA,
  GITHUB_REPOS_CAP_WITH_WEB,
  GLOBAL_EVAL_CAP,
  UX_BASE_QUOTA,
  WEB_SEARCH_EVAL_CAP,
  prevalidateCandidates,
  selectBalancedEvalCandidates,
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
