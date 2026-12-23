import type { RawCandidate, SourceDefinition } from "../types";
import {
  fetchJsonWithTimeout,
  settleQueryTasks,
  stripHtml,
  toIsoDateOrNull,
  truncateExcerpt,
  type AdapterExecutionResult,
} from "./http";

const EXA_SEARCH_URL = "https://api.exa.ai/search";
const TAVILY_SEARCH_URL = "https://api.tavily.com/search";

const ALWAYS_COMMUNITY_HOSTS = ["reddit.com", "news.ycombinator.com"];
const REVIEW_PATH_HOSTS = [
  "g2.com",
  "trustpilot.com",
  "capterra.com",
  "trustradius.com",
  "apps.shopify.com",
  "addons.mozilla.org",
  "wordpress.org",
];

function matchesHost(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Returns true only for community discussion threads and product review pages
 * (e.g., reddit.com, news.ycombinator.com, chromewebstore.google.com .../reviews,
 * g2.com .../reviews, trustpilot.com .../review/...), keeping commercial product
 * landing pages strictly outside user_experience evidence.
 */
export function isCommunityOrReviewUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();

    if (ALWAYS_COMMUNITY_HOSTS.some((d) => matchesHost(host, d))) {
      return true;
    }

    if (
      host === "chromewebstore.google.com" ||
      (host === "chrome.google.com" && path.startsWith("/webstore"))
    ) {
      return path.includes("/reviews");
    }

    if (REVIEW_PATH_HOSTS.some((d) => matchesHost(host, d))) {
      return path.includes("/review");
    }

    return false;
  } catch {
    return false;
  }
}

type ExaSearchResponse = {
  results?: Array<{
    url?: string;
    title?: string;
    publishedDate?: string;
    text?: string;
    highlights?: string[];
  }>;
};

type TavilySearchResponse = {
  results?: Array<{
    url?: string;
    title?: string;
    content?: string;
    published_date?: string;
  }>;
};

type WebSearchTaskResult = {
  provider: "exa" | "tavily";
  items: Array<{
    url: string;
    title: string;
    snippet: string;
    publishedAt: string | null;
  }>;
};

async function queryExa(query: string, apiKey: string): Promise<WebSearchTaskResult> {
  const data = await fetchJsonWithTimeout<ExaSearchResponse>(EXA_SEARCH_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({
      query,
      type: "auto",
      numResults: 5,
      contents: {
        text: { maxCharacters: 500 },
        highlights: { numSentences: 2 },
      },
    }),
  });

  const items = (data.results ?? [])
    .filter((r): r is NonNullable<typeof r> & { url: string } => Boolean(r?.url))
    .map((r) => {
      const highlightText = Array.isArray(r.highlights)
        ? r.highlights.filter(Boolean).join(" ")
        : "";
      const rawSnippet = stripHtml(highlightText || r.text || "");
      return {
        url: r.url.trim(),
        title: stripHtml(r.title) || r.url.trim(),
        snippet: rawSnippet,
        publishedAt: toIsoDateOrNull(r.publishedDate),
      };
    });

  return { provider: "exa", items };
}

async function queryTavily(
  query: string,
  apiKey: string
): Promise<WebSearchTaskResult> {
  const data = await fetchJsonWithTimeout<TavilySearchResponse>(
    TAVILY_SEARCH_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: "basic",
        max_results: 5,
        include_answer: false,
      }),
    }
  );

  const items = (data.results ?? [])
    .filter((r): r is NonNullable<typeof r> & { url: string } => Boolean(r?.url))
    .map((r) => ({
      url: r.url.trim(),
      title: stripHtml(r.title) || r.url.trim(),
      snippet: stripHtml(r.content || ""),
      publishedAt: toIsoDateOrNull(r.published_date),
    }));

  return { provider: "tavily", items };
}

/**
 * Queries Exa or Tavily free-tier web search when configured via EXA_API_KEY or
 * TAVILY_API_KEY. Runs both solution queries and a dedicated complaint-oriented
 * sweep when provided, routing community/review results to `user_experience`
 * while keeping commercial/product pages as `authoritative`.
 */
