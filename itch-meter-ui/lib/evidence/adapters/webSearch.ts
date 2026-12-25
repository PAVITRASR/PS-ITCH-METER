import { toSafePublicFetchUrl } from "../../urlUtils";
import type { DomainClassification, RawCandidate, SourceDefinition } from "../types";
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
const JINA_READER_PREFIX = "https://r.jina.ai/";
export const DEFAULT_JINA_TIMEOUT_MS = 4500;

const ALWAYS_COMMUNITY_HOSTS = ["reddit.com", "news.ycombinator.com", "quora.com"];
const REVIEW_PATH_HOSTS = [
  "g2.com",
  "trustpilot.com",
  "capterra.com",
  "trustradius.com",
  "softwareadvice.com",
  "apps.shopify.com",
  "addons.mozilla.org",
  "wordpress.org",
];
const QA_QUESTION_HOSTS = [
  "stackexchange.com",
  "stackoverflow.com",
  "superuser.com",
  "serverfault.com",
  "askubuntu.com",
];

function matchesHost(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Returns true only for community discussion threads and product review pages
 * (e.g., reddit.com, news.ycombinator.com, quora.com, stackexchange.com /questions/,
 * github.com /issues|/pull|/discussions, chromewebstore .../reviews, apps.apple.com reviews,
 * g2.com .../reviews, capterra.com .../reviews, trustpilot.com .../review/...),
 * keeping commercial product landing pages strictly outside user_experience evidence.
 */
export function isCommunityOrReviewUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    const search = parsed.search.toLowerCase();
    const hash = parsed.hash.toLowerCase();

    if (ALWAYS_COMMUNITY_HOSTS.some((d) => matchesHost(host, d))) {
      return true;
    }

    if (
      host === "github.com" ||
      host === "www.github.com" ||
      host === "gist.github.com"
    ) {
      const segments = path.split("/").filter(Boolean);
      if (
        (segments.length === 1 &&
          /^(?:issues|pulls?|discussions)$/i.test(segments[0])) ||
        (segments.length >= 3 &&
          /^(?:issues|pulls?|discussions)$/i.test(segments[2]))
      ) {
        return true;
      }
    }

    if (
      QA_QUESTION_HOSTS.some((d) => matchesHost(host, d)) &&
      path.includes("/questions/")
    ) {
      return true;
    }

    if (
      host === "apps.apple.com" &&
      (path.includes("/review") ||
        search.includes("review") ||
        hash.includes("review"))
    ) {
      return true;
    }

    if (
      host === "play.google.com" &&
      path.startsWith("/store/apps") &&
      (path.includes("/review") || search.includes("review"))
    ) {
      return true;
    }

    if (
      host === "chromewebstore.google.com" ||
      (host === "chrome.google.com" && path.startsWith("/webstore"))
    ) {
      return path.includes("/reviews");
    }

    if (
      matchesHost(host, "producthunt.com") &&
      (path.includes("/discussions") || path.includes("/reviews"))
    ) {
      return true;
    }

    if (REVIEW_PATH_HOSTS.some((d) => matchesHost(host, d))) {
      return path.includes("/review");
    }

    return false;
  } catch {
    return false;
  }
}

const PURE_DEV_TECH_DOMAINS = new Set([
  "technology",
  "devtools",
  "cybersecurity",
  "developer_tools",
  "software_engineering",
]);

const CONSUMER_OR_ACCESSIBILITY_SIGNAL_RE =
  /\b(accessibility|assistive|eye[- ]gaze|gaze|screen\s+reader|disability|disabled|dyslexia|flashcards?|spaced\s+repetition|hardware|patient|medication|caregiver|hospital|clinic|india|gst|retailers?|small\s+business)\b/i;

const APP_OR_CONSUMER_DOMAINS = new Set([
  "education",
  "healthcare",
  "accessibility",
  "assistive_tech",
  "assistive_technology",
  "fashion_retail",
  "tourism",
  "sports",
]);

