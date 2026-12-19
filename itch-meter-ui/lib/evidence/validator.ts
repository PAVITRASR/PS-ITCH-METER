import { normalizeDoi } from "./adapters/http";
import { callGroqJson } from "./groqClient";
import type {
  DomainClassification,
  ExcerptKind,
  GapVerdict,
  ProvenanceReference,
  RawCandidate,
  RejectedCandidateSummary,
  SearchAuditEntry,
  SourceDefinition,
  ValidatedEvidence,
} from "./types";

const QUERY_ECHO_WRAPPER_PATTERN = /\bmatching\s+query\s+["'][^"']+["']/i;
const NON_WORD_UNICODE_PATTERN = new RegExp("[^\\p{L}\\p{M}\\p{N}\\s]+", "gu");

const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "yclid",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
  "vero_conv",
  "vero_id",
  "hsctatracking",
]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower);
}

export function isQueryEchoWrapper(excerpt: string): boolean {
  return QUERY_ECHO_WRAPPER_PATTERN.test(excerpt);
}

export function isMetadataOnlyUxCandidate(
  c: Pick<RawCandidate, "evidence_category" | "excerpt_kind" | "excerpt">
): boolean {
  return (
    c.evidence_category === "user_experience" &&
    (c.excerpt_kind === "metadata_only" ||
      /^Metadata-only\b/i.test(c.excerpt.trim()))
  );
}