export async function executeWebSearch(
  source: SourceDefinition,
  queries: string[],
  options?: { complaintQueries?: string[] }
): Promise<AdapterExecutionResult> {
  const exaKey = process.env.EXA_API_KEY?.trim();
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();

  if (!exaKey && !tavilyKey) {
    return {
      candidates: [],
      executed_queries: [],
      partial_errors: [
        "Skipped web search: neither EXA_API_KEY nor TAVILY_API_KEY is configured",
      ],
    };
  }

  const queryBuckets = new Map<string, "solution" | "complaints">();
  const dispatched: string[] = [];
  const pushQuery = (raw: string, bucket: "solution" | "complaints") => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (queryBuckets.has(key)) {
      if (bucket === "complaints") {
        queryBuckets.set(key, "complaints");
      }
      return;
    }
    queryBuckets.set(key, bucket);
    dispatched.push(trimmed);
  };

  const rawComplaints = (options?.complaintQueries ?? [])
    .map((q) => q.trim())
    .filter(Boolean);
  const complaintKeySet = new Set(rawComplaints.map((q) => q.toLowerCase()));
  const solutionOnlyQueries = queries.filter(
    (q) => !complaintKeySet.has(q.trim().toLowerCase())
  );

  if (rawComplaints.length > 0) {
    // Guarantee room for up to 2 complaint/review queries alongside up to 2 solution queries
    const solutionCap = Math.max(1, 4 - Math.min(2, rawComplaints.length));
    for (const q of solutionOnlyQueries.slice(0, solutionCap)) {
      pushQuery(q, "solution");
    }
    for (const q of rawComplaints.slice(0, 2)) {
      if (dispatched.length >= 4) break;
      pushQuery(q, "complaints");
    }
  } else {
    for (const q of queries.slice(0, 4)) {
      pushQuery(q, "solution");
    }
  }

  if (dispatched.length === 0) {
    return { candidates: [], executed_queries: [], partial_errors: [] };
  }

  const tasks = dispatched.map((query) => async () => {
    const res = exaKey
      ? await queryExa(query, exaKey)
      : await queryTavily(query, tavilyKey!);
    return {
      ...res,
      bucket: queryBuckets.get(query.toLowerCase()) ?? "solution",
    };
  });

  const { results, errors } = await settleQueryTasks(
    tasks,
    source.name,
    dispatched
  );

  const candidates: RawCandidate[] = [];
  const seenUrls = new Set<string>();

  for (const res of results) {
    for (const item of res.items) {
      const urlKey = item.url.toLowerCase();
      if (seenUrls.has(urlKey)) continue;
      seenUrls.add(urlKey);

      const isCommunityReview = isCommunityOrReviewUrl(item.url);
      let hostLower = "";
      try {
        hostLower = new URL(item.url).hostname.toLowerCase();
      } catch {
        hostLower = "";
      }

      const hasBody = item.snippet.length > 0;
      candidates.push({
        source_id: source.id,
        source_name: source.name,
        source_type: isCommunityReview
          ? hostLower === "news.ycombinator.com"
            ? "tech_discussion"
            : "qa_forum"
          : source.source_type,
        evidence_category: isCommunityReview
          ? "user_experience"
          : source.evidence_category,
        credibility: source.credibility,
        url: item.url,
        original_url: item.url,
        title: item.title,
        excerpt: hasBody
          ? truncateExcerpt(item.snippet)
          : `Metadata-only web search result from ${res.provider}. No snippet or highlight text returned.`,
        excerpt_kind: hasBody ? "source_body" : "metadata_only",
        content_limitation: hasBody
          ? null
          : "Metadata-only record: web search provider returned no snippet or highlight text.",
        published_at: item.publishedAt,
        metadata: {
          provider: res.provider,
          query_bucket: res.bucket,
          web_role: isCommunityReview ? "community_review" : "web_page",
          original_url: item.url,
        },
      });
    }
  }

  return {
    candidates,
    executed_queries: dispatched,
    partial_errors: errors,
  };
}
