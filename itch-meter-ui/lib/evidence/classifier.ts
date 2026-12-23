import { callGroqJson } from "./groqClient";
import type { DomainClassification, PrimaryDomain } from "./types";

const INVALID_DOMAIN_TOKENS = new Set([
  "",
  "unknown",
  "unclear",
  "none",
  "n_a",
  "na",
  "null",
  "other",
]);

const DOMAIN_ALIASES: Record<string, PrimaryDomain> = {
  legal_government: "legal_gov",
  legal_and_government: "legal_gov",
  legal_and_gov: "legal_gov",
  govtech: "legal_gov",
  real_estate: "proptech",
  property_tech: "proptech",
  edtech: "education",
  fintech: "finance",
  healthtech: "healthcare",
};

const DOMAIN_LABEL_OVERRIDES: Record<string, string> = {
  proptech: "PropTech",
  legal_gov: "Legal & Government",
  fashion_retail: "Fashion & Retail",
  ai_ml: "AI & Machine Learning",
  ambiguous: "Ambiguous",
};

/**
 * Converts an arbitrary domain name into a canonical lowercase snake_case slug.
 * Example: "Fashion & Retail" -> "fashion_retail".
 * Returns "" only if the input is empty or non-descriptive.
 */
export function normalizeDomain(value: unknown): PrimaryDomain {
  if (typeof value !== "string") return "";

  const slug = value
    .trim()
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);

  if (INVALID_DOMAIN_TOKENS.has(slug)) {
    return "";
  }

  return DOMAIN_ALIASES[slug] ?? slug;
}

/**
 * Produces a human-readable domain label from an explicit model label or canonical slug.
 */
export function formatDomainLabel(
  domain: PrimaryDomain,
  rawLabel?: unknown
): string {
  if (domain === "ambiguous") return DOMAIN_LABEL_OVERRIDES.ambiguous;

  if (typeof rawLabel === "string") {
    const trimmed = rawLabel.trim();
    if (
      trimmed.length > 0 &&
      !INVALID_DOMAIN_TOKENS.has(trimmed.toLowerCase())
    ) {
      return trimmed;
    }
  }

  if (domain in DOMAIN_LABEL_OVERRIDES) {
    return DOMAIN_LABEL_OVERRIDES[domain];
  }

  if (!domain) return "Unclassified";

  return domain
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function normalizeSubdomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return slug && !INVALID_DOMAIN_TOKENS.has(slug) ? slug : null;
}

const STOP_WORDS = new Set([
  "why",
  "how",
  "what",
  "when",
  "where",
  "who",
  "which",
  "are",
  "is",
  "was",
  "were",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "can",
  "could",
  "would",
  "should",
  "my",
  "your",
  "our",
  "their",
  "this",
  "that",
  "these",
  "those",
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "in",
  "on",
  "at",
  "by",
  "as",
  "for",
  "with",
  "from",
  "into",
  "about",
  "between",
  "across",
  "after",
  "portal",
  "platform",
  "system",
  "app",
  "software",
  "development",
  "stakeholders",
  "complaint",
  "complaints",
  "issues",
  "challenges",
]);

const TECH_SECONDARY_SLUGS = new Set([
  "technology",
  "software",
  "developer_tools",
  "software_engineering",
  "ai_ml",
]);

const EXPLICIT_TECH_CONTEXT_PATTERN =
  /\b(apis?|sdks?|webhooks?|oauth|oidc|sso|iam|sts|ci\/cd|devops|kubernetes|docker|terraform|git|github|open[- ]source|microservices?|graphql|rest\s+api|sql|postgres(?:ql)?|compiler|typescript|javascript|python|rust|golang|react|next\.?js|cloud\s+infrastructure|software\s+(?:engineer(?:s|ing)?|developer(?:s)?|architecture|integration(?:s)?)|developer\s+tools?|debugging\s+(?:code|integration|flows?))\b/i;

const TECH_SUBDOMAINS = new Set([
  "developer_tools",
  "apis",
  "infrastructure",
  "ai_ml",
  "cloud_security",
  "software_engineering",
]);

/**
 * Returns true only when the input statement (or tech-primary domain/subdomain)
 * explicitly concerns software engineering, APIs, developer workflows, or IT tooling.
 * Prevents "technology" from leaking into unrelated agriculture/healthcare/climate runs
 * just because portals, sensors, websites, or digital advisories are mentioned.
 */
