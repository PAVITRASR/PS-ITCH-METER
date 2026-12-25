import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_API_BODY_BYTES,
  mapUpstreamErrorToHttp,
  parseBoundedJsonBody,
} from "../lib/apiValidation";
import { fetchJinaReaderExcerpt } from "../lib/evidence/adapters/webSearch";
import { enforceRateLimit } from "../lib/rateLimit";
import { getFaviconUrl, isSafePublicFetchUrl, safeHttpUrl } from "../lib/urlUtils";

test("1. safeHttpUrl permits public http/https and rejects credentials or unsafe schemes", () => {
  assert.equal(safeHttpUrl("https://example.com/path?q=1"), "https://example.com/path?q=1");
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com/");
  assert.equal(safeHttpUrl("https://user:pass@example.com/"), null);
  assert.equal(safeHttpUrl("https://trusted.com@evil.example/"), null);
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(safeHttpUrl("data:text/html,hi"), null);
  assert.equal(
    getFaviconUrl("https://www.reddit.com/r/devops"),
    "https://www.google.com/s2/favicons?domain=www.reddit.com&sz=32"
  );
  assert.equal(getFaviconUrl("http://localhost/"), null);
});

test("2. isSafePublicFetchUrl and Jina Reader reject loopback, RFC1918, metadata, internal hosts, and custom ports", async () => {
  const unsafeUrls = [
    "http://localhost/admin",
    "http://127.0.0.1/health",
    "http://[::1]/secret",
    "http://[::ffff:127.0.0.1]/secret",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/internal",
    "http://172.16.4.2/internal",
    "http://192.168.1.10/router",
    "http://0.0.0.0/",
    "http://redis/",
    "http://service.internal/metrics",
    "https://printer.local/",
    "https://example.com:8443/custom",
    "https://user:pass@example.com/private",
    "https://r.jina.ai/https://example.com",
  ];

  for (const url of unsafeUrls) {
    assert.equal(isSafePublicFetchUrl(url), false, `Must reject ${url}`);
  }

  assert.equal(isSafePublicFetchUrl("https://www.reddit.com/r/saas/comments/1/"), true);
  assert.equal(isSafePublicFetchUrl("https://example.com:443/docs"), true);

  const origFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("Should never fetch unsafe SSRF targets");
  };

  try {
    for (const url of unsafeUrls) {
      const res = await fetchJinaReaderExcerpt(url, 50);
      assert.equal(res, null);
    }
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("3. parseBoundedJsonBody enforces payload limits (413) and malformed JSON handling (400)", async () => {
  const okReq = new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ statement: "Valid statement about API billing failures." }),
  });
  const okRes = await parseBoundedJsonBody(okReq);
  assert.equal(okRes.ok, true);

  const badJsonReq = new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not valid json",
  });
  const badRes = await parseBoundedJsonBody(badJsonReq);
  assert.equal(badRes.ok, false);
  if (!badRes.ok) {
    assert.equal(badRes.status, 400);
  }

  const bigBody = JSON.stringify({ statement: "a".repeat(MAX_API_BODY_BYTES + 200) });
  const bigReq = new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: bigBody,
  });
  const bigRes = await parseBoundedJsonBody(bigReq);
  assert.equal(bigRes.ok, false);
  if (!bigRes.ok) {
    assert.equal(bigRes.status, 413);
  }

  // Also test header-declared oversized payload
  const headerOversizedReq = new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(MAX_API_BODY_BYTES + 1),
    },
    body: JSON.stringify({ statement: "small" }),
  });
  const headerRes = await parseBoundedJsonBody(headerOversizedReq);
  assert.equal(headerRes.ok, false);
  if (!headerRes.ok) {
    assert.equal(headerRes.status, 413);
  }
});

test("4. mapUpstreamErrorToHttp maps SyntaxError to 502 and preserves 429/503/504 mappings", () => {
  const syntaxMapped = mapUpstreamErrorToHttp(
    new SyntaxError("Unexpected token '<' in JSON"),
    "Analysis failed"
  );
  assert.equal(syntaxMapped.status, 502);

  const rateMapped = mapUpstreamErrorToHttp(
    new Error("Groq API error (429): Too Many Requests"),
    "Analysis failed"
  );
  assert.equal(rateMapped.status, 429);

  const authMapped = mapUpstreamErrorToHttp(
    new Error("Groq API error (401): Invalid key"),
    "Analysis failed"
  );
  assert.equal(authMapped.status, 503);
});

test("5. enforceRateLimit reports minimum remaining quota across per-IP and global buckets", async () => {
  const req = new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "x-vercel-forwarded-for": "203.0.113.10" },
  });

  const decision = await enforceRateLimit(req, "analyze", {
    config: { ipLimit: 5, globalLimit: 30, windowSeconds: 60 },
    rpcRunner: async ({ bucketKey }) => {
      if (bucketKey.includes(":ip:")) {
        return {
          data: {
            allowed: true,
            current_count: 1,
            remaining: 4,
            retry_after_seconds: 0,
            reset_at: new Date(Date.now() + 60_000).toISOString(),
          },
          error: null,
        };
      }
      return {
        data: {
          allowed: true,
          current_count: 29,
          remaining: 1,
          retry_after_seconds: 0,
          reset_at: new Date(Date.now() + 60_000).toISOString(),
        },
        error: null,
      };
    },
  });

  assert.equal(decision.allowed, true);
  assert.equal(decision.headers["X-RateLimit-Remaining"], "1");
});
