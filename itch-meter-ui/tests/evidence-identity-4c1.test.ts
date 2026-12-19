import test from "node:test";
import assert from "node:assert/strict";

import { executeCfpbComplaints } from "../lib/evidence/adapters/cfpb";
import { executeClinicalTrials } from "../lib/evidence/adapters/clinicalTrials";
import { executeEric } from "../lib/evidence/adapters/eric";
import { executeHackerNews } from "../lib/evidence/adapters/hackerNews";
import { normalizeDoi } from "../lib/evidence/adapters/http";
import { executeOpenAlex } from "../lib/evidence/adapters/openAlex";
import { executePubMed } from "../lib/evidence/adapters/pubmed";
import { getSourceById } from "../lib/evidence/registry";
import type { RawCandidate, SearchAuditEntry } from "../lib/evidence/types";
import {
  canonicalizeUrl,
  normalizeTitleFingerprint,
  prevalidateCandidates,
} from "../lib/evidence/validator";

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function makeAudit(sourceId: string, rawCount: number): SearchAuditEntry {
  const src = getSourceById(sourceId)!;
  return {
    source_id: src.id,
    source_name: src.name,
    evidence_category: src.evidence_category,
    queries_executed: ["test query"],
    raw_count: rawCount,
    accepted_count: 0,
    rejected_count: 0,
    limitations: src.technical_limitations,
  };
}