export function hasExplicitTechnologyContext(
  statement: string,
  primaryDomain: PrimaryDomain,
  subdomain: string | null
): boolean {
  if (primaryDomain === "technology" || primaryDomain === "cybersecurity") {
    return true;
  }
  if (subdomain && TECH_SUBDOMAINS.has(subdomain)) {
    return true;
  }
  return EXPLICIT_TECH_CONTEXT_PATTERN.test(statement);
}

function sanitizeQueries(queries: unknown): string[] {
  if (!Array.isArray(queries)) return [];
  const out: string[] = [];
  const seen = new Set<string>();

  for (const q of queries) {
    if (typeof q !== "string") continue;
    const words = q
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0 && !STOP_WORDS.has(w.toLowerCase()));
    const compact = (
      words.length >= 2 ? words.slice(0, 3) : q.trim().split(/\s+/).slice(0, 3)
    )
      .join(" ")
      .trim();
    if (
      compact.length >= 3 &&
      compact.length <= 60 &&
      !seen.has(compact.toLowerCase())
    ) {
      seen.add(compact.toLowerCase());
      out.push(compact);
    }
  }

  return out.slice(0, 3);
}

const EXPANSION_LEADING_FILLER = /^(please|search|find|how to|why is|why are|what is)\s+/i;

/**
 * Sanitizes natural-language expansion queries (`direct`, `adjacent`, `complaints`)
 * while preserving action verbs, tool/category words, and complaint phrasing
 * (e.g. "alternative", "frustrating", "workaround"). Caps at 3 queries (up to 8 words each).
 */
