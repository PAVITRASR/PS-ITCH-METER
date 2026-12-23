import { hasExplicitTechnologyContext } from "./classifier";
import { SOURCE_REGISTRY } from "./registry";
import type {
  DomainClassification,
  EvidenceCategory,
  SourceCoverageSummary,
  SourceCoverageTier,
  SourceDefinition,
  SourceRefSummary,
} from "./types";

const US_GEO_TOKENS = new Set([
  "us",
  "u.s.",
  "usa",
  "united states",
  "united states of america",
]);

function normalizeGeoToken(geo: string): string {
  const clean = geo.trim().toLowerCase();
  if (US_GEO_TOKENS.has(clean)) return "us";
  return clean;
}

function matchesGeographicCoverage(
  source: SourceDefinition,
  geoContext: string
): boolean {
  const target = normalizeGeoToken(geoContext);
  if (!target || target === "global" || target === "unknown") {
    return false;
  }
  return source.geographic_coverage.some(
    (cov) => normalizeGeoToken(cov) === target
  );
}

type RankedSource = {
  source: SourceDefinition;
  score: number;
  matchKind: "primary" | "secondary" | "fallback";
  isFallback: boolean;
};

function hasExplicitSecondaryEligibility(
  source: SourceDefinition,
  classification: DomainClassification
): boolean {
  if (source.secondary_eligibility !== "requires_explicit_context") {
    return true;
  }

  if (
    classification.subdomain &&
    source.supported_subdomains?.includes(classification.subdomain)
  ) {
    return true;
  }

  const contextSignal = [
    classification.reasoning,
    ...classification.search_queries.user_experience,
    ...classification.search_queries.authoritative,
  ].join(" ");

  return hasExplicitTechnologyContext(
    contextSignal,
    classification.domain,
    classification.subdomain
  );
}

function isSourceAvailableForRun(
  source: SourceDefinition,
  classification: DomainClassification
): boolean {
  if (source.id === "web_search") {
    return Boolean(
      process.env.EXA_API_KEY?.trim() || process.env.TAVILY_API_KEY?.trim()
    );
  }
  if (source.id === "github_repos") {
    return (
      (classification.search_queries.direct?.length ?? 0) > 0 ||
      (classification.search_queries.adjacent?.length ?? 0) > 0
    );
  }
  return true;
}

function rankSource(
  source: SourceDefinition,
  classification: DomainClassification,
  excludedGeo: Array<{ source_id: string; reason: string }>
): RankedSource | null {
  const isPrimary = source.supported_domains.includes(classification.domain);
  const rawSecondary = classification.secondary_domains.some((d) =>
    source.supported_domains.includes(d)
  );
  const isSecondary =
    rawSecondary && hasExplicitSecondaryEligibility(source, classification);
  const isCrossDomainFallback =
    source.coverage_scope === "cross_domain_fallback" ||
    Boolean(source.supports_all_domains);

  if (!isPrimary && !isSecondary && !isCrossDomainFallback) {
    return null;
  }

  // Enforce explicit geographic match for country-specific regulatory/complaint sources
  // (e.g. Federal Register and CFPB must NOT be selected when geography is global, unknown, or non-US).
  if (
    source.requires_explicit_geo_match &&
    !matchesGeographicCoverage(source, classification.geographic_context)
  ) {
    if (isPrimary || isSecondary || source.supports_all_domains) {
      excludedGeo.push({
        source_id: source.id,
        reason: `Excluded ${source.name}: requires explicit ${source.geographic_coverage.join("/")} context (got "${classification.geographic_context}")`,
      });
    }
    return null;
  }

  let score = 0;
  let matchKind: RankedSource["matchKind"] = "fallback";
  const isFallback = source.coverage_scope === "cross_domain_fallback";

  if (!isFallback && isPrimary) {
    score += 20;
    matchKind = "primary";
  } else if (!isFallback && isSecondary) {
    score += 12;
    matchKind = "secondary";
  } else if (isCrossDomainFallback) {
    matchKind = isPrimary ? "primary" : isSecondary ? "secondary" : "fallback";
    score += isPrimary ? 8 : isSecondary ? 6 : 4;
    // Always rank live web_search ahead of OpenAlex across all domains when configured
    if (source.id === "web_search") {
      score += 4;
    }
  }

  if (
    classification.subdomain &&
    source.supported_subdomains?.includes(classification.subdomain)
  ) {
    score += 4;
  }

  const targetGeo = normalizeGeoToken(classification.geographic_context);
  const covLower = source.geographic_coverage.map(normalizeGeoToken);
  if (covLower.includes(targetGeo)) {
    score += 4;
  } else if (covLower.includes("global")) {
    score += 2;
  } else if (targetGeo !== "global" && targetGeo !== "unknown") {
    score -= 3;
  }

  if (source.credibility === "high") {
    score += 1;
  }

  return score > 0 ? { source, score, matchKind, isFallback } : null;
}