export function canonicalizeUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (!parsed.hostname) return null;

    parsed.hash = "";

    // Normalize documented DOI resolver variants (doi.org / dx.doi.org, http / https)
    const doi = normalizeDoi(`${parsed.origin}${parsed.pathname}`);
    if (doi) {
      return `https://doi.org/${doi}`;
    }

    const keptEntries = Array.from(parsed.searchParams.entries())
      .filter(([key]) => !isTrackingParam(key))
      .sort(([aKey, aVal], [bKey, bVal]) => {
        if (aKey !== bKey) return aKey < bKey ? -1 : 1;
        if (aVal !== bVal) return aVal < bVal ? -1 : 1;
        return 0;
      });

    parsed.search = "";
    for (const [key, value] of keptEntries) {
      parsed.searchParams.append(key, value);
    }

    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    }

    if (parsed.pathname === "/" && !parsed.search) {
      return parsed.toString().replace(/\/$/, "");
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeTitleFingerprint(title: string): string {
  return title
    .normalize("NFC")
    .toLowerCase()
    .replace(NON_WORD_UNICODE_PATTERN, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function evaluateFreshness(publishedAt: string | null): {
  validDate: string | null;
  freshnessNote: string | null;
} {
  if (!publishedAt) {
    return { validDate: null, freshnessNote: "Publication date unavailable" };
  }
  const ts = Date.parse(publishedAt);
  if (Number.isNaN(ts)) {
    return { validDate: null, freshnessNote: "Publication date unavailable" };
  }
  const now = Date.now();
  const oneDayMs = 86_400_000;
  if (ts > now + oneDayMs) {
    return { validDate: null, freshnessNote: "Publication date invalid (future timestamp)" };
  }
  const ageDays = (now - ts) / oneDayMs;
  if (ageDays <= 365) return { validDate: new Date(ts).toISOString(), freshnessNote: "Recent (<1 year)" };
  if (ageDays <= 1095) return { validDate: new Date(ts).toISOString(), freshnessNote: "1–3 years old" };
  return { validDate: new Date(ts).toISOString(), freshnessNote: ">3 years old" };
}

function extractNativeId(c: RawCandidate): string | null {
  const metaNative = c.metadata?.native_id ?? c.metadata?.complaint_id;
  if (typeof metaNative === "string" && metaNative.trim()) {
    return metaNative.trim();
  }
  if (typeof metaNative === "number") {
    return String(metaNative);
  }
  if (c.source_id === "cfpb_complaints") {
    const match = c.url.match(/\/detail\/([^/?#]+)/i);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return null;
}

function extractCandidateDoi(c: RawCandidate, canonicalUrl: string): string | null {
  const metaDoi = typeof c.metadata?.doi === "string" ? c.metadata.doi : null;
  return normalizeDoi(metaDoi) ?? normalizeDoi(canonicalUrl);
}

function excerptRichnessScore(
  c: Pick<RawCandidate, "excerpt_kind" | "excerpt">
): number {
  const kindWeight: Record<ExcerptKind, number> = {
    source_body: 3,
    abstract: 2,
    structured_record: 1,
    metadata_only: 0,
  };
  const base = c.excerpt_kind ? kindWeight[c.excerpt_kind] : 1;
  return base * 10_000 + Math.min(c.excerpt.trim().length, 9999);
}

function buildProvenanceRef(
  c: Pick<
    RawCandidate,
    "source_id" | "source_name" | "url" | "original_url" | "metadata" | "excerpt_kind"
  >
): ProvenanceReference {
  const orig = c.original_url?.trim() || c.url.trim();
  const metaNative = c.metadata?.native_id ?? c.metadata?.complaint_id;
  const nativeId =
    typeof metaNative === "string" || typeof metaNative === "number"
      ? String(metaNative)
      : null;

  return {
    source_id: c.source_id,
    source_name: c.source_name,
    url: c.url,
    original_url: orig,
    native_id: nativeId,
    excerpt_kind: c.excerpt_kind,
  };
}

function mergeAlternateSources(
  existing: ProvenanceReference[] | undefined,
  extra: ProvenanceReference[]
): ProvenanceReference[] {
  const out: ProvenanceReference[] = [];
  const seen = new Set<string>();
  for (const ref of [...(existing ?? []), ...extra]) {
    const key = `${ref.source_id}:${ref.original_url ?? ref.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

function attachProvenanceToCandidate(
  target: PrevalidatedCandidate,
  extraRefs: ProvenanceReference[]
): PrevalidatedCandidate {
  const merged = mergeAlternateSources(target.alternate_sources, extraRefs);
  const existingMeta = target.metadata ?? {};
  return {
    ...target,
    alternate_sources: merged,
    metadata: {
      ...existingMeta,
      original_url: target.original_url ?? target.url,
      cross_referenced_sources: merged.map((m) => m.source_id).join(", "),
      cross_referenced_urls: merged.map((m) => m.original_url ?? m.url).join(" | "),
    },
  };
}

export type PrevalidatedCandidate = RawCandidate & {
  id: string;
  canonical_url: string;
  freshness_note: string | null;
};

/**
 * Deterministic structural validation: source identity check, URL validation,
 * publication date validation, native-ID & cross-source scholarly deduplication.
 */
export function prevalidateCandidates(
  candidates: RawCandidate[],
  selectedSources: SourceDefinition[],
  auditEntries: SearchAuditEntry[]
): {
  prevalidated: PrevalidatedCandidate[];
  rejected: RejectedCandidateSummary[];
  auditEntries: SearchAuditEntry[];
} {
  const allowedById = new Map(selectedSources.map((s) => [s.id, s]));
  const auditById = new Map(auditEntries.map((a) => [a.source_id, { ...a }]));

  const seenNativeIds = new Set<string>();
  const seenTitles = new Set<string>();
  const seenUrlIndex = new Map<string, number>();
  const seenDoiIndex = new Map<string, number>();
  const seenLitTitleYearIndex = new Map<string, number>();

  const prevalidated: PrevalidatedCandidate[] = [];
  const rejected: RejectedCandidateSummary[] = [];

  for (const c of candidates) {
    const allowedSource = allowedById.get(c.source_id);
    if (!allowedSource || allowedSource.evidence_category !== c.evidence_category) {
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: c.url,
        reason: "Failed source identity validation",
      });
      const a = auditById.get(c.source_id);
      if (a) a.rejected_count += 1;
      continue;
    }

    const originalUrl = c.original_url?.trim() || c.url.trim();
    const canonical = canonicalizeUrl(c.url);
    if (!canonical) {
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: c.url,
        reason: "Invalid or non-HTTP(S) URL",
      });
      const a = auditById.get(c.source_id);
      if (a) a.rejected_count += 1;
      continue;
    }

    const titleFp = normalizeTitleFingerprint(c.title);
    if (!titleFp || c.excerpt.trim().length < 15) {
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: originalUrl,
        reason: "Missing substantive title or excerpt",
      });
      const a = auditById.get(c.source_id);
      if (a) a.rejected_count += 1;
      continue;
    }

    if (isQueryEchoWrapper(c.excerpt)) {
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: originalUrl,
        reason: "Query-echo metadata wrapper is not substantive evidence",
      });
      const a = auditById.get(c.source_id);
      if (a) a.rejected_count += 1;
      continue;
    }

    if (isMetadataOnlyUxCandidate(c)) {
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: originalUrl,
        reason:
          "Metadata-only UX candidate lacks substantive user discussion excerpt",
      });
      const a = auditById.get(c.source_id);
      if (a) a.rejected_count += 1;
      continue;
    }

    const nativeId = extractNativeId(c);
    if (nativeId) {
      const nativeKey = `${c.source_id}:native:${nativeId.toLowerCase()}`;
      if (seenNativeIds.has(nativeKey)) {
        rejected.push({
          source_id: c.source_id,
          title: c.title,
          url: originalUrl,
          reason: "Duplicate source item",
        });
        const a = auditById.get(c.source_id);
        if (a) a.rejected_count += 1;
        continue;
      }
    }

    const { validDate, freshnessNote } = evaluateFreshness(c.published_at);
    const doi = extractCandidateDoi(c, canonical);
    const pubYear = validDate ? validDate.slice(0, 4) : null;
    const isResearchLit =
      c.evidence_category === "authoritative" &&
      c.source_type === "research_literature";
    const litTitleYearKey =
      isResearchLit && pubYear && titleFp.length >= 25 && titleFp.split(" ").length >= 4
        ? `${titleFp}:${pubYear}`
        : null;

    let matchedIndex: number | undefined = seenUrlIndex.get(canonical);
    let matchReason: "url" | "doi" | "title_year" | null =
      matchedIndex !== undefined ? "url" : null;

    if (matchedIndex === undefined && doi) {
      const doiIdx = seenDoiIndex.get(doi);
      if (doiIdx !== undefined) {
        matchedIndex = doiIdx;
        matchReason = "doi";
      }
    }

    if (matchedIndex === undefined && litTitleYearKey) {
      const litIdx = seenLitTitleYearIndex.get(litTitleYearKey);
      if (litIdx !== undefined) {
        const existingCandidate = prevalidated[litIdx];
        const existingDoi = extractCandidateDoi(
          existingCandidate,
          existingCandidate.canonical_url
        );
        // Only merge title+year scholarly records if DOIs do not conflict
        if (!existingDoi || !doi || existingDoi === doi) {
          matchedIndex = litIdx;
          matchReason = "title_year";
        }
      }
    }

    if (matchedIndex !== undefined) {
      const existing = prevalidated[matchedIndex];
      const bothAuthoritative =
        existing.evidence_category === "authoritative" &&
        c.evidence_category === "authoritative";

      if (bothAuthoritative && (matchReason === "doi" || matchReason === "title_year" || matchReason === "url")) {
        if (excerptRichnessScore(c) > excerptRichnessScore(existing)) {
          const carriedRefs = [
            ...(existing.alternate_sources ?? []),
            buildProvenanceRef(existing),
          ];
          const promoted: PrevalidatedCandidate = attachProvenanceToCandidate(
            {
              ...c,
              id: `${c.source_id}-${matchedIndex + 1}`,
              url: canonical,
              original_url: originalUrl,
              canonical_url: canonical,
              published_at: validDate,
              freshness_note: freshnessNote,
              metadata: {
                ...c.metadata,
                original_url: originalUrl,
              },
            },
            carriedRefs
          );

          prevalidated[matchedIndex] = promoted;
          if (nativeId) {
            seenNativeIds.add(`${c.source_id}:native:${nativeId.toLowerCase()}`);
          }
          seenUrlIndex.set(canonical, matchedIndex);
          if (doi) seenDoiIndex.set(doi, matchedIndex);
          if (litTitleYearKey) seenLitTitleYearIndex.set(litTitleYearKey, matchedIndex);

          rejected.push({
            source_id: existing.source_id,
            title: existing.title,
            url: existing.original_url ?? existing.url,
            reason: `Duplicate scholarly artifact (richer excerpt retained from ${c.source_name})`,
          });
          const displacedAudit = auditById.get(existing.source_id);
          if (displacedAudit) displacedAudit.rejected_count += 1;
          continue;
        }

        prevalidated[matchedIndex] = attachProvenanceToCandidate(existing, [
          ...(c.alternate_sources ?? []),
          buildProvenanceRef({ ...c, original_url: originalUrl }),
        ]);
        if (nativeId) {
          seenNativeIds.add(`${c.source_id}:native:${nativeId.toLowerCase()}`);
        }
        seenUrlIndex.set(canonical, matchedIndex);
        if (doi) seenDoiIndex.set(doi, matchedIndex);

        rejected.push({
          source_id: c.source_id,
          title: c.title,
          url: originalUrl,
          reason: `Duplicate scholarly artifact (provenance preserved on ${existing.source_name})`,
        });
        const a = auditById.get(c.source_id);
        if (a) a.rejected_count += 1;
        continue;
      }

      // Exact URL duplicate for UX or mixed sources: preserve secondary reference and drop duplicate
      prevalidated[matchedIndex] = attachProvenanceToCandidate(existing, [
        buildProvenanceRef({ ...c, original_url: originalUrl }),
      ]);
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: originalUrl,
        reason: "Duplicate source item",
      });
      const a = auditById.get(c.source_id);
      if (a) a.rejected_count += 1;
      continue;
    }

    // Only apply per-source title deduplication when no distinct native ID exists
    if (!nativeId && seenTitles.has(`${c.source_id}:${titleFp}`)) {
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: originalUrl,
        reason: "Duplicate source item",
      });
      const a = auditById.get(c.source_id);
      if (a) a.rejected_count += 1;
      continue;
    }

    const slotIdx = prevalidated.length;
    if (nativeId) {
      seenNativeIds.add(`${c.source_id}:native:${nativeId.toLowerCase()}`);
    } else {
      seenTitles.add(`${c.source_id}:${titleFp}`);
    }
    seenUrlIndex.set(canonical, slotIdx);
    if (doi) seenDoiIndex.set(doi, slotIdx);
    if (litTitleYearKey) seenLitTitleYearIndex.set(litTitleYearKey, slotIdx);

    prevalidated.push({
      ...c,
      id: `${c.source_id}-${slotIdx + 1}`,
      url: canonical,
      original_url: originalUrl,
      canonical_url: canonical,
      published_at: validDate,
      freshness_note: freshnessNote,
      metadata: {
        ...c.metadata,
        original_url: originalUrl,
      },
    });
  }

  return {
    prevalidated,
    rejected,
    auditEntries: Array.from(auditById.values()),
  };
}

type SemanticEvalResponse = {
  evaluations?: Array<{
    index: number;
    domain_match: boolean;
    problem_relevant: boolean;
    relationship?: string;
    reject_reason?: string | null;
  }>;
  gap_verdict?: GapVerdict;
  gap_explanation?: string;
  existing_solutions?: string;
  affected_users?: string;
};

export const GLOBAL_EVAL_CAP = 12;
export const PER_SOURCE_EVAL_CAP = 3;
export const CATEGORY_BASE_QUOTA = 6;

const NON_ASCII_CHAR_PATTERN = /[^\x00-\x7F]/;

function isMetadataOnlyContent(
  c: Pick<RawCandidate, "excerpt_kind" | "excerpt">
): boolean {
  return (
    c.excerpt_kind === "metadata_only" ||
    /^Metadata-only\b/i.test(c.excerpt.trim())
  );
}

function extractQuerySignals(
  classification: DomainClassification,
  statement: string,
  category: "authoritative" | "user_experience"
): { phrases: string[]; tokens: string[] } {
  const categoryQueries =
    category === "authoritative"
      ? classification.search_queries.authoritative
      : classification.search_queries.user_experience;
  const fallbackQueries = [
    ...classification.search_queries.authoritative,
    ...classification.search_queries.user_experience,
  ];
  const rawQueries =
    categoryQueries.length > 0
      ? categoryQueries
      : fallbackQueries.length > 0
        ? fallbackQueries
        : statement
          ? [statement]
          : [];

  const phrases: string[] = [];
  const tokenSet = new Set<string>();

  for (const raw of rawQueries) {
    const norm = normalizeTitleFingerprint(raw);
    if (!norm) continue;
    phrases.push(norm);
    for (const tok of norm.split(" ")) {
      if (tok.length >= 2 || NON_ASCII_CHAR_PATTERN.test(tok)) {
        tokenSet.add(tok);
      }
    }
  }

  return { phrases, tokens: Array.from(tokenSet) };
}

function computeLexicalRelevance(
  c: Pick<PrevalidatedCandidate, "title" | "excerpt" | "excerpt_kind">,
  phrases: string[],
  tokens: string[]
): number {
  if (tokens.length === 0) return 0;

  const titleNorm = normalizeTitleFingerprint(c.title);
  // Never treat metadata-only boilerplate wrapper text as substantive body relevance
  const bodyNorm = isMetadataOnlyContent(c)
    ? ""
    : normalizeTitleFingerprint(c.excerpt);
  const haystack = bodyNorm ? `${titleNorm} ${bodyNorm}` : titleNorm;
  if (!haystack) return 0;

  const haystackTokens = new Set(haystack.split(" ").filter(Boolean));
  let matchedTokens = 0;
  for (const tok of tokens) {
    if (haystackTokens.has(tok) || (tok.length >= 4 && haystack.includes(tok))) {
      matchedTokens += 1;
    }
  }

  let phraseHits = 0;
  for (const phrase of phrases) {
    if (phrase.includes(" ") && haystack.includes(phrase)) {
      phraseHits += 1;
    }
  }

  return matchedTokens / tokens.length + Math.min(phraseHits, 2) * 0.25;
}

function parseTimestampOrNegInf(publishedAt: string | null): number {
  if (!publishedAt) return Number.NEGATIVE_INFINITY;
  const ts = Date.parse(publishedAt);
  return Number.isNaN(ts) ? Number.NEGATIVE_INFINITY : ts;
}

function getEngagementValue(
  c: Pick<RawCandidate, "points" | "num_comments">
): number {
  const points = typeof c.points === "number" && Number.isFinite(c.points) ? c.points : 0;
  const comments =
    typeof c.num_comments === "number" && Number.isFinite(c.num_comments)
      ? c.num_comments
      : 0;
  return points + comments * 2;
}

type RankedPrevalidated = {
  candidate: PrevalidatedCandidate;
  originalIndex: number;
  contentTier: number;
  lexicalRelevance: number;
  timestamp: number;
  engagement: number;
  hnStoryTieBreaker: number;
};

function compareRankedCandidates(
  a: RankedPrevalidated,
  b: RankedPrevalidated
): number {
  // 1. Content availability (substantive body/abstract/structured > metadata-only)
  if (a.contentTier !== b.contentTier) {
    return b.contentTier - a.contentTier;
  }
  // 2. Lexical relevance to pipeline search queries
  const relDiff = b.lexicalRelevance - a.lexicalRelevance;
  if (Math.abs(relDiff) > 1e-9) {
    return relDiff;
  }
  // 3. For same-HN-thread tie-breaking when both are substantive, prefer story over comment
  if (a.hnStoryTieBreaker !== b.hnStoryTieBreaker) {
    return b.hnStoryTieBreaker - a.hnStoryTieBreaker;
  }
  // 4. Recency (when dates are available; missing dates never cause rejection)
  if (a.timestamp !== b.timestamp) {
    return b.timestamp - a.timestamp;
  }
  // 5. Source-provided engagement (no artificial default when absent/zero)
  if (a.engagement !== b.engagement) {
    return b.engagement - a.engagement;
  }
  // 6. Deterministic original retrieval order
  return a.originalIndex - b.originalIndex;
}

function rankAndCapSourceBucket(
  sourceId: string,
  items: RankedPrevalidated[]
): PrevalidatedCandidate[] {
  const sorted = [...items].sort(compareRankedCandidates);

  if (sourceId !== "hacker_news") {
    return sorted.slice(0, PER_SOURCE_EVAL_CAP).map((r) => r.candidate);
  }

  // Conservative HN thread-concentration guard: allow at most 1 representative per
  // known thread_id (preferring substantive story, else strongest substantive comment)
  // while leaving unlinked items (thread_id === null) independent.
  const seenThreads = new Set<string>();
  const selected: PrevalidatedCandidate[] = [];

  for (const entry of sorted) {
    if (selected.length >= PER_SOURCE_EVAL_CAP) break;
    const rawThread = entry.candidate.metadata?.thread_id;
    const threadId =
      typeof rawThread === "string" && rawThread.trim()
        ? rawThread.trim()
        : null;

    if (threadId) {
      if (seenThreads.has(threadId)) continue;
      seenThreads.add(threadId);
    }

    selected.push(entry.candidate);
  }

  return selected;
}

function buildCategoryRoundRobinQueue(
  items: PrevalidatedCandidate[],
  originalIndices: Map<PrevalidatedCandidate, number>,
  phrases: string[],
  tokens: string[]
): PrevalidatedCandidate[] {
  if (items.length === 0) return [];

  const buckets = new Map<string, RankedPrevalidated[]>();
  const sourceOrder: string[] = [];

  for (const c of items) {
    let bucket = buckets.get(c.source_id);
    if (!bucket) {
      bucket = [];
      buckets.set(c.source_id, bucket);
      sourceOrder.push(c.source_id);
    }
    const contentTier = isMetadataOnlyContent(c) ? 0 : 1;
    const hnStoryTieBreaker =
      c.source_id === "hacker_news" &&
      contentTier > 0 &&
      c.metadata?.item_type === "story"
        ? 1
        : 0;

    bucket.push({
      candidate: c,
      originalIndex: originalIndices.get(c) ?? 0,
      contentTier,
      lexicalRelevance: computeLexicalRelevance(c, phrases, tokens),
      timestamp: parseTimestampOrNegInf(c.published_at),
      engagement: getEngagementValue(c),
      hnStoryTieBreaker,
    });
  }

  const perSourceQueues = sourceOrder.map((srcId) =>
    rankAndCapSourceBucket(srcId, buckets.get(srcId)!)
  );

  const ordered: PrevalidatedCandidate[] = [];
  for (let round = 0; round < PER_SOURCE_EVAL_CAP; round += 1) {
    for (const queue of perSourceQueues) {
      if (round < queue.length) {
        ordered.push(queue[round]);
      }
    }
  }

  return ordered;
}

/**
 * Deterministically ranks prevalidated candidates within each source, guards against
 * HN thread concentration, performs source-level round-robin selection per category,
 * and allocates the 12-slot budget symmetrically (6 authoritative + 6 UX with unused
 * capacity reallocation).
 */
export function selectBalancedEvalCandidates(
  candidates: PrevalidatedCandidate[],
  classification: DomainClassification,
  statement = ""
): {
  selected: PrevalidatedCandidate[];
  skipped: PrevalidatedCandidate[];
} {
  if (candidates.length === 0) {
    return { selected: [], skipped: [] };
  }

  const originalIndices = new Map<PrevalidatedCandidate, number>();
  const authItems: PrevalidatedCandidate[] = [];
  const uxItems: PrevalidatedCandidate[] = [];

  candidates.forEach((c, idx) => {
    originalIndices.set(c, idx);
    if (c.evidence_category === "authoritative") {
      authItems.push(c);
    } else {
      uxItems.push(c);
    }
  });

  const authSignals = extractQuerySignals(
    classification,
    statement,
    "authoritative"
  );
  const uxSignals = extractQuerySignals(
    classification,
    statement,
    "user_experience"
  );

  const authQueue = buildCategoryRoundRobinQueue(
    authItems,
    originalIndices,
    authSignals.phrases,
    authSignals.tokens
  );
  const uxQueue = buildCategoryRoundRobinQueue(
    uxItems,
    originalIndices,
    uxSignals.phrases,
    uxSignals.tokens
  );

  let authCount = Math.min(CATEGORY_BASE_QUOTA, authQueue.length);
  let uxCount = Math.min(CATEGORY_BASE_QUOTA, uxQueue.length);
  let spare = GLOBAL_EVAL_CAP - (authCount + uxCount);

  if (spare > 0 && authQueue.length > authCount) {
    const extraAuth = Math.min(spare, authQueue.length - authCount);
    authCount += extraAuth;
    spare -= extraAuth;
  }

  if (spare > 0 && uxQueue.length > uxCount) {
    const extraUx = Math.min(spare, uxQueue.length - uxCount);
    uxCount += extraUx;
  }

  const selected = [
    ...authQueue.slice(0, authCount),
    ...uxQueue.slice(0, uxCount),
  ];
  const selectedSet = new Set(selected);
  const skipped = candidates.filter((c) => !selectedSet.has(c));

  return { selected, skipped };
}

/**
 * Semantic validation and grounded synthesis over candidate titles AND excerpts.
 * Strictly separates authoritative evidence from user-experience evidence and
 * rejects keyword-only / homonym false positives.
 */
export async function validateAndSynthesizeEvidence(
  statement: string,
  classification: DomainClassification,
  candidates: PrevalidatedCandidate[],
  auditEntries: SearchAuditEntry[],
  priorRejected: RejectedCandidateSummary[]
): Promise<{
  accepted: ValidatedEvidence[];
  rejected: RejectedCandidateSummary[];
  auditEntries: SearchAuditEntry[];
  gapVerdict: GapVerdict;
  gapExplanation: string;
  existingSolutions: string;
  affectedUsers: string;
}> {
  if (candidates.length === 0) {
    return {
      accepted: [],
      rejected: priorRejected,
      auditEntries,
      gapVerdict: "insufficient_evidence",
      gapExplanation:
        "No candidate sources matched the search queries across the selected domain sources.",
      existingSolutions: "unknown",
      affectedUsers: "insufficient evidence",
    };
  }

  const auditById = new Map(auditEntries.map((a) => [a.source_id, { ...a }]));

  const { selected: evalCandidates, skipped } = selectBalancedEvalCandidates(
    candidates,
    classification,
    statement
  );

  for (const skippedCandidate of skipped) {
    const audit = auditById.get(skippedCandidate.source_id);
    if (audit) audit.skipped_count = (audit.skipped_count ?? 0) + 1;
  }

  const candidateBlock = evalCandidates
    .map((c, i) => {
      const shortExcerpt =
        c.excerpt.length > 220 ? `${c.excerpt.slice(0, 219)}…` : c.excerpt;
      const provenance = c.excerpt_kind ?? "unspecified";
      const limitationNote = c.content_limitation
        ? ` | limitation="${c.content_limitation}"`
        : "";
      return `[${i}] ${c.source_name} (${c.evidence_category}) | provenance=${provenance}${limitationNote} | ${c.published_at?.slice(0, 10) ?? "unknown"} | title="${c.title}" | excerpt="${shortExcerpt}"`;
    })
    .join("\n");

  const prompt = `You are a strict evidence validator.
User problem statement: ${JSON.stringify(statement)}
Classified domain: ${classification.domain}${classification.subdomain ? ` / ${classification.subdomain}` : ""} (geography: ${classification.geographic_context})

Below are candidate sources retrieved from domain-specific APIs. Evaluate EACH candidate using BOTH its title AND its excerpt, respecting provenance.

STRICT VALIDATION RULES:
1. REJECT homonyms or off-domain keyword collisions (e.g., cooking/recipe "chicken stock" for "stock market"; unrelated software CI tools for "healthcare diagnostics"). Set "domain_match": false.
2. REJECT candidates that have NO meaningful topical connection to the problem area. However, DO accept domain-relevant sources that address core subtopics of the problem (e.g., T+1 settlement rules or dividend tracking questions for a stock-settlement & dividend tracking problem; property title/encumbrance/deed disputes for a land-ownership portal problem).
3. Pay strict attention to provenance=metadata_only: those items lack full filing bodies, abstracts, or post text. NEVER accept a metadata_only item as user_experience evidence, and REJECT any metadata_only authoritative item whose title alone does not clearly prove direct topical relevance (e.g., generic conference slides or vague filing headers). If accepting an authoritative metadata_only item on a clear title, state in "relationship" that only title/metadata was retrieved.
4. For accepted items (BOTH domain_match=true AND problem_relevant=true), state a concise "relationship" grounded ONLY in the candidate's title and retrieved excerpt.
5. Distinguish authoritative evidence (official rules, filings, research studies) from user-experience evidence (complaints, Q&A, developer issues):
   - Do NOT treat authoritative publications as proof of user frustration unless user-experience sources or the study itself explicitly document user pain.
   - Do NOT treat anonymous forum posts as verified regulatory/factual authority.
6. Set "gap_verdict":
   - If ZERO user_experience candidates are accepted (authoritative-only or empty), you MUST set "gap_verdict": "insufficient_evidence". Authoritative evidence alone NEVER confirms a market gap or validated UX demand.
   - Set "gap_found" ONLY when accepted user_experience evidence directly indicates recurring friction or unmet user needs.
   - Set "well_served" ONLY when accepted user_experience evidence clearly shows existing tools/processes adequately solve the problem.
7. Never invent competitors, statistics, or user segments not present in the accepted excerpts.
8. In "gap_explanation", NEVER mention raw candidate index numbers (e.g. "indices 7,8"). Refer to sources by their publication/platform name or title. If at least one candidate is accepted yet "gap_verdict" is "insufficient_evidence", explain briefly what the accepted sources cover and what specific claim or UX evidence remains unverified.

CANDIDATES:
${candidateBlock}

Respond with ONLY a JSON object:
{
  "evaluations": [
    {
      "index": 0,
      "domain_match": boolean,
      "problem_relevant": boolean,
      "relationship": "1 sentence grounded in title/excerpt, or empty string if rejected",
      "reject_reason": "short reason if rejected, else null"
    }
  ],
  "gap_verdict": "gap_found | well_served | insufficient_evidence",
  "gap_explanation": "grounded summary citing accepted evidence, or clear explanation of why evidence is insufficient",
  "existing_solutions": "tools/processes/institutions mentioned in accepted sources, or 'unknown'",
  "affected_users": "user groups evidenced in accepted sources, or 'insufficient evidence'"
}`;

  const parsed = await callGroqJson<SemanticEvalResponse>(prompt, {
    temperature: 0.1,
    maxTokens: 2200,
  });

  const evalByIndex = new Map<
    number,
    NonNullable<SemanticEvalResponse["evaluations"]>[number]
  >();
  for (const ev of parsed.evaluations ?? []) {
    if (typeof ev?.index === "number" && !evalByIndex.has(ev.index)) {
      evalByIndex.set(ev.index, ev);
    }
  }

  const accepted: ValidatedEvidence[] = [];
  const rejected: RejectedCandidateSummary[] = [...priorRejected];

  evalCandidates.forEach((c, idx) => {
    const ev = evalByIndex.get(idx);
    const metadataOnlyUx = isMetadataOnlyUxCandidate(c);
    const isAccepted = Boolean(
      !metadataOnlyUx && ev && ev.domain_match && ev.problem_relevant
    );
    const audit = auditById.get(c.source_id);

    if (isAccepted && ev) {
      accepted.push({
        source_id: c.source_id,
        source_name: c.source_name,
        source_type: c.source_type,
        evidence_category: c.evidence_category,
        credibility: c.credibility,
        url: c.url,
        original_url: c.original_url,
        title: c.title,
        excerpt: c.excerpt,
        excerpt_kind: c.excerpt_kind,
        content_limitation: c.content_limitation,
        published_at: c.published_at,
        points: c.points,
        num_comments: c.num_comments,
        metadata: c.metadata,
        alternate_sources: c.alternate_sources,
        id: c.id,
        relationship:
          ev.relationship?.trim() ||
          `Relevant ${c.evidence_category.replace("_", " ")} source from ${c.source_name}.`,
        freshness_note: c.freshness_note,
      });
      if (audit) audit.accepted_count += 1;
    } else {
      rejected.push({
        source_id: c.source_id,
        title: c.title,
        url: c.url,
        reason: metadataOnlyUx
          ? "Metadata-only record cannot become accepted UX evidence without substantive user discussion text"
          : ev?.reject_reason?.trim() ||
            "Rejected as irrelevant to classified domain or specific problem",
      });
      if (audit) audit.rejected_count += 1;
    }
  });

  const acceptedUxCount = accepted.filter(
    (e) => e.evidence_category === "user_experience"
  ).length;

  const gapVerdict: GapVerdict =
    accepted.length === 0 || acceptedUxCount === 0
      ? "insufficient_evidence"
      : parsed.gap_verdict === "gap_found" ||
          parsed.gap_verdict === "well_served" ||
          parsed.gap_verdict === "insufficient_evidence"
        ? parsed.gap_verdict
        : "insufficient_evidence";

  const rawExplanation = parsed.gap_explanation?.trim() || "insufficient evidence";
  const gapExplanation =
    accepted.length === 0
      ? "Candidate sources were retrieved, but none passed domain and problem-relevance validation."
      : acceptedUxCount === 0
        ? `${rawExplanation} (Authoritative context only; no validated user-experience evidence is available to confirm user frustration or a market gap.)`
        : rawExplanation;

  return {
    accepted,
    rejected,
    auditEntries: Array.from(auditById.values()),
    gapVerdict,
    gapExplanation,
    existingSolutions:
      accepted.length === 0
        ? "unknown"
        : parsed.existing_solutions?.trim() || "unknown",
    affectedUsers:
      accepted.length === 0
        ? "insufficient evidence"
        : parsed.affected_users?.trim() || "insufficient evidence",
  };
}