test("1 & 2. CFPB preserves distinct complaints with identical taxonomy titles and deduplicates repeated native IDs", async () => {
  const cfpb = getSourceById("cfpb_complaints")!;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    jsonResponse({
      hits: {
        hits: [
          {
            _id: "h1",
            _source: {
              complaint_id: "CMP-1001",
              product: "Checking or savings account",
              sub_product: "Checking account",
              issue: "Managing an account",
              sub_issue: "Deposits and withdrawals",
              company: "First Bank",
              company_response: "Closed with explanation",
              date_received: "2026-01-10",
              state: "CA",
            },
          },
          {
            _id: "h2",
            _source: {
              complaint_id: "CMP-1002",
              product: "Checking or savings account",
              sub_product: "Checking account",
              issue: "Managing an account",
              sub_issue: "Deposits and withdrawals",
              company: "Second Bank",
              company_response: "Closed with monetary relief",
              date_received: "2026-01-11",
              state: "NY",
            },
          },
          {
            _id: "h1-dup",
            _source: {
              complaint_id: "CMP-1001",
              product: "Checking or savings account",
              sub_product: "Checking account",
              issue: "Managing an account",
              sub_issue: "Deposits and withdrawals",
              company: "First Bank",
              company_response: "Closed with explanation",
              date_received: "2026-01-10",
              state: "CA",
            },
          },
        ],
      },
    });

  try {
    const adapterRes = await executeCfpbComplaints(cfpb, ["account freeze"]);
    assert.equal(adapterRes.candidates.length, 2);
    assert.equal(
      adapterRes.candidates[0].title,
      adapterRes.candidates[1].title,
      "Expected taxonomy title to be identical"
    );
    assert.equal(adapterRes.candidates[0].metadata?.native_id, "CMP-1001");
    assert.equal(adapterRes.candidates[1].metadata?.native_id, "CMP-1002");

    // Prevalidation keeps both distinct complaints, and catches a manual duplicate native_id
    const manualDup: RawCandidate = {
      ...adapterRes.candidates[0],
      url: `${adapterRes.candidates[0].url}?utm_source=dup-check`,
    };
    const pre = prevalidateCandidates(
      [...adapterRes.candidates, manualDup],
      [cfpb],
      [makeAudit("cfpb_complaints", 3)]
    );

    assert.equal(pre.prevalidated.length, 2);
    assert.equal(pre.rejected.length, 1);
    assert.equal(pre.rejected[0].reason, "Duplicate source item");
    assert.equal(pre.prevalidated[0].metadata?.native_id, "CMP-1001");
    assert.equal(pre.prevalidated[1].metadata?.native_id, "CMP-1002");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("3 & 4. Unicode title normalization supports Devanagari, Arabic, Cyrillic, CJK, and accented Latin without stripping meaningful marks", () => {
  const devanagari = normalizeTitleFingerprint("कृषि मंडी मूल्य पारदर्शिता 2026!");
  const arabic = normalizeTitleFingerprint("مشكلة المدفوعات الرقمية ٢٠٢٦؟");
  const cyrillic = normalizeTitleFingerprint("Проблемы расчётов в банках — 2026");
  const cjk = normalizeTitleFingerprint("農業サプライチェーンの課題・2026");

  assert.equal(devanagari, "कृषि मंडी मूल्य पारदर्शिता 2026");
  assert.equal(arabic, "مشكلة المدفوعات الرقمية ٢٠٢٦");
  assert.equal(cyrillic, "проблемы расчётов в банках 2026");
  assert.equal(cjk, "農業サプライチェーンの課題 2026");
  assert.ok(devanagari.length > 0);
  assert.ok(arabic.length > 0);
  assert.ok(cyrillic.length > 0);
  assert.ok(cjk.length > 0);

  // NFC equivalence merges decomposed vs precomposed accents, while distinct diacritics stay distinct
  assert.equal(
    normalizeTitleFingerprint("Cafe\u0301 & Naïve: Résumé!"),
    normalizeTitleFingerprint("Café & naïve — résumé")
  );
  assert.notEqual(
    normalizeTitleFingerprint("Año nuevo"),
    normalizeTitleFingerprint("Ano nuevo")
  );
  assert.notEqual(
    normalizeTitleFingerprint("Für alle"),
    normalizeTitleFingerprint("Fur alle")
  );
});

test("5, 6, 7, 8 & 9. Conservative URL canonicalization handles tracking params, param ordering, slashes, DOI variants, and meaningful params", () => {
  // Scheme/host normalization + tracking param removal + deterministic param ordering
  const a = canonicalizeUrl(
    "HTTPS://Example.COM/articles/fintech/?utm_source=hn&b=2&fbclid=123&a=1&gclid=xyz#comments"
  );
  const b = canonicalizeUrl(
    "https://example.com/articles/fintech?a=1&b=2&utm_medium=email"
  );
  assert.equal(a, "https://example.com/articles/fintech?a=1&b=2");
  assert.equal(a, b);

  // Trailing slash normalization
  assert.equal(
    canonicalizeUrl("https://pubmed.ncbi.nlm.nih.gov/12345/"),
    "https://pubmed.ncbi.nlm.nih.gov/12345"
  );
  assert.equal(
    canonicalizeUrl("https://example.com/"),
    canonicalizeUrl("https://example.com")
  );

  // Meaningful parameters are preserved; unknown non-tracking params are not stripped
  assert.equal(
    canonicalizeUrl("https://eric.ed.gov/?id=ED654321&page=2&ref=main"),
    "https://eric.ed.gov/?id=ED654321&page=2&ref=main"
  );

  // HTTP vs HTTPS remains distinct for general hosts
  assert.notEqual(
    canonicalizeUrl("http://example.com/resource"),
    canonicalizeUrl("https://example.com/resource")
  );

  // DOI URL variants canonicalize consistently
  const doiA = canonicalizeUrl("http://dx.doi.org/10.1038/S41586-020-2649-2/?utm_source=alert#fig1");
  const doiB = canonicalizeUrl("https://doi.org/10.1038/s41586-020-2649-2");
  assert.equal(doiA, "https://doi.org/10.1038/s41586-020-2649-2");
  assert.equal(doiA, doiB);
  assert.equal(normalizeDoi("doi: 10.1038/S41586-020-2649-2"), "10.1038/s41586-020-2649-2");

  // Non-HTTP(S) still rejected
  assert.equal(canonicalizeUrl("javascript:alert(1)"), null);
});

test("10 & 12. Same DOI across OpenAlex and PubMed resolves to richer abstract while preserving provenance & original URLs", async () => {
  const pubmed = getSourceById("pubmed")!;
  const openalex = getSourceById("openalex")!;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("esearch.fcgi")) {
      return jsonResponse({ esearchresult: { idlist: ["998877"] } });
    }
    if (url.includes("esummary.fcgi")) {
      return jsonResponse({
        result: {
          "998877": {
            uid: "998877",
            title: "Rural Telehealth Diagnostic Triage Delays",
            fulljournalname: "Journal of Medical Systems",
            epubdate: "2026-01-12",
            articleids: [
              { idtype: "pubmed", value: "998877" },
              { idtype: "doi", value: "10.1001/JAMA.2026.77" },
            ],
          },
        },
      });
    }
    if (url.includes("api.openalex.org")) {
      return jsonResponse({
        results: [
          {
            id: "https://openalex.org/W44009988",
            title: "Rural Telehealth Diagnostic Triage Delays",
            publication_date: "2026-01-12",
            doi: "https://doi.org/10.1001/jama.2026.77",
            primary_location: {
              landing_page_url:
                "https://publisher.example.org/papers/triage?utm_source=oa&id=77",
            },
            abstract_inverted_index: {
              Rural: [0],
              clinics: [1],
              report: [2],
              delayed: [3],
              diagnostic: [4],
              handoffs: [5],
            },
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const pmRes = await executePubMed(pubmed, ["telehealth triage"]);
    const oaRes = await executeOpenAlex(openalex, ["telehealth triage"]);

    assert.equal(pmRes.candidates[0].metadata?.native_id, "998877");
    assert.equal(pmRes.candidates[0].metadata?.doi, "10.1001/jama.2026.77");
    assert.equal(oaRes.candidates[0].metadata?.openalex_id, "W44009988");
    assert.equal(oaRes.candidates[0].metadata?.doi, "10.1001/jama.2026.77");

    // PubMed arrives first (metadata_only), OpenAlex second (abstract)
    const pre = prevalidateCandidates(
      [...pmRes.candidates, ...oaRes.candidates],
      [pubmed, openalex],
      [makeAudit("pubmed", 1), makeAudit("openalex", 1)]
    );

    assert.equal(pre.prevalidated.length, 1);
    assert.equal(pre.rejected.length, 1);
    assert.equal(pre.prevalidated[0].source_id, "openalex");
    assert.equal(pre.prevalidated[0].excerpt_kind, "abstract");
    assert.equal(
      pre.prevalidated[0].url,
      "https://publisher.example.org/papers/triage?id=77"
    );
    assert.equal(
      pre.prevalidated[0].original_url,
      "https://publisher.example.org/papers/triage?utm_source=oa&id=77"
    );
    assert.equal(
      pre.prevalidated[0].metadata?.original_url,
      "https://publisher.example.org/papers/triage?utm_source=oa&id=77"
    );
    assert.equal(pre.prevalidated[0].alternate_sources?.length, 1);
    assert.equal(pre.prevalidated[0].alternate_sources?.[0].source_id, "pubmed");
    assert.equal(pre.prevalidated[0].alternate_sources?.[0].native_id, "998877");
    assert.equal(
      pre.prevalidated[0].alternate_sources?.[0].original_url,
      "https://pubmed.ncbi.nlm.nih.gov/998877/"
    );

    const pmAudit = pre.auditEntries.find((a) => a.source_id === "pubmed")!;
    const oaAudit = pre.auditEntries.find((a) => a.source_id === "openalex")!;
    assert.equal(pmAudit.rejected_count, 1);
    assert.equal(oaAudit.rejected_count, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("11. Independent UX discussions with similar or identical titles remain separate across platforms and distinct native IDs", () => {
  const so = getSourceById("se_stackoverflow")!;
  const hn = getSourceById("hacker_news")!;

  const candidates: RawCandidate[] = [
    {
      source_id: so.id,
      source_name: so.name,
      source_type: so.source_type,
      evidence_category: "user_experience",
      credibility: "medium",
      url: "https://stackoverflow.com/questions/101/webhook-timeout",
      title: "Payment webhook timeouts under load",
      excerpt: "Our Node server drops Stripe webhooks whenever batch payouts spike.",
      excerpt_kind: "source_body",
      published_at: "2026-01-05T00:00:00Z",
      metadata: { native_id: "101" },
    },
    {
      source_id: so.id,
      source_name: so.name,
      source_type: so.source_type,
      evidence_category: "user_experience",
      credibility: "medium",
      url: "https://stackoverflow.com/questions/202/webhook-timeout-retry",
      title: "Payment webhook timeouts under load",
      excerpt: "Retrying signed payment webhook payloads causes duplicate invoice checks.",
      excerpt_kind: "source_body",
      published_at: "2026-01-12T00:00:00Z",
      metadata: { native_id: "202" },
    },
    {
      source_id: hn.id,
      source_name: hn.name,
      source_type: hn.source_type,
      evidence_category: "user_experience",
      credibility: "medium",
      url: "https://news.ycombinator.com/item?id=5555",
      title: "Payment webhook timeouts under load",
      excerpt: "We struggled with webhook delivery queues across payment providers last quarter.",
      excerpt_kind: "source_body",
      published_at: "2026-01-20T00:00:00Z",
      metadata: { native_id: "5555", thread_id: "5555", item_type: "story" },
    },
  ];

  const pre = prevalidateCandidates(
    candidates,
    [so, hn],
    [makeAudit("se_stackoverflow", 2), makeAudit("hacker_news", 1)]
  );

  assert.equal(pre.prevalidated.length, 3);
  assert.equal(pre.rejected.length, 0);
});

test("13. HN story and comment retain native_id and thread_id and share-thread comments are not falsely discarded", async () => {
  const hn = getSourceById("hacker_news")!;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("tags=story")) {
      return jsonResponse({
        hits: [
          {
            objectID: "7000",
            title: "Cross-border invoicing delays for freelancers",
            story_text: "International bank wires keep getting stuck in compliance checks.",
            url: "https://blog.example.com/cross-border-pain?utm_source=hn",
            points: 55,
            num_comments: 18,
            created_at: "2026-02-01T00:00:00Z",
          },
        ],
      });
    }
    return jsonResponse({
      hits: [
        {
          objectID: "7042",
          story_id: 7000,
          parent_id: 7000,
          story_title: "Cross-border invoicing delays for freelancers",
          story_url: "https://blog.example.com/cross-border-pain?utm_source=hn",
          comment_text: "Same issue in India: intermediary banks hold SWIFT settlements for 6 days.",
          created_at: "2026-02-01T02:00:00Z",
        },
        {
          objectID: "7099",
          story_title: "Related compliance complaint without story_id field",
          comment_text: "Compliance forms reject freelancer invoices lacking tax codes.",
          created_at: "2026-02-02T00:00:00Z",
        },
      ],
    });
  };

  try {
    const adapterRes = await executeHackerNews(hn, ["cross border invoicing"]);
    assert.equal(adapterRes.candidates.length, 3);

    const story = adapterRes.candidates[0];
    const commentWithStoryId = adapterRes.candidates[1];
    const commentWithoutStoryId = adapterRes.candidates[2];

    assert.equal(story.metadata?.native_id, "7000");
    assert.equal(story.metadata?.item_type, "story");
    assert.equal(story.metadata?.thread_id, "7000");

    assert.equal(commentWithStoryId.metadata?.native_id, "7042");
    assert.equal(commentWithStoryId.metadata?.item_type, "comment");
    assert.equal(commentWithStoryId.metadata?.thread_id, "7000");
    assert.equal(commentWithStoryId.metadata?.parent_id, "7000");
    assert.equal(
      commentWithStoryId.url,
      "https://news.ycombinator.com/item?id=7042"
    );

    // Do not invent thread_id when comment omits story_id
    assert.equal(commentWithoutStoryId.metadata?.native_id, "7099");
    assert.equal(commentWithoutStoryId.metadata?.item_type, "comment");
    assert.equal(commentWithoutStoryId.metadata?.thread_id, null);

    const pre = prevalidateCandidates(
      adapterRes.candidates,
      [hn],
      [makeAudit("hacker_news", 3)]
    );
    assert.equal(pre.prevalidated.length, 3);
    assert.equal(pre.rejected.length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Adapter metadata preserves ERIC and ClinicalTrials native identifiers without inventing missing DOIs", async () => {
  const eric = getSourceById("eric")!;
  const ct = getSourceById("clinical_trials")!;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("api.ies.ed.gov/eric")) {
      return jsonResponse({
        response: {
          docs: [
            {
              id: "ED990011",
              title: "Assessment Rubric Consistency in Online Courses",
              description: "Study of inter-rater variance across online LMS rubrics.",
              publicationdateyear: 2025,
            },
          ],
        },
      });
    }
    return jsonResponse({
      studies: [
        {
          protocolSection: {
            identificationModule: {
              nctId: "NCT05551234",
              briefTitle: "Diagnostic Delay Reduction Trial",
            },
            descriptionModule: {
              briefSummary: "Evaluates outpatient diagnostic wait times.",
            },
          },
        },
      ],
    });
  };

  try {
    const ericRes = await executeEric(eric, ["rubric variance"]);
    const ctRes = await executeClinicalTrials(ct, ["diagnostic delay"]);
    assert.equal(ericRes.candidates[0].metadata?.native_id, "ED990011");
    assert.equal(ericRes.candidates[0].metadata?.doi, null);
    assert.equal(ctRes.candidates[0].metadata?.native_id, "NCT05551234");
  } finally {
    globalThis.fetch = origFetch;
  }
});
