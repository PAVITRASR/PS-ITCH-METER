import { decodeHtmlEntities, normalizeDoi } from "./adapters/http";
import { isCommunityOrReviewUrl } from "./adapters/webSearch";
import { callGroqJson } from "./groqClient";
import type {
  DomainClassification,
  ExcerptKind,
  ExistingSolutionItem,
  GapVerdict,
  ProvenanceReference,
  RawCandidate,
  RejectedCandidateSummary,
  SearchAuditEntry,
  SourceDefinition,
  UnmetPainItem,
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

const ELDERLY_COHORT_RE =
  /\b(elderly|geriatric|seniors?|older\s+adults?|aging|nursing\s+homes?|dementia|alzheimer)\b/i;
const PEDIATRIC_COHORT_RE =
  /\b(pediatric|paediatric|infants?|neonates?|neonatal|newborns?|toddlers?|adolescents?|childhood|children)\b/i;
const ANIMAL_COHORT_RE =
  /\b(veterinary|canine|feline|equine|bovine|porcine|mice|murine|rats|zebrafish)\b/i;
const HUMAN_COHORT_RE =
  /\b(patients?|elderly|pediatric|adults?|hospital|clinical|medication|caregivers?)\b/i;

/**
 * Deterministically rejects metadata-only records (no abstract/body text) whose
 * title indicates an incompatible target population or clinical cohort.
 */
export function hasMetadataOnlyPopulationMismatch(
  statement: string,
  c: Pick<RawCandidate, "excerpt_kind" | "title">
): boolean {
  if (c.excerpt_kind !== "metadata_only") return false;
  const st = statement.trim();
  const title = c.title.trim();
  if (!st || !title) return false;

  const stElderly = ELDERLY_COHORT_RE.test(st);
  const stPediatric = PEDIATRIC_COHORT_RE.test(st);
  const titleElderly = ELDERLY_COHORT_RE.test(title);
  const titlePediatric = PEDIATRIC_COHORT_RE.test(title);

  if (stElderly && !stPediatric && titlePediatric && !titleElderly) return true;
  if (stPediatric && !stElderly && titleElderly && !titlePediatric) return true;

  const stHuman = HUMAN_COHORT_RE.test(st);
  const stAnimal = ANIMAL_COHORT_RE.test(st);
  const titleAnimal = ANIMAL_COHORT_RE.test(title);
  const titleHuman = HUMAN_COHORT_RE.test(title);

  if (stHuman && !stAnimal && titleAnimal && !titleHuman) return true;

  return false;
}

/**
 * Strips leaked internal validator index references (`#3`, `#8`, `[3]`, `indices 7,8`, etc.).
 */
export function stripInternalCandidateIndices(text: string): string {
  return text
    .replace(
      /\(\s*(?:(?:#|candidate\s*#?|source\s*#?|item\s*#?|index|indices)\s*\d+(?:\s*[,;&-]\s*(?:#|candidate\s*#?|source\s*#?|item\s*#?)?\d+)*)\s*\)/gi,
      ""
    )
    .replace(/\[\s*\d+\s*\]/g, "")
    .replace(/\b(?:candidate|source|item|evidence)\s*#\d+\b/gi, "")
    .replace(/\b(?:indices|index)\s+\d+(?:\s*(?:,|and|&|-)\s*\d+)*\b/gi, "")
    .replace(/(^|[\s(,:;])#\d+\b/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,\s*,+/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export const AUTHORITATIVE_ONLY_DISCLAIMER =
  "(Authoritative context only; no validated user-experience evidence is available to confirm user frustration or a market gap.)";

export function isDisallowedExistingSolutionUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return true;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === "github.com" ||
      host === "www.github.com" ||
      host === "gist.github.com"
    ) {
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (
        (segments.length === 1 &&
          /^(?:issues|pulls?|discussions)$/i.test(segments[0])) ||
        (segments.length >= 3 &&
          /^(?:issues|pulls?|discussions)$/i.test(segments[2]))
      ) {
        return true;
      }
    }
    if (isCommunityOrReviewUrl(rawUrl)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function isBugOrIssueReportTitle(rawText: string): boolean {
  const text = rawText.trim();
  if (!text) return false;
  return (
    /^\[?(?:bug|fix|hotfix|issue|pr|regression)\b[\s:\]]/i.test(text) ||
    /\b(?:issue|pull\s*request|pr)\s*#\d+\b/i.test(text) ||
    /\s#\d{2,}\b/.test(text) ||
    /\b(?:build|compile|runtime|server|deployment|hydration|cache|preview)\s+errors?\b(?:\s*$|\s*[:(-]|\s+(?:on|in|with|when|after|during|from)\b)/i.test(
      text
    ) ||
    /\b(?:typeerror|referenceerror|syntaxerror|rangeerror)\s*:/i.test(text) ||
    /\b(?:403|404|500|502|503|504)\s+(?:internal\s+server\s+error|bad\s+gateway|gateway\s+timeout|not\s+found|error)\b/i.test(
      text
    ) ||
    /\breturns?\s+stale\b/i.test(text) ||
    /\bx-vercel-cache\b/i.test(text) ||
    /\bfails?\s+to\s+(?:build|deploy|compile|start|render|load|work|connect)\b/i.test(
      text
    ) ||
    /\bthrows?\s+(?:an?\s+)?(?:error|exception)\b/i.test(text) ||
    /^(?:why\s+does|how\s+to\s+fix|unable\s+to)\b/i.test(text)
  );
}

export function filterValidExistingSolutionItems(
  items: ExistingSolutionItem[],
  acceptedByUrl?: Map<string, ValidatedEvidence>
): ExistingSolutionItem[] {
  const out: ExistingSolutionItem[] = [];
  for (const item of items) {
    const name = stripInternalCandidateIndices(item.name.trim());
    const summary = stripInternalCandidateIndices(item.summary.trim());
    if (!name || !summary || isBugOrIssueReportTitle(name)) continue;

    const cleanUrls: string[] = [];
    const seen = new Set<string>();
    for (const rawUrl of item.source_urls) {
      const trimmed = rawUrl.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      if (isDisallowedExistingSolutionUrl(trimmed)) continue;

      if (acceptedByUrl && acceptedByUrl.size > 0) {
        const canon = canonicalizeUrl(trimmed);
        const acceptedItem =
          acceptedByUrl.get(trimmed) ??
          (canon ? acceptedByUrl.get(canon) : undefined);
        if (!acceptedItem) continue;
        if (
          acceptedItem.source_id === "github_issues" ||
          (acceptedItem.source_id === "web_search" &&
            acceptedItem.evidence_category === "user_experience") ||
          isBugOrIssueReportTitle(acceptedItem.title)
        ) {
          continue;
        }
      }

      seen.add(trimmed);
      cleanUrls.push(trimmed);
    }

    if (cleanUrls.length === 0) continue;
    out.push({
      ...item,
      name,
      summary,
      source_urls: cleanUrls,
    });
  }
  return out;
}

export function sanitizeGapExplanation(
  rawText: string,
  gapVerdict: GapVerdict,
  acceptedUxCount: number
): string {
  const hasAuthDisclaimer = rawText.includes(AUTHORITATIVE_ONLY_DISCLAIMER);
  const bodyWithoutDisclaimer = hasAuthDisclaimer
    ? rawText.replace(AUTHORITATIVE_ONLY_DISCLAIMER, "").trim()
    : rawText;

  let cleaned = stripInternalCandidateIndices(bodyWithoutDisclaimer);

  if (acceptedUxCount === 0 && cleaned) {
    cleaned = cleaned.replace(
      /\b(?:accepted|validated|strong|direct|these|the)?\s*user[-\s]experience\s+(?:evidence|complaints?|discussions?|feedback|posts?)\b/gi,
      "authoritative/web context"
    );
    cleaned = cleaned.replace(/^[a-z]/, (ch) => ch.toUpperCase());
  }

  if (
    gapVerdict === "insufficient_evidence" &&
    /\b(?:confirms?\s+(?:a\s+)?(?:market\s+)?gap|clear\s+(?:market\s+)?gap\s+exists|strong\s+unmet\s+demand|well[-\s]evidenced\s+gap)\b/i.test(
      cleaned
    ) &&
    !/\b(?:insufficient|cannot\s+confirm|not\s+confirm|no\s+validated)\b/i.test(
      cleaned
    )
  ) {
    cleaned = cleaned
      .replace(
        /\bconfirms?\s+(?:a\s+)?(?:market\s+)?gap\b/gi,
        "notes topic context (without verified UX demand)"
      )
      .replace(
        /\bclear\s+(?:market\s+)?gap\s+exists\b/gi,
        "topic context exists without verified UX evidence"
      )
      .replace(/\bstrong\s+unmet\s+demand\b/gi, "unverified potential demand")
      .replace(/\bwell[-\s]evidenced\s+gap\b/gi, "unverified problem context");
    cleaned = `Insufficient validated UX evidence to confirm a market gap. ${cleaned}`;
  }

  const finalBody =
    cleaned.replace(/\s{2,}/g, " ").trim() || "insufficient evidence";
  return hasAuthDisclaimer
    ? `${finalBody} ${AUTHORITATIVE_ONLY_DISCLAIMER}`
    : finalBody;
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

function isWebSearchCommunityCandidate(
  allowedSource: SourceDefinition,
  c: RawCandidate
): boolean {
  return (
    allowedSource.id === "web_search" &&
    c.evidence_category === "user_experience" &&
    c.metadata?.web_role === "community_review" &&
    isCommunityOrReviewUrl(c.url)
  );
}

function isGithubUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase();
    return (
      host === "github.com" ||
      host === "www.github.com" ||
      host === "gist.github.com"
    );
  } catch {
    return false;
  }
}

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

  for (const rawCandidate of candidates) {
    const decodedTitle = decodeHtmlEntities(rawCandidate.title)
      .replace(/\s+/g, " ")
      .trim();
    const c: RawCandidate =
      decodedTitle !== rawCandidate.title
        ? { ...rawCandidate, title: decodedTitle }
        : rawCandidate;
    const allowedSource = allowedById.get(c.source_id);
    const categoryAllowed =
      Boolean(allowedSource) &&
      (allowedSource!.evidence_category === c.evidence_category ||
        isWebSearchCommunityCandidate(allowedSource!, c));
    if (!categoryAllowed) {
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
  existing_solution_items?: Array<{
    name?: string;
    coverage?: string;
    summary?: string;
    source_urls?: unknown;
  }>;
  unmet_pain_items?: Array<{
    theme?: string;
    summary?: string;
    severity?: string;
    source_urls?: unknown;
  }>;
};

export const GLOBAL_EVAL_CAP = 18;
export const PER_SOURCE_EVAL_CAP = 3;
export const WEB_SEARCH_EVAL_CAP = 8;
export const GITHUB_REPOS_CAP_WITH_WEB = 2;
export const AUTH_BASE_QUOTA = 10;
export const UX_BASE_QUOTA = 8;
export const CATEGORY_BASE_QUOTA = AUTH_BASE_QUOTA;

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
      ? [
          ...classification.search_queries.authoritative,
          ...(classification.search_queries.direct ?? []),
          ...(classification.search_queries.adjacent ?? []),
        ]
      : [
          ...classification.search_queries.user_experience,
          ...(classification.search_queries.complaints ?? []),
        ];
  const fallbackQueries = [
    ...classification.search_queries.authoritative,
    ...classification.search_queries.user_experience,
    ...(classification.search_queries.direct ?? []),
    ...(classification.search_queries.adjacent ?? []),
    ...(classification.search_queries.complaints ?? []),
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
  webMirrorTier: number;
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
  // 2. Inside web_search, prefer web store/SaaS/product/review pages over GitHub mirrors
  if (a.webMirrorTier !== b.webMirrorTier) {
    return b.webMirrorTier - a.webMirrorTier;
  }
  // 3. Lexical relevance to pipeline search queries
  const relDiff = b.lexicalRelevance - a.lexicalRelevance;
  if (Math.abs(relDiff) > 1e-9) {
    return relDiff;
  }
  // 4. For same-HN-thread tie-breaking when both are substantive, prefer story over comment
  if (a.hnStoryTieBreaker !== b.hnStoryTieBreaker) {
    return b.hnStoryTieBreaker - a.hnStoryTieBreaker;
  }
  // 5. Recency (when dates are available; missing dates never cause rejection)
  if (a.timestamp !== b.timestamp) {
    return b.timestamp - a.timestamp;
  }
  // 6. Source-provided engagement (no artificial default when absent/zero)
  if (a.engagement !== b.engagement) {
    return b.engagement - a.engagement;
  }
  // 7. Deterministic original retrieval order
  return a.originalIndex - b.originalIndex;
}

function rankAndCapSourceBucket(
  sourceId: string,
  items: RankedPrevalidated[],
  cap = PER_SOURCE_EVAL_CAP
): PrevalidatedCandidate[] {
  const sorted = [...items].sort(compareRankedCandidates);

  if (sourceId !== "hacker_news") {
    return sorted.slice(0, cap).map((r) => r.candidate);
  }

  // Conservative HN thread-concentration guard: allow at most 1 representative per
  // known thread_id (preferring substantive story, else strongest substantive comment)
  // while leaving unlinked items (thread_id === null) independent.
  const seenThreads = new Set<string>();
  const selected: PrevalidatedCandidate[] = [];

  for (const entry of sorted) {
    if (selected.length >= cap) break;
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
  tokens: string[],
  prioritizeToolsOverScholarly = false
): PrevalidatedCandidate[] {
  if (items.length === 0) return [];

  const hasNonGithubWeb = items.some(
    (c) => c.source_id === "web_search" && !isGithubUrl(c.url)
  );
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
    const webMirrorTier =
      c.source_id === "web_search" && isGithubUrl(c.url) ? -1 : 0;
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
      webMirrorTier,
      lexicalRelevance: computeLexicalRelevance(c, phrases, tokens),
      timestamp: parseTimestampOrNegInf(c.published_at),
      engagement: getEngagementValue(c),
      hnStoryTieBreaker,
    });
  }

  let orderedSources: string[];
  if (prioritizeToolsOverScholarly) {
    // Product/tool-focused technology queries: web_search -> github_repos -> other -> openalex
    const toolPriority = new Map<string, number>([
      ["web_search", 0],
      ["github_repos", 1],
      ["openalex", 3],
    ]);
    orderedSources = [...sourceOrder].sort((a, b) => {
      const pa = toolPriority.get(a) ?? 2;
      const pb = toolPriority.get(b) ?? 2;
      return pa !== pb ? pa - pb : sourceOrder.indexOf(a) - sourceOrder.indexOf(b);
    });
  } else if (hasNonGithubWeb) {
    orderedSources = [
      ...sourceOrder.filter((id) => id !== "github_repos"),
      ...sourceOrder.filter((id) => id === "github_repos"),
    ];
  } else {
    orderedSources = sourceOrder;
  }

  const perSourceQueues = orderedSources.map((srcId) => {
    const cap =
      srcId === "web_search"
        ? WEB_SEARCH_EVAL_CAP
        : hasNonGithubWeb && srcId === "github_repos"
          ? GITHUB_REPOS_CAP_WITH_WEB
          : PER_SOURCE_EVAL_CAP;
    return {
      srcId,
      queue: rankAndCapSourceBucket(srcId, buckets.get(srcId)!, cap),
    };
  });
  const maxRounds = Math.max(
    PER_SOURCE_EVAL_CAP,
    ...perSourceQueues.map((entry) => entry.queue.length)
  );

  // For technology queries, prioritize web_search + github_repos (with web_search ahead
  // of github_repos) before OpenAlex scholarly papers consume slots.
  if (prioritizeToolsOverScholarly && buckets.has("openalex")) {
    const nonOpenAlexQueues = perSourceQueues
      .filter((entry) => entry.srcId !== "openalex")
      .map((entry) => entry.queue);
    const oaQueue =
      perSourceQueues.find((entry) => entry.srcId === "openalex")?.queue ?? [];

    const ordered: PrevalidatedCandidate[] = [];
    for (let round = 0; round < maxRounds; round += 1) {
      for (const queue of nonOpenAlexQueues) {
        if (round < queue.length) {
          ordered.push(queue[round]);
        }
      }
    }
    ordered.push(...oaQueue);
    return ordered;
  }

  // When non-GitHub web_search results coexist with github_repos, give web_search
  // dedicated round-robin priority before github_repos claims remaining slots.
  const ordered: PrevalidatedCandidate[] = [];
  if (hasNonGithubWeb && buckets.has("github_repos")) {
    const nonGithubQueues = perSourceQueues
      .filter((entry) => entry.srcId !== "github_repos")
      .map((entry) => entry.queue);
    const ghQueue =
      perSourceQueues.find((entry) => entry.srcId === "github_repos")?.queue ??
      [];

    for (let round = 0; round < maxRounds; round += 1) {
      for (const queue of nonGithubQueues) {
        if (round < queue.length) {
          ordered.push(queue[round]);
        }
      }
    }
    ordered.push(...ghQueue);
    return ordered;
  }

  for (let round = 0; round < maxRounds; round += 1) {
    for (const entry of perSourceQueues) {
      if (round < entry.queue.length) {
        ordered.push(entry.queue[round]);
      }
    }
  }

  return ordered;
}

/**
 * Deterministically ranks prevalidated candidates within each source, guards against
 * HN thread concentration, performs source-level round-robin selection per category,
 * and allocates the 18-slot budget (10 authoritative + 8 UX with unused capacity reallocation).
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

  const prioritizeToolsOverScholarly =
    classification.domain === "technology" ||
    authItems.some(
      (c) => c.source_id === "web_search" || c.source_id === "github_repos"
    );
  const authQueue = buildCategoryRoundRobinQueue(
    authItems,
    originalIndices,
    authSignals.phrases,
    authSignals.tokens,
    prioritizeToolsOverScholarly
  );
  const uxQueue = buildCategoryRoundRobinQueue(
    uxItems,
    originalIndices,
    uxSignals.phrases,
    uxSignals.tokens,
    false
  );

  let authCount = Math.min(AUTH_BASE_QUOTA, authQueue.length);
  let uxCount = Math.min(UX_BASE_QUOTA, uxQueue.length);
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

function buildAcceptedItemLookup(
  items: ValidatedEvidence[]
): Map<string, ValidatedEvidence> {
  const map = new Map<string, ValidatedEvidence>();
  for (const item of items) {
    if (item.url) {
      map.set(item.url, item);
      const canon = canonicalizeUrl(item.url);
      if (canon) map.set(canon, item);
    }
    if (item.original_url) {
      map.set(item.original_url, item);
      const canonOrig = canonicalizeUrl(item.original_url);
      if (canonOrig && !map.has(canonOrig)) map.set(canonOrig, item);
    }
  }
  return map;
}

function buildAcceptedUrlLookup(items: ValidatedEvidence[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of items) {
    if (item.url) {
      map.set(item.url, item.url);
      const canon = canonicalizeUrl(item.url);
      if (canon) map.set(canon, item.url);
    }
    if (item.original_url) {
      map.set(item.original_url, item.url);
      const canonOrig = canonicalizeUrl(item.original_url);
      if (canonOrig && !map.has(canonOrig)) map.set(canonOrig, item.url);
    }
  }
  return map;
}

function filterGroundedUrls(
  rawUrls: unknown,
  allowedLookup: Map<string, string>
): string[] {
  if (!Array.isArray(rawUrls) || allowedLookup.size === 0) return [];
  const grounded: string[] = [];
  const seen = new Set<string>();

  for (const entry of rawUrls) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const matched =
      allowedLookup.get(trimmed) ??
      (() => {
        const canon = canonicalizeUrl(trimmed);
        return canon ? allowedLookup.get(canon) : undefined;
      })();
    if (!matched || seen.has(matched)) continue;
    seen.add(matched);
    grounded.push(matched);
  }

  return grounded;
}

function sanitizeExistingSolutionItems(
  rawItems: SemanticEvalResponse["existing_solution_items"],
  acceptedLookup: Map<string, string>,
  acceptedItemLookup?: Map<string, ValidatedEvidence>
): ExistingSolutionItem[] {
  if (!Array.isArray(rawItems) || acceptedLookup.size === 0) return [];
  const out: ExistingSolutionItem[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const summary = typeof item.summary === "string" ? item.summary.trim() : "";
    const sourceUrls = filterGroundedUrls(item.source_urls, acceptedLookup);
    if (!name || !summary || sourceUrls.length === 0) continue;

    const coverage: ExistingSolutionItem["coverage"] =
      item.coverage === "direct" ||
      item.coverage === "adjacent" ||
      item.coverage === "open_source"
        ? item.coverage
        : "direct";

    out.push({ name, coverage, summary, source_urls: sourceUrls });
  }

  return filterValidExistingSolutionItems(out, acceptedItemLookup);
}

function sanitizeUnmetPainItems(
  rawItems: SemanticEvalResponse["unmet_pain_items"],
  acceptedUxLookup: Map<string, string>
): UnmetPainItem[] {
  if (!Array.isArray(rawItems) || acceptedUxLookup.size === 0) return [];
  const out: UnmetPainItem[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const theme = typeof item.theme === "string" ? item.theme.trim() : "";
    const summary = typeof item.summary === "string" ? item.summary.trim() : "";
    const sourceUrls = filterGroundedUrls(item.source_urls, acceptedUxLookup);
    if (!theme || !summary || sourceUrls.length === 0) continue;

    const severity: UnmetPainItem["severity"] =
      item.severity === "high" ||
      item.severity === "medium" ||
      item.severity === "low"
        ? item.severity
        : "medium";

    out.push({ theme, summary, severity, source_urls: sourceUrls });
  }

  return out;
}

export function resolveExistingSolutionsSummary(
  rawSummary: string | undefined,
  existingSolutionItems: ExistingSolutionItem[],
  accepted: ValidatedEvidence[],
  rejected: RejectedCandidateSummary[] = []
): string {
  if (accepted.length === 0) return "unknown";

  if (existingSolutionItems.length > 0) {
    const matrixNames = existingSolutionItems
      .map((item) => stripInternalCandidateIndices(item.name))
      .filter(Boolean);
    if (matrixNames.length > 0) {
      const trimmedRaw = stripInternalCandidateIndices(rawSummary?.trim() ?? "");
      const trimmedLower = trimmedRaw.toLowerCase();
      const isPlaceholder =
        !trimmedRaw ||
        /^(unknown|none|n\/a|na|null|insufficient evidence)$/i.test(trimmedRaw);
      const coversAllMatrixItems =
        !isPlaceholder &&
        !isBugOrIssueReportTitle(trimmedRaw) &&
        matrixNames.every((name) => trimmedLower.includes(name.toLowerCase()));

      if (coversAllMatrixItems && existingSolutionItems.length === 1) {
        return trimmedRaw;
      }
      return matrixNames.join(", ");
    }
  }

  const trimmed = stripInternalCandidateIndices(rawSummary?.trim() ?? "");
  const isPlaceholder =
    !trimmed ||
    /^(unknown|none|n\/a|na|null|insufficient evidence)$/i.test(trimmed);
  const normTrimmed = normalizeTitleFingerprint(trimmed);
  const matchesRejectedOrIssue =
    isBugOrIssueReportTitle(trimmed) ||
    rejected.some((r) => {
      if (isDisallowedExistingSolutionUrl(r.url) || r.source_id === "github_issues") {
        const rejFp = normalizeTitleFingerprint(r.title);
        return Boolean(rejFp && normTrimmed && normTrimmed.includes(rejFp));
      }
      return false;
    });

  if (!isPlaceholder && !matchesRejectedOrIssue) {
    return trimmed;
  }

  const priorArt = accepted.filter(
    (c) =>
      (c.source_id === "github_repos" ||
        (c.source_id === "web_search" && c.metadata?.web_role !== "community_review")) &&
      !isDisallowedExistingSolutionUrl(c.url) &&
      !isBugOrIssueReportTitle(c.title)
  );
  if (priorArt.length > 0) {
    const names = Array.from(
      new Set(
        priorArt
          .map((c) => {
            if (typeof c.metadata?.repo_name === "string" && c.metadata.repo_name.trim()) {
              return c.metadata.repo_name.trim();
            }
            return c.title
              .replace(/\s*\(\d+\s+stars?\)$/i, "")
              .split(/\s+[—–|]\s+/)[0]
              .trim();
          })
          .filter((name) => Boolean(name) && !isBugOrIssueReportTitle(name))
      )
    );
    if (names.length > 0) {
      return names.slice(0, 5).join(", ");
    }
  }

  return "unknown";
}

const UX_PLATFORM_MENTION_PATTERNS: Array<{
  pattern: RegExp;
  acceptedHosts: string[];
  acceptedSourcePattern?: RegExp;
}> = [
  {
    pattern: /\bhacker\s+news\b/i,
    acceptedHosts: ["news.ycombinator.com"],
    acceptedSourcePattern: /\bhacker\s+news\b/i,
  },
  {
    pattern: /\bstack\s+overflow\b/i,
    acceptedHosts: ["stackoverflow.com"],
    acceptedSourcePattern: /\bstack\s+overflow\b/i,
  },
  {
    pattern: /\bgithub\s+issues?\b/i,
    acceptedHosts: ["github.com"],
    acceptedSourcePattern: /\bgithub\s+issues?\b/i,
  },
  { pattern: /\breddit\b/i, acceptedHosts: ["reddit.com"] },
  { pattern: /\btrustpilot\b/i, acceptedHosts: ["trustpilot.com"] },
  { pattern: /\bcapterra\b/i, acceptedHosts: ["capterra.com"] },
  { pattern: /\bmouthshut\b/i, acceptedHosts: ["mouthshut.com"] },
  { pattern: /\bg2(?:\s+reviews?)?\b/i, acceptedHosts: ["g2.com"] },
  { pattern: /\bquora\b/i, acceptedHosts: ["quora.com"] },
  { pattern: /\btrustradius\b/i, acceptedHosts: ["trustradius.com"] },
  { pattern: /\bsoftware\s+advice\b/i, acceptedHosts: ["softwareadvice.com"] },
  {
    pattern: /\bcfpb\b/i,
    acceptedHosts: ["consumerfinance.gov"],
    acceptedSourcePattern: /\bcfpb\b/i,
  },
  {
    pattern: /\b(?:apple\s+)?app\s+store\b/i,
    acceptedHosts: ["apps.apple.com"],
  },
  {
    pattern: /\bgoogle\s+play\b/i,
    acceptedHosts: ["play.google.com"],
  },
];

function isPlatformAccepted(
  platform: (typeof UX_PLATFORM_MENTION_PATTERNS)[number],
  accepted: ValidatedEvidence[]
): boolean {
  return accepted.some((item) => {
    if (
      platform.acceptedSourcePattern &&
      platform.acceptedSourcePattern.test(item.source_name)
    ) {
      return true;
    }
    for (const rawUrl of [item.url, item.original_url ?? ""]) {
      if (!rawUrl) continue;
      try {
        const host = new URL(rawUrl).hostname.toLowerCase();
        if (
          platform.acceptedHosts.some(
            (h) => host === h || host.endsWith(`.${h}`)
          )
        ) {
          return true;
        }
      } catch {
        // Ignore unparseable URL
      }
    }
    return false;
  });
}

/**
 * Ensures `gap_explanation` never references rejected candidates or unaccepted feedback
 * platforms (whether 0 UX passed or only 1 UX source such as capterra.com passed).
 * Replaces or strips ungrounded sentences to stay strictly grounded in `accepted`.
 */
export function groundGapExplanation(
  rawText: string,
  gapVerdict: GapVerdict,
  accepted: ValidatedEvidence[],
  rejected: RejectedCandidateSummary[]
): string {
  const acceptedUxCount = accepted.filter(
    (e) => e.evidence_category === "user_experience"
  ).length;
  const sanitized = sanitizeGapExplanation(rawText, gapVerdict, acceptedUxCount);
  if (accepted.length === 0) return sanitized;

  const hasAuthDisclaimer = sanitized.includes(AUTHORITATIVE_ONLY_DISCLAIMER);
  const body = hasAuthDisclaimer
    ? sanitized.replace(AUTHORITATIVE_ONLY_DISCLAIMER, "").trim()
    : sanitized;

  const acceptedTitles = new Set(
    accepted.map((a) => normalizeTitleFingerprint(a.title)).filter(Boolean)
  );
  const acceptedUrls = new Set(
    accepted.flatMap((a) => [a.url, a.original_url ?? ""].filter(Boolean))
  );

  const uniqueRejected = rejected.filter((r) => {
    const tfp = normalizeTitleFingerprint(r.title);
    return !acceptedUrls.has(r.url) && (!tfp || !acceptedTitles.has(tfp));
  });

  const bodyNorm = normalizeTitleFingerprint(body);
  const leakedRejectedFragments: string[] = [];
  for (const r of uniqueRejected) {
    if (r.url && body.includes(r.url)) {
      leakedRejectedFragments.push(r.url);
      continue;
    }
    const tfp = normalizeTitleFingerprint(r.title);
    if (tfp && tfp.length >= 18 && bodyNorm.includes(tfp)) {
      leakedRejectedFragments.push(tfp);
    }
  }

  const unacceptedPlatformPatterns = UX_PLATFORM_MENTION_PATTERNS.filter(
    (plat) => plat.pattern.test(body) && !isPlatformAccepted(plat, accepted)
  ).map((plat) => plat.pattern);

  if (
    leakedRejectedFragments.length === 0 &&
    unacceptedPlatformPatterns.length === 0
  ) {
    return sanitized;
  }

  const acceptedSources = Array.from(new Set(accepted.map((a) => a.source_name)))
    .slice(0, 4)
    .join(", ");
  const acceptedTitlesPreview = accepted
    .slice(0, 2)
    .map((a) => `"${a.title}"`)
    .join("; ");

  const groundedFallback =
    acceptedUxCount === 0
      ? `Validated authoritative context was retrieved from ${acceptedSources} (${acceptedTitlesPreview}), with zero user-experience sources passing validation.`
      : `Validated evidence from ${acceptedSources} (${acceptedTitlesPreview}) was accepted across ${accepted.length} source(s).`;

  const sentences = body
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => {
      const sNorm = normalizeTitleFingerprint(sentence);
      if (
        leakedRejectedFragments.some(
          (frag) => sentence.includes(frag) || (sNorm && sNorm.includes(frag))
        )
      ) {
        return false;
      }
      if (unacceptedPlatformPatterns.some((pattern) => pattern.test(sentence))) {
        return false;
      }
      return true;
    })
    .join(" ")
    .trim();

  const nextBody = sentences || groundedFallback;
  return hasAuthDisclaimer
    ? `${nextBody} ${AUTHORITATIVE_ONLY_DISCLAIMER}`
    : nextBody;
}

export function hasSufficientUxGapSignal(
  uxCount: number,
  _unmetPainCount = 0
): boolean {
  void _unmetPainCount;
  return uxCount >= 2;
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
  existingSolutionItems: ExistingSolutionItem[];
  unmetPainItems: UnmetPainItem[];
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
      existingSolutionItems: [],
      unmetPainItems: [],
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
      const previewLimit = c.metadata?.jina_enriched === true ? 700 : 280;
      const shortExcerpt =
        c.excerpt.length > previewLimit
          ? `${c.excerpt.slice(0, previewLimit - 1)}…`
          : c.excerpt;
      const provenance = c.excerpt_kind ?? "unspecified";
      const limitationNote = c.content_limitation
        ? ` | limitation="${c.content_limitation}"`
        : "";
      return `[${i}] ${c.source_name} (${c.evidence_category}) | provenance=${provenance}${limitationNote} | ${c.published_at?.slice(0, 10) ?? "unknown"} | url=${c.url} | title="${c.title}" | excerpt="${shortExcerpt}"`;
    })
    .join("\n");

  const prompt = `You are a strict evidence validator.
User problem statement: ${JSON.stringify(statement)}
Classified domain: ${classification.domain}${classification.subdomain ? ` / ${classification.subdomain}` : ""} (geography: ${classification.geographic_context})

Below are candidate sources retrieved from domain-specific APIs. Evaluate EACH candidate using BOTH its title AND its excerpt, respecting provenance.

STRICT VALIDATION RULES:
1. REJECT homonyms or off-domain keyword collisions (e.g., cooking/recipe "chicken stock" for "stock market"; unrelated software CI tools for "healthcare diagnostics"). Set "domain_match": false.
2. REJECT candidates that have NO meaningful topical connection to the problem area. However, DO accept domain-relevant sources that address core subtopics of the problem (e.g., T+1 settlement rules or dividend tracking questions for a stock-settlement & dividend tracking problem; property title/encumbrance/deed disputes for a land-ownership portal problem).
3. Pay strict attention to provenance=metadata_only: those items lack full filing bodies, abstracts, or post text. NEVER accept a metadata_only item as user_experience evidence. For metadata_only authoritative items, enforce a STRICT population & workflow match check: REJECT any metadata_only item that targets a different population cohort or unrelated workflow (e.g., reject a pediatric asthma paper for elderly medication adherence), and only accept a metadata_only authoritative item when its title explicitly aligns with BOTH the target cohort and problem workflow. If accepting an authoritative metadata_only item on a clear title, state in "relationship" that only title/metadata was retrieved.
4. For accepted items (BOTH domain_match=true AND problem_relevant=true), state a concise "relationship" grounded ONLY in the candidate's title and retrieved excerpt.
5. Distinguish authoritative evidence (official rules, filings, research studies) from user-experience evidence (complaints, Q&A, developer issues):
   - Do NOT treat authoritative publications as proof of user frustration unless user-experience sources or the study itself explicitly document user pain.
   - Do NOT treat anonymous forum posts as verified regulatory/factual authority.
6. Set "gap_verdict":
   - If ZERO user_experience candidates are accepted (authoritative-only or empty), you MUST set "gap_verdict": "insufficient_evidence". Authoritative evidence alone NEVER confirms a market gap or validated UX demand.
   - Set "gap_found" ONLY when at least 2 independent validated user_experience sources directly indicate recurring friction or unmet user needs. A single UX source is insufficient to confirm a market gap and must remain "insufficient_evidence".
   - Set "well_served" ONLY when accepted user_experience evidence clearly shows existing tools/processes adequately solve the problem.
7. Never invent competitors, statistics, or user segments not present in the accepted excerpts. However, whenever ANY accepted GitHub repository, Chrome Web Store/SaaS/product page, or blog tool describes existing prior art for the problem, you MUST list ALL those concrete tools/repos in both "existing_solutions" and "existing_solution_items" (keep both lists consistent; never output "unknown" when prior art was accepted). NEVER include GitHub /issues/, /pull/, or /discussions/ URLs, or bug/error-report titles (e.g., build errors, stale cache bugs, runtime errors) in "existing_solutions" or "existing_solution_items" — issues and bug reports belong ONLY in "user_experience" or rejected items.
8. In "gap_explanation" and "existing_solutions", NEVER mention internal candidate indices (e.g., "#3", "#8", "[3]", "indices 7,8"), and NEVER cite or describe any candidate you rejected (domain_match=false or problem_relevant=false). Refer to accepted sources by their publication/platform name or title. NEVER label authoritative blog posts or product pages as "user-experience" evidence; if ZERO user_experience candidates are accepted, do NOT reference rejected forum/HN/GitHub/Reddit posts in "gap_explanation", and ensure "gap_explanation" matches "gap_verdict".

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
  "affected_users": "user groups evidenced in accepted sources, or 'insufficient evidence'",
  "existing_solution_items": [
    {
      "name": "Existing product, tool, repo, or process name grounded in accepted sources",
      "coverage": "direct | adjacent | open_source",
      "summary": "1 sentence explaining what it solves",
      "source_urls": ["exact url copied from an accepted candidate above"]
    }
  ],
  "unmet_pain_items": [
    {
      "theme": "Recurring unmet pain theme grounded in accepted user_experience sources",
      "summary": "1 sentence describing the recurring friction",
      "severity": "high | medium | low",
      "source_urls": ["exact url copied from an accepted user_experience candidate above"]
    }
  ]
}`;

  const parsed = await callGroqJson<SemanticEvalResponse>(prompt, {
    temperature: 0.1,
    maxTokens: 3500,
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
    const populationMismatch = hasMetadataOnlyPopulationMismatch(statement, c);
    const isAccepted = Boolean(
      !metadataOnlyUx &&
        !populationMismatch &&
        ev &&
        ev.domain_match &&
        ev.problem_relevant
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
          : populationMismatch
            ? "Metadata-only record does not match the target population or clinical cohort"
            : ev?.reject_reason?.trim() ||
              "Rejected as irrelevant to classified domain or specific problem",
      });
      if (audit) audit.rejected_count += 1;
    }
  });

  const acceptedUx = accepted.filter(
    (e) => e.evidence_category === "user_experience"
  );
  const acceptedUxCount = acceptedUx.length;

  const acceptedLookup = buildAcceptedUrlLookup(accepted);
  const acceptedItemLookup = buildAcceptedItemLookup(accepted);
  const acceptedUxLookup = buildAcceptedUrlLookup(acceptedUx);

  const existingSolutionItems = sanitizeExistingSolutionItems(
    parsed.existing_solution_items,
    acceptedLookup,
    acceptedItemLookup
  );
  const unmetPainItems = sanitizeUnmetPainItems(
    parsed.unmet_pain_items,
    acceptedUxLookup
  );

  const rawGapVerdict: GapVerdict =
    accepted.length === 0 || acceptedUxCount === 0
      ? "insufficient_evidence"
      : parsed.gap_verdict === "gap_found" ||
          parsed.gap_verdict === "well_served" ||
          parsed.gap_verdict === "insufficient_evidence"
        ? parsed.gap_verdict
        : "insufficient_evidence";

  const downgradedThinUx =
    rawGapVerdict === "gap_found" &&
    !hasSufficientUxGapSignal(acceptedUxCount, unmetPainItems.length);

  const gapVerdict: GapVerdict = downgradedThinUx
    ? "insufficient_evidence"
    : rawGapVerdict;

  const rawExplanation = groundGapExplanation(
    parsed.gap_explanation?.trim() || "insufficient evidence",
    gapVerdict,
    accepted,
    rejected
  );
  const gapExplanation =
    accepted.length === 0
      ? "Candidate sources were retrieved, but none passed domain and problem-relevance validation."
      : acceptedUxCount === 0
        ? rawExplanation.includes(AUTHORITATIVE_ONLY_DISCLAIMER)
          ? rawExplanation
          : `${rawExplanation} ${AUTHORITATIVE_ONLY_DISCLAIMER}`
        : downgradedThinUx
          ? `${rawExplanation} (Single accepted UX item is insufficient to confirm a market gap; at least 2 independent validated UX sources are required.)`
          : rawExplanation;

  return {
    accepted,
    rejected,
    auditEntries: Array.from(auditById.values()),
    gapVerdict,
    gapExplanation,
    existingSolutions: resolveExistingSolutionsSummary(
      parsed.existing_solutions,
      existingSolutionItems,
      accepted,
      rejected
    ),
    affectedUsers:
      accepted.length === 0
        ? "insufficient evidence"
        : parsed.affected_users?.trim() || "insufficient evidence",
    existingSolutionItems,
    unmetPainItems,
  };
}