function selectBalancedForCategory(
  ranked: RankedSource[],
  category: EvidenceCategory,
  maxSlots: number,
  hasSecondaryDomains: boolean
): RankedSource[] {
  const pool = ranked
    .filter((r) => r.source.evidence_category === category)
    .sort((a, b) => b.score - a.score);

  if (pool.length === 0 || maxSlots <= 0) return [];

  const primarySpecific = pool.filter(
    (r) => !r.isFallback && r.matchKind === "primary"
  );
  const secondarySpecific = pool.filter(
    (r) => !r.isFallback && r.matchKind === "secondary"
  );
  const fallbackPool = pool.filter((r) => r.isFallback);

  // Reserve 1 authoritative slot for live web_search whenever configured across ALL domains
  // so OpenAlex or domain scholarly sources cannot displace live product/market web results.
  const reservedWebSearch =
    category === "authoritative"
      ? pool.find((r) => r.source.id === "web_search")
      : undefined;
  const effectiveMaxBeforeReserve =
    reservedWebSearch && maxSlots > 1 ? maxSlots - 1 : maxSlots;

  const chosen: RankedSource[] = [];
  const chosenIds = new Set<string>();

  const addWithLimit = (
    item: RankedSource | undefined,
    limit = maxSlots
  ) => {
    if (item && !chosenIds.has(item.source.id) && chosen.length < limit) {
      chosenIds.add(item.source.id);
      chosen.push(item);
    }
  };

  if (reservedWebSearch && maxSlots === 1) {
    addWithLimit(reservedWebSearch, maxSlots);
    return chosen;
  }

  // Multi-domain balancing: reserve up to 1 slot for a secondary-domain-specific
  // source when multiple domains apply, and ensure a secondary domain never crowds
  // out primary cross-domain fallback when primary has no domain-specific source.
  if (
    hasSecondaryDomains &&
    primarySpecific.length > 0 &&
    secondarySpecific.length > 0
  ) {
    const primaryCap = Math.max(1, effectiveMaxBeforeReserve - 1);
    for (const item of primarySpecific.slice(0, primaryCap)) {
      addWithLimit(item, effectiveMaxBeforeReserve);
    }
    addWithLimit(secondarySpecific[0], effectiveMaxBeforeReserve);
  } else if (
    hasSecondaryDomains &&
    primarySpecific.length === 0 &&
    secondarySpecific.length > 0 &&
    fallbackPool.filter((r) => r.source.id !== "web_search").length > 0 &&
    effectiveMaxBeforeReserve >= 2
  ) {
    const nonWebFallback = fallbackPool.find((r) => r.source.id !== "web_search");
    addWithLimit(nonWebFallback, effectiveMaxBeforeReserve);
    for (const item of secondarySpecific.slice(0, effectiveMaxBeforeReserve - 1)) {
      addWithLimit(item, effectiveMaxBeforeReserve);
    }
  } else {
    for (const item of primarySpecific) {
      addWithLimit(item, effectiveMaxBeforeReserve);
    }
    for (const item of secondarySpecific) {
      addWithLimit(item, effectiveMaxBeforeReserve);
    }
  }

  // Place reserved web_search slot into chosen before any remaining open slots
  if (reservedWebSearch) {
    addWithLimit(reservedWebSearch, maxSlots);
  }

  // Fill any remaining capacity with domain-specific matches first, then cross-domain fallback
  for (const item of pool.filter((r) => !r.isFallback)) {
    addWithLimit(item, maxSlots);
  }
  for (const item of fallbackPool) {
    addWithLimit(item, maxSlots);
  }

  return chosen;
}