export function sanitizeExpansionQueries(queries: unknown): string[] {
  if (!Array.isArray(queries)) return [];
  const out: string[] = [];
  const seen = new Set<string>();

  for (const q of queries) {
    if (typeof q !== "string") continue;
    const cleaned = q
      .trim()
      .replace(EXPANSION_LEADING_FILLER, "")
      .replace(/["`]+/g, "")
      .replace(/\s+/g, " ")
      .trim();

    const words = cleaned.split(/\s+/).filter(Boolean).slice(0, 8);
    const compact = words.join(" ").trim();
    if (
      compact.length >= 4 &&
      compact.length <= 90 &&
      !seen.has(compact.toLowerCase())
    ) {
      seen.add(compact.toLowerCase());
      out.push(compact);
    }
  }

  return out.slice(0, 3);
}

const REVIEW_FORUM_QUERY_PATTERN =
  /\b(reddit|review|reviews|forum|g2|trustpilot|capterra|hacker\s*news)\b/i;

/**
 * Ensures the `complaints` bucket includes at least one review/forum-oriented
 * phrasing (e.g., "<topic> review OR reddit OR frustrating") without exceeding 3 queries.
 */
export function ensureReviewForumComplaintQuery(
  complaints: string[],
  fallbackTopics: string[] = []
): string[] {
  const cleaned = sanitizeExpansionQueries(complaints);
  const existingIdx = cleaned.findIndex((q) => REVIEW_FORUM_QUERY_PATTERN.test(q));
  if (existingIdx !== -1) {
    if (existingIdx === 0) return cleaned;
    return [
      cleaned[existingIdx],
      ...cleaned.slice(0, existingIdx),
      ...cleaned.slice(existingIdx + 1),
    ];
  }

  const seed = cleaned[0] || sanitizeExpansionQueries(fallbackTopics)[0] || "";
  if (!seed) return cleaned;

  const topicWords = seed
    .replace(/\b(alternative|frustrating|problems?|complaints?|issues?|workarounds?)\b/gi, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  const topic = (topicWords.length > 0 ? topicWords : seed.split(/\s+/).slice(0, 4)).join(" ");
  const reviewQuery = sanitizeExpansionQueries([
    `${topic} review OR reddit OR frustrating`,
  ])[0];

  if (!reviewQuery) return cleaned;
  return [reviewQuery, ...cleaned].slice(0, 3);
}

/**
 * Classifies a submitted problem statement using an open-ended domain model:
 * primary domain slug + human-readable label, subdomain, secondary domains,
 * geographic context, confidence, ambiguity check, and distinct search queries.
 */
export async function classifyProblemStatement(
  statement: string
): Promise<DomainClassification> {
  const trimmed = statement.trim();
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;

  if (wordCount < 4) {
    return {
      domain: "ambiguous",
      domain_label: "Ambiguous",
      subdomain: null,
      secondary_domains: [],
      geographic_context: "global",
      confidence: "low",
      is_ambiguous: true,
      clarification_questions: [
        "Which industry, profession, or area of everyday life does this problem belong to?",
        "Who are the affected users and what specific workflow or pain point fails today?",
      ],
      reasoning:
        "The statement is too brief to reliably determine a domain, target user group, or searchable problem.",
      search_queries: {
        authoritative: [],
        user_experience: [],
        direct: [],
        adjacent: [],
        complaints: [],
      },
    };
  }

  const prompt = `You are an open-domain problem classifier for an evidence discovery platform.
Classify the user's problem statement into the most accurate real-world domain and subdomain across ANY industry, profession, scientific field, public sector, or everyday activity.

Illustrative domain examples (NOT an exhaustive or closed list — create an accurate lowercase snake_case slug for ANY domain):
- "finance" (e.g., stock_market, banking, payments, personal_finance, insurance)
- "healthcare" (e.g., diagnostics, patient_experience, healthcare_administration, clinical_trials)
- "proptech" (e.g., property_records, real_estate, land_registration, title_deeds)
- "education" (e.g., learning_management, assessment, student_services)
- "technology" (e.g., developer_tools, apis, infrastructure, ai_ml)
- "legal_gov" (e.g., public_records, regulatory_compliance, civic_services)
- Or ANY other domain as needed, such as "agriculture", "climate_change", "renewable_energy", "transportation", "fashion_retail", "cybersecurity", "tourism", "sports", or an emerging field (e.g. "synthetic_biology", "orbital_logistics", "vertical_farming").

STRICT RULES:
1. NEVER force an unrelated industry into finance, healthcare, proptech, education, technology, or legal_gov. Use the true domain slug (e.g. "agriculture", "climate_change", "fashion_retail", "cybersecurity", "sports").
2. NEVER mark a clear niche, unfamiliar, or emerging domain as "ambiguous". Reserve "domain": "ambiguous" and "is_ambiguous": true ONLY when the input genuinely lacks context to know what subject, industry, or problem is meant (e.g., "Build a single portal for stakeholders to access information faster and reliably").
3. For problems genuinely spanning multiple industries (e.g., carbon credit trading or healthcare insurance billing), put the primary focus in "domain" and include related domain slugs in "secondary_domains" ONLY when the problem explicitly concerns that second domain's workflows, regulations, or practitioners. NEVER add "technology" (or "ai_ml" / "software") to "secondary_domains" merely because software, a website/portal, sensors, or digital tools might be used to solve a non-technical problem (e.g., hospital portals, farmer advisories, flood sensors, online rubrics, or satellite coordination). Add "technology" ONLY when the problem explicitly involves software engineering, APIs, SDKs, developer tooling, or IT infrastructure.
4. Provide a clean human-readable "domain_label" (e.g. "Fashion & Retail", "Renewable Energy", "Agriculture").
5. Infer "geographic_context" if implied by terminology or named region (e.g. "India" for "encumbrance certificate" / "Aadhaar" / "mandi", "US" for "401k" / "HIPAA" / "SEC", otherwise "global").
6. Set "clarification_questions": [] whenever "is_ambiguous" is false. Only populate "clarification_questions" when "is_ambiguous" is true.
7. Generate targeted search queries:
   - "authoritative" and "user_experience": STRICTLY 2-to-3 word noun/topic keyword phrases for scholarly/regulatory/forum APIs (NEVER sentences, NEVER verbs/questions, and NEVER solution jargon like "portal", "platform", "app", "system", "stakeholders", "complaints"):
     - "authoritative": 2 noun phrases suited for scholarly papers, official statistics, or regulatory/policy publications (e.g. "apparel sizing standards", "cloud IAM governance").
     - "user_experience": 2 noun phrases suited for domain Q&A forums or complaint trackers (e.g. "clothing sizing returns", "cloud IAM permissions").
   - "direct", "adjacent", and "complaints": up to 3 short natural-language queries each (3-7 words) for live web and GitHub discovery (verbs, tool categories, and complaint terms allowed):
     - "direct": direct competing products, software tools, or open-source solutions addressing this problem (e.g. "open source expense tracking receipt OCR").
     - "adjacent": indirect substitutes, manual workarounds, or neighboring tools people currently use instead (e.g. "spreadsheet invoice reconciliation workaround").
     - "complaints": practitioner or user frustration phrasing mentioning limitations, pain points, or seeking alternatives; MUST include at least one review/forum-oriented query (e.g. "expense tracking software review OR reddit OR frustrating", "Notion calendar alternative problems").

Problem statement: ${JSON.stringify(trimmed)}

Respond with ONLY a JSON object:
{
  "domain": "lowercase_snake_case_slug",
  "domain_label": "Human Readable Name",
  "subdomain": "lowercase_snake_case_slug or null",
  "secondary_domains": ["slug1"],
  "geographic_context": "US | India | UK | EU | global | ...",
  "confidence": "high | medium | low",
  "is_ambiguous": boolean,
  "clarification_questions": ["..."],
  "reasoning": "1-2 sentences",
  "search_queries": {
    "authoritative": ["query1", "query2"],
    "user_experience": ["query1", "query2"],
    "direct": ["query1", "query2"],
    "adjacent": ["query1", "query2"],
    "complaints": ["query1", "query2"]
  }
}`;

  const raw = await callGroqJson<Partial<DomainClassification>>(prompt, {
    temperature: 0.1,
    maxTokens: 1100,
  });

  const normalizedPrimary = normalizeDomain(raw.domain);
  const authQueries = sanitizeQueries(raw.search_queries?.authoritative);
  const uxQueries = sanitizeQueries(raw.search_queries?.user_experience);
  const directQueries = sanitizeExpansionQueries(raw.search_queries?.direct);
  const adjacentQueries = sanitizeExpansionQueries(raw.search_queries?.adjacent);
  const complaintQueries = ensureReviewForumComplaintQuery(
    sanitizeExpansionQueries(raw.search_queries?.complaints),
    [...uxQueries, ...directQueries]
  );

  const isAmbiguous =
    Boolean(raw.is_ambiguous) ||
    normalizedPrimary === "ambiguous" ||
    normalizedPrimary === "";

  const finalDomain: PrimaryDomain = isAmbiguous ? "ambiguous" : normalizedPrimary;

  const normalizedSubdomain = isAmbiguous ? null : normalizeSubdomain(raw.subdomain);
  const allowTechSecondary = hasExplicitTechnologyContext(
    trimmed,
    finalDomain,
    normalizedSubdomain
  );

  const secondary = Array.isArray(raw.secondary_domains)
    ? raw.secondary_domains
        .map(normalizeDomain)
        .filter((d) => {
          if (d === "" || d === "ambiguous" || d === finalDomain) return false;
          if (TECH_SECONDARY_SLUGS.has(d) && !allowTechSecondary) return false;
          return true;
        })
    : [];

  const clarification = Array.isArray(raw.clarification_questions)
    ? raw.clarification_questions
        .filter((q): q is string => typeof q === "string" && q.trim().length > 0)
        .slice(0, 4)
    : [];

  if (isAmbiguous && clarification.length === 0) {
    clarification.push(
      "Could you specify the exact industry, target users, and real-world pain point you want to investigate?"
    );
  }

  return {
    domain: finalDomain,
    domain_label: formatDomainLabel(finalDomain, raw.domain_label),
    subdomain: normalizedSubdomain,
    secondary_domains: Array.from(new Set(secondary)),
    geographic_context:
      typeof raw.geographic_context === "string" && raw.geographic_context.trim()
        ? raw.geographic_context.trim()
        : "global",
    confidence:
      raw.confidence === "high" ||
      raw.confidence === "medium" ||
      raw.confidence === "low"
        ? raw.confidence
        : "medium",
    is_ambiguous: isAmbiguous,
    clarification_questions: isAmbiguous ? clarification : [],
    reasoning:
      typeof raw.reasoning === "string" && raw.reasoning.trim()
        ? raw.reasoning.trim()
        : "Classified based on domain terminology in the problem statement.",
    search_queries: isAmbiguous
      ? {
          authoritative: [],
          user_experience: [],
          direct: [],
          adjacent: [],
          complaints: [],
        }
      : {
          authoritative: authQueries,
          user_experience: uxQueries,
          direct: directQueries,
          adjacent: adjacentQueries,
          complaints: complaintQueries,
        },
  };
}