function extractCleanUxTopic(classification: DomainClassification): string {
  const candidates = [
    ...(classification.search_queries.user_experience ?? []),
    ...(classification.search_queries.complaints ?? []),
    ...(classification.search_queries.authoritative ?? []),
    ...(classification.search_queries.direct ?? []),
  ];

  for (const raw of candidates) {
    const cleaned = raw
      .replace(/\bsite:[^\s]+/gi, " ")
      .replace(/\b(?:OR|AND)\b/g, " ")
      .replace(
        /\b(?:review|reviews|reddit|capterra|trustpilot|g2|frustrating|alternative|problems?|complaints?|issues?|missing|workaround)\b/gi,
        " "
      )
      .replace(/["'()]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const words = cleaned.split(" ").filter((w) => w.length >= 2);
    if (words.length >= 2) {
      return words.slice(0, 4).join(" ");
    }
  }

  return (classification.domain_label || classification.domain)
    .replace(/[^a-z0-9\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Generates targeted user-experience web search queries for non-tech, consumer,
 * education, healthcare, accessibility, and SMB/regional domains hitting real
 * community and software/app review platforms (Reddit, Capterra, G2, Trustpilot, App Store).
 */
export function buildTargetedWebUxQueries(
  classification: DomainClassification
): string[] {
  const domainLower = classification.domain.trim().toLowerCase();
  const subdomainLower = (classification.subdomain ?? "").trim().toLowerCase();
  const signalText = [
    classification.reasoning,
    classification.subdomain ?? "",
    ...(classification.search_queries.user_experience ?? []),
    ...(classification.search_queries.complaints ?? []),
  ].join(" ");

  const isPureDevTech =
    PURE_DEV_TECH_DOMAINS.has(domainLower) &&
    !CONSUMER_OR_ACCESSIBILITY_SIGNAL_RE.test(signalText) &&
    !["accessibility", "assistive_tech", "assistive_technology"].includes(
      subdomainLower
    );

  if (isPureDevTech) {
    return [];
  }

  const baseTopic = extractCleanUxTopic(classification);
  if (!baseTopic) return [];

  const geoRaw = classification.geographic_context?.trim() ?? "";
  const geoLower = geoRaw.toLowerCase();
  const hasSpecificGeo =
    Boolean(geoRaw) && geoLower !== "global" && geoLower !== "unknown";
  const topicWithGeo =
    hasSpecificGeo && !baseTopic.toLowerCase().includes(geoLower)
      ? `${baseTopic} ${geoRaw}`
      : baseTopic;

  const isAppOrConsumer =
    APP_OR_CONSUMER_DOMAINS.has(domainLower) ||
    CONSUMER_OR_ACCESSIBILITY_SIGNAL_RE.test(subdomainLower) ||
    /\b(accessibility|eye[- ]gaze|flashcard|patient|caregiver)\b/i.test(
      signalText
    );

  const communityQuery = `site:reddit.com ${topicWithGeo} issue OR problem OR frustrating OR alternative`;
  const reviewQuery = isAppOrConsumer
    ? `(site:apps.apple.com OR site:trustpilot.com OR site:capterra.com OR site:g2.com) ${topicWithGeo} review missing OR frustrating OR problem`
    : `(site:capterra.com OR site:g2.com OR site:trustpilot.com) ${topicWithGeo} review issue OR missing OR frustrating`;

  return [communityQuery, reviewQuery];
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
    // When solution queries exist, balance up to 2 solution + 2 complaint queries;
    // when running a complaint-only sweep (Pass 2), allow up to 3 targeted product queries.
    if (solutionOnlyQueries.length === 0) {
      for (const q of rawComplaints.slice(0, 3)) {
        pushQuery(q, "complaints");
      }
    } else {
      const solutionCap = Math.max(1, 4 - Math.min(2, rawComplaints.length));
      for (const q of solutionOnlyQueries.slice(0, solutionCap)) {
        pushQuery(q, "solution");
      }
      for (const q of rawComplaints.slice(0, 2)) {
        if (dispatched.length >= 4) break;
        pushQuery(q, "complaints");
      }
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

/**
 * Generates targeted Pass 2 user-complaint / review queries for 1-3 named products
 * discovered in Pass 1 when initial UX evidence is absent or thin.
 */
export function buildPass2ComplaintQueries(productNames: string[]): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();

  for (const rawName of productNames) {
    const cleaned = rawName
      .replace(/["'`]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    queries.push(`"${cleaned}" review OR frustrating OR alternative reddit`);
    if (queries.length >= 3) break;
  }

  return queries;
}

const JINA_BLOCKWALL_PATTERN =
  /\b(just a moment|enable javascript|access denied|checking your browser|captcha|cloudflare)\b/i;

/**
 * Strips Jina Reader metadata headers and markdown link noise into clean readable prose.
 */
export function cleanJinaReaderMarkdown(rawMarkdown: string): string {
  const lines = rawMarkdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^(?:Title|URL Source|Published Time|Markdown Content):/i.test(line.trim()));

  const joined = lines
    .join(" ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return joined;
}

/**
 * Fetches clean page text via free Jina Reader (`https://r.jina.ai/<url>`) with
 * a strict timeout and silent failure fallback (returns null on error/timeout/wall).
 */
export async function fetchJinaReaderExcerpt(
  targetUrl: string,
  timeoutMs = DEFAULT_JINA_TIMEOUT_MS
): Promise<string | null> {
  const canonicalTarget = toSafePublicFetchUrl(targetUrl);
  if (!canonicalTarget) {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${JINA_READER_PREFIX}${canonicalTarget}`, {
      method: "GET",
      headers: {
        Accept: "text/plain, text/markdown;q=0.9",
        "X-Return-Format": "markdown",
        "User-Agent": "PS-Itch-Meter/1.0 (+https://github.com/PAVITRASR/PS-ITCH-METER)",
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return null;
    }
    const rawText = await resp.text();
    const cleaned = cleanJinaReaderMarkdown(rawText);
    if (cleaned.length < 60 || JINA_BLOCKWALL_PATTERN.test(cleaned.slice(0, 300))) {
      return null;
    }
    return truncateExcerpt(cleaned, 700);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Enriches the top 2-3 highest-signal unique `web_search` candidates whose snippets
 * are thin (< 220 chars or metadata_only) using Jina Reader, falling back safely
 * to original candidates whenever any URL fails or times out.
 */
export async function enrichThinCandidatesWithJinaReader<T extends RawCandidate>(
  candidates: T[],
  options?: {
    maxCandidates?: number;
    timeoutMs?: number;
    minSnippetLength?: number;
  }
): Promise<T[]> {
  const maxCandidates = options?.maxCandidates ?? 3;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_JINA_TIMEOUT_MS;
  const minSnippetLength = options?.minSnippetLength ?? 220;
  if (candidates.length === 0 || maxCandidates <= 0) return candidates;

  const isGithubCandidateUrl = (url: string) => {
    try {
      const h = new URL(url).hostname.toLowerCase();
      return h === "github.com" || h === "www.github.com" || h === "gist.github.com";
    } catch {
      return false;
    }
  };

  // Pick top unique web_search candidates needing richer text, prioritizing
  // non-GitHub community/product pages over GitHub mirrors.
  const eligibleIndices = candidates
    .map((c, idx) => ({ c, idx }))
    .filter(
      ({ c }) =>
        c.source_id === "web_search" &&
        (c.excerpt_kind === "metadata_only" ||
          c.excerpt.trim().length < minSnippetLength)
    )
    .sort((a, b) => {
      const aCommunity = a.c.metadata?.web_role === "community_review" ? 1 : 0;
      const bCommunity = b.c.metadata?.web_role === "community_review" ? 1 : 0;
      if (aCommunity !== bCommunity) return bCommunity - aCommunity;
      const aNonGh = isGithubCandidateUrl(a.c.url) ? 0 : 1;
      const bNonGh = isGithubCandidateUrl(b.c.url) ? 0 : 1;
      if (aNonGh !== bNonGh) return bNonGh - aNonGh;
      return a.idx - b.idx;
    });

  const targetIndices: number[] = [];
  const seenUrls = new Set<string>();
  for (const { c, idx } of eligibleIndices) {
    const key = c.url.trim().toLowerCase();
    if (!key || seenUrls.has(key)) continue;
    seenUrls.add(key);
    targetIndices.push(idx);
    if (targetIndices.length >= maxCandidates) break;
  }

  if (targetIndices.length === 0) {
    return candidates;
  }

  const enrichedResults = await Promise.all(
    targetIndices.map(async (idx) => {
      const text = await fetchJinaReaderExcerpt(candidates[idx].url, timeoutMs);
      return { idx, text };
    })
  );

  const byIndex = new Map<number, string>();
  for (const entry of enrichedResults) {
    if (entry.text) {
      byIndex.set(entry.idx, entry.text);
    }
  }
  if (byIndex.size === 0) {
    return candidates;
  }

  return candidates.map((c, idx) => {
    const jinaText = byIndex.get(idx);
    if (!jinaText) return c;
    return {
      ...c,
      excerpt: jinaText,
      excerpt_kind: "source_body" as const,
      content_limitation: null,
      metadata: {
        ...c.metadata,
        jina_enriched: true,
      },
    };
  });
}