export type SourceSelectionResult = {
  sources: SourceDefinition[];
  coverage: SourceCoverageSummary;
};

function toSourceRef(s: SourceDefinition): SourceRefSummary {
  return {
    id: s.id,
    name: s.name,
    category: s.evidence_category,
    scope: s.coverage_scope ?? "domain_specific",
  };
}

/**
 * Selects authoritative and user-experience sources for open-domain and multi-domain
 * classifications, enforcing geographic rules and reporting explicit coverage gaps.
 */
export function selectSourcesWithCoverage(
  classification: DomainClassification,
  options?: { maxAuthoritative?: number; maxUserExperience?: number }
): SourceSelectionResult {
  if (classification.is_ambiguous || classification.domain === "ambiguous") {
    return {
      sources: [],
      coverage: {
        authoritative_coverage: "none",
        user_experience_coverage: "none",
        available_authoritative_sources: [],
        available_user_experience_sources: [],
        selected_sources: [],
        secondary_domain_coverage: {
          covered_domains: [],
          authoritative_sources: [],
          user_experience_sources: [],
        },
        cross_domain_fallback_used: false,
        domain_specific_sources: [],
        fallback_sources: [],
        excluded_geo_sources: [],
        coverage_gaps: [
          "Problem statement is ambiguous; clarification required before selecting sources.",
        ],
      },
    };
  }

  const webSearchConfigured = Boolean(
    process.env.EXA_API_KEY?.trim() || process.env.TAVILY_API_KEY?.trim()
  );
  const maxAuth = options?.maxAuthoritative ?? (webSearchConfigured ? 3 : 2);
  const maxUx = options?.maxUserExperience ?? 3;
  const excludedGeo: Array<{ source_id: string; reason: string }> = [];

  const ranked = SOURCE_REGISTRY.filter(
    (s) => s.enabled && isSourceAvailableForRun(s, classification)
  )
    .map((source) => rankSource(source, classification, excludedGeo))
    .filter((entry): entry is RankedSource => entry !== null);

  const availableAuthoritative = ranked
    .filter((r) => r.source.evidence_category === "authoritative")
    .sort((a, b) => b.score - a.score)
    .map((r) => toSourceRef(r.source));

  const availableUserExperience = ranked
    .filter((r) => r.source.evidence_category === "user_experience")
    .sort((a, b) => b.score - a.score)
    .map((r) => toSourceRef(r.source));

  const hasSecondary = classification.secondary_domains.length > 0;
  const authChosen = selectBalancedForCategory(
    ranked,
    "authoritative",
    maxAuth,
    hasSecondary
  );
  const uxChosen = selectBalancedForCategory(
    ranked,
    "user_experience",
    maxUx,
    hasSecondary
  );

  const allChosen = [...authChosen, ...uxChosen];

  const classifyPrimaryTier = (items: RankedSource[]): SourceCoverageTier => {
    if (items.length === 0) return "none";
    if (items.some((i) => !i.isFallback && i.matchKind === "primary")) {
      return "domain_specific";
    }
    if (items.some((i) => i.isFallback)) {
      return "cross_domain_fallback";
    }
    // Only secondary-domain sources matched; primary domain itself has no direct source.
    return "none";
  };

  const authTier = classifyPrimaryTier(authChosen);
  const uxTier = classifyPrimaryTier(uxChosen);

  const domainSpecificSources = allChosen
    .filter((c) => !c.isFallback)
    .map((c) => c.source.id);
  const fallbackSources = allChosen
    .filter((c) => c.isFallback)
    .map((c) => c.source.id);

  const coverageGaps: string[] = [];
  const label = classification.domain_label || classification.domain;
  const secondaryAuthOnly = authChosen.filter(
    (c) => !c.isFallback && c.matchKind === "secondary"
  );
  const secondaryUxOnly = uxChosen.filter(
    (c) => !c.isFallback && c.matchKind === "secondary"
  );

  const coversAnySecondary = (c: RankedSource) =>
    !c.isFallback &&
    classification.secondary_domains.some((sec) =>
      c.source.supported_domains.includes(sec)
    );

  // Attribute every selected domain-specific source to all applicable secondary
  // domains it supports, even when selected primarily through the primary domain.
  const secondaryCoveredAuth = authChosen.filter(coversAnySecondary);
  const secondaryCoveredUx = uxChosen.filter(coversAnySecondary);

  const coveredSecondaryDomains = Array.from(
    new Set(
      classification.secondary_domains.filter((sec) =>
        allChosen.some((c) => !c.isFallback && c.source.supported_domains.includes(sec))
      )
    )
  );

  if (authTier === "none") {
    coverageGaps.push(
      secondaryAuthOnly.length > 0
        ? `No primary-domain authoritative source is registered for "${label}" (selected authoritative source covers secondary domain only: ${secondaryAuthOnly.map((s) => s.source.name).join(", ")}).`
        : `No authoritative source is available for "${label}" under geographic context "${classification.geographic_context}".`
    );
  } else if (authTier === "cross_domain_fallback") {
    const names = authChosen.filter((c) => c.isFallback).map((c) => c.source.name).join(", ");
    coverageGaps.push(
      `Authoritative coverage for "${label}" relies on cross-domain fallback (${names}); this provides scholarly/regulatory context rather than comprehensive industry coverage.`
    );
  }

  if (uxTier === "none") {
    coverageGaps.push(
      secondaryUxOnly.length > 0
        ? `No dedicated user-experience source is registered for primary domain "${label}" (UX search limited to secondary-domain sources: ${secondaryUxOnly.map((s) => s.source.name).join(", ")}).`
        : `No suitable user-experience source is currently registered for "${label}"; unsupported domains are not routed to unrelated tech/finance forums.`
    );
  }

  for (const ex of excludedGeo) {
    coverageGaps.push(ex.reason);
  }

  return {
    sources: allChosen.map((c) => c.source),
    coverage: {
      authoritative_coverage: authTier,
      user_experience_coverage: uxTier,
      available_authoritative_sources: availableAuthoritative,
      available_user_experience_sources: availableUserExperience,
      selected_sources: allChosen.map((c) => toSourceRef(c.source)),
      secondary_domain_coverage: {
        covered_domains: coveredSecondaryDomains,
        authoritative_sources: secondaryCoveredAuth.map((s) => s.source.id),
        user_experience_sources: secondaryCoveredUx.map((s) => s.source.id),
      },
      cross_domain_fallback_used: fallbackSources.length > 0,
      domain_specific_sources: domainSpecificSources,
      fallback_sources: fallbackSources,
      excluded_geo_sources: excludedGeo,
      coverage_gaps: coverageGaps,
    },
  };
}

/**
 * Backward-compatible wrapper returning selected SourceDefinition entries.
 */
export function selectSourcesForClassification(
  classification: DomainClassification,
  options?: { maxAuthoritative?: number; maxUserExperience?: number }
): SourceDefinition[] {
  return selectSourcesWithCoverage(classification, options).sources;
}
