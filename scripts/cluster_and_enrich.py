"""
Clustering + enrichment script for Problem Statement Itch Meter.

Reads raw_posts from Supabase, sends batches to the Groq API (openai/gpt-oss-120b) to:
1. Cluster similar complaints into distinct problem statements
2. Enrich each cluster with gap, existing solutions, affected users, scope

Writes results into `problem_statements` table, linked back to source posts.

Anti-hallucination design:
- The model is only ever shown REAL post titles/metrics it must ground on
- It's explicitly told to say "unknown" rather than invent facts
- Every output problem statement carries source_post_ids back to raw_posts
"""

import argparse
import hashlib
import json
import math
import re
import sys
import time
import requests
from datetime import datetime, timedelta, timezone

try:
    from env_config import configure_utf8_stdio, load_required_env
except ImportError:
    from scripts.env_config import configure_utf8_stdio, load_required_env

# ---- CONFIG ----
REQUIRED_ENV = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GROQ_API_KEY")

DOMAIN = "fintech"
DEFAULT_BATCH_SIZE = 40
GROQ_MODEL = "openai/gpt-oss-120b"
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"

SUPABASE_GET_TIMEOUT = (10, 30)
SUPABASE_GET_MAX_RETRIES = 2
SUPABASE_GET_BACKOFF_SECONDS = 1.0
RAW_POSTS_SELECT_FIELDS = "id,title,url,points,num_comments,created_at_source"

GROQ_MAX_RETRIES = 2
GROQ_MAX_WAIT_SECONDS = 75.0
GROQ_WAIT_BUFFER_SECONDS = 1.0
GROQ_FALLBACK_BACKOFF_SECONDS = 5.0
GROQ_PACING_TOKEN_BUFFER = 1000
GROQ_PACING_FALLBACK_SECONDS = 15.0


def get_config():
    """Load and validate required environment variables."""
    return load_required_env(REQUIRED_ENV)


_UUID_PATTERN = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


def normalize_source_post_ids(source_post_ids):
    """Trim, lowercase canonical UUIDs, deduplicate, and sort in UTF-8/C codepoint order."""
    normalized = set()
    for pid in source_post_ids or []:
        if pid is None:
            continue
        val = str(pid).strip()
        if not val:
            continue
        if _UUID_PATTERN.match(val):
            val = val.lower()
        normalized.add(val)
    return sorted(normalized)


def compute_cluster_fingerprint(domain, source_post_ids, require_non_empty=False):
    """
    Compute deterministic SHA-256 cluster fingerprint:
      SHA256(lower(trim(domain)) + ":" + ",".join(sorted(unique(non-empty source_post_ids))))
    Matches SQL `encode(sha256(convert_to(..., 'UTF8')), 'hex')` byte-for-byte.
    When require_non_empty=True (new cluster creation), rejects NULL or empty source_post_ids.
    """
    norm_domain = (domain or "").strip().lower()
    unique_ids = normalize_source_post_ids(source_post_ids)
    if require_non_empty and not unique_ids:
        raise ValueError(
            "source_post_ids must contain at least one non-empty post ID when creating a problem statement."
        )
    canonical = f"{norm_domain}:{','.join(unique_ids)}"
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _supabase_get_page(
    url,
    headers,
    params,
    *,
    operation,
    domain,
    page,
    offset,
    timeout=SUPABASE_GET_TIMEOUT,
    max_retries=SUPABASE_GET_MAX_RETRIES,
    backoff_seconds=SUPABASE_GET_BACKOFF_SECONDS,
):
    """Execute one read-only Supabase GET page request with bounded timeout retries."""
    max_attempts = max(1, 1 + max_retries)
    for attempt in range(1, max_attempts + 1):
        print(
            f"Supabase GET {operation} (domain={domain}, page={page + 1}, "
            f"offset={offset}, attempt={attempt}/{max_attempts})..."
        )
        try:
            resp = requests.get(url, headers=headers, params=params, timeout=timeout)
            resp.raise_for_status()
            return resp.json()
        except requests.Timeout:
            if attempt >= max_attempts:
                raise
            delay = backoff_seconds * attempt
            print(
                f"  Supabase GET {operation} timed out on page={page + 1}, "
                f"offset={offset} (attempt {attempt}/{max_attempts}); "
                f"retrying in {delay:.1f}s..."
            )
            if delay > 0:
                time.sleep(delay)


def fetch_existing_clusters(domain, config=None, page_size=200, max_pages=50):
    """
    Fetch existing problem_statements for a domain to identify already-clustered
    raw_post IDs and existing cluster fingerprints.
    """
    cfg = config or get_config()
    supabase_url = cfg["SUPABASE_URL"].rstrip("/")
    service_role_key = cfg["SUPABASE_SERVICE_ROLE_KEY"]
    url = f"{supabase_url}/rest/v1/problem_statements"
    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
    }

    existing_fingerprints = set()
    clustered_post_ids = set()

    for page in range(max_pages):
        offset = page * page_size
        params = {
            "select": "id,domain,source_post_ids,cluster_fingerprint",
            "domain": f"eq.{domain}",
            "order": "created_at.asc,id.asc",
            "limit": str(page_size),
            "offset": str(offset),
        }
        batch = _supabase_get_page(
            url,
            headers,
            params,
            operation="existing_clusters",
            domain=domain,
            page=page,
            offset=offset,
        )
        if not isinstance(batch, list):
            raise RuntimeError("Unexpected response shape when fetching problem_statements")
        if not batch:
            break

        for row in batch:
            src_ids = [
                str(pid).strip()
                for pid in (row.get("source_post_ids") or [])
                if pid is not None and str(pid).strip()
            ]
            clustered_post_ids.update(src_ids)
            fp = row.get("cluster_fingerprint") or compute_cluster_fingerprint(
                row.get("domain") or domain, src_ids
            )
            existing_fingerprints.add(fp)

        if len(batch) < page_size:
            break
        if page == max_pages - 1:
            print(
                f"  WARNING: fetch_existing_clusters reached max_pages={max_pages} "
                f"(loaded {len(existing_fingerprints)} clusters across {max_pages * page_size} rows); "
                f"additional clusters may be truncated."
            )

    return existing_fingerprints, clustered_post_ids


def fetch_raw_posts(domain, limit=None, page_size=100, max_pages=50, config=None):
    """
    Pull raw posts for a domain from Supabase with bounded pagination,
    ordered deterministically (most-discussed first, then id).
    """
    cfg = config or get_config()
    supabase_url = cfg["SUPABASE_URL"].rstrip("/")
    service_role_key = cfg["SUPABASE_SERVICE_ROLE_KEY"]
    url = f"{supabase_url}/rest/v1/raw_posts"
    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
    }

    all_posts = []
    remaining = limit

    for page in range(max_pages):
        current_limit = page_size if remaining is None else min(page_size, remaining)
        if current_limit <= 0:
            break

        offset = page * page_size
        params = {
            "select": RAW_POSTS_SELECT_FIELDS,
            "domain": f"eq.{domain}",
            "order": "points.desc,id.asc",
            "limit": str(current_limit),
            "offset": str(offset),
        }
        batch = _supabase_get_page(
            url,
            headers,
            params,
            operation="raw_posts",
            domain=domain,
            page=page,
            offset=offset,
        )
        if not isinstance(batch, list):
            raise RuntimeError("Unexpected response shape when fetching raw_posts")
        if not batch:
            break

        all_posts.extend(batch)
        if remaining is not None:
            remaining -= len(batch)
            if remaining <= 0:
                break
        if len(batch) < current_limit:
            break
        if page == max_pages - 1 and (remaining is None or remaining > 0):
            print(
                f"  WARNING: fetch_raw_posts reached max_pages={max_pages} "
                f"(loaded {len(all_posts)} posts for domain '{domain}'); "
                f"additional unclustered posts may be truncated."
            )

    return all_posts


def build_prompt(posts, domain=DOMAIN):
    """Construct the anti-hallucination clustering + enrichment prompt without exposing UUIDs or URLs."""
    posts_block = "\n".join(
        f"[{i}] title=\"{p.get('title', '')}\" | points={p.get('points', 0)} | "
        f"comments={p.get('num_comments', 0)}"
        for i, p in enumerate(posts)
    )

    return f"""You are analyzing REAL posts scraped from Hacker News about the "{domain}" domain.
Below is a numbered list of real posts.

STRICT RULES:
- Base every statement ONLY on the posts given below. Do not invent problems, competitors, or facts not present in these posts.
- If a post's title alone doesn't give enough detail to be confident about the gap/users, say "unknown" or "insufficient detail" rather than guessing.
- Group posts that describe the SAME or closely related underlying problem into one cluster. Skip posts that are just product announcements ("Show HN: I built...") with no clear complaint/problem UNLESS the product name itself implies a specific unmet need.
- Only create a cluster if you have reasonable grounding (at least 1 real post) — never create a cluster from nothing.

POSTS:
{posts_block}

For each cluster you find, output a JSON object with these exact fields:
- "title": short problem statement title (your synthesis, grounded in the posts)
- "summary": 2-3 sentences describing the problem, based only on the posts
- "gap": what's currently missing/underserved, based on the posts (or "unknown" if unclear)
- "existing_solutions": known existing tools/competitors mentioned or clearly implied by the posts (or "unknown")
- "affected_users": who is affected, inferred from who is posting/discussing (or "unknown")
- "scope_estimate": one of "weekend", "semester", or "funded-team" — your best estimate of how big a project solving this would be
- "confidence": "low" if only 1 source post, "medium" if 2-3, "high" if 4+
- "source_indices": list of the [N] index numbers of posts used for this cluster (referencing the numbers above)

Respond with ONLY a JSON object of the form {{"clusters": [ ... ]}}, where each element of the "clusters" array is an object with the fields described above. No other text, no markdown fences."""


_DURATION_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(ms|h|m|s)", re.IGNORECASE)
_TRY_AGAIN_RE = re.compile(
    r"try again in\s+((?:\d+(?:\.\d+)?\s*(?:ms|h|m|s)\s*)+)",
    re.IGNORECASE,
)
_LIMIT_REQ_RE = re.compile(
    r"limit\s+(\d+)\s*,\s*used\s+\d+\s*,\s*requested\s+(\d+)",
    re.IGNORECASE,
)


def _get_header_ci(headers, name):
    """Case-insensitive header lookup supporting both Requests headers and plain dicts."""
    if not headers:
        return None
    target = name.lower()
    for key, value in headers.items():
        if str(key).lower() == target:
            return value
    return None


def _parse_optional_int(value):
    """Parse an integer header value safely, returning None when invalid."""
    if value is None:
        return None
    try:
        parsed = int(str(value).strip())
        return parsed
    except (TypeError, ValueError):
        return None


def _parse_groq_duration_seconds(value):
    """
    Parse Groq duration headers/strings into seconds.
    Supports numeric seconds ('12', '7.5') and compound units ('7.66s', '500ms', '2m59.56s', '1h2m').
    Returns None for invalid, negative, or non-finite values.
    """
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None

    try:
        numeric = float(text)
        if math.isfinite(numeric) and numeric >= 0:
            return numeric
        return None
    except ValueError:
        pass

    matches = list(_DURATION_TOKEN_RE.finditer(text))
    if not matches:
        return None
    if _DURATION_TOKEN_RE.sub("", text).strip():
        return None

    total_seconds = 0.0
    for m in matches:
        amount = float(m.group(1))
        unit = m.group(2).lower()
        if unit == "ms":
            total_seconds += amount / 1000.0
        elif unit == "s":
            total_seconds += amount
        elif unit == "m":
            total_seconds += amount * 60.0
        elif unit == "h":
            total_seconds += amount * 3600.0

    return total_seconds if math.isfinite(total_seconds) and total_seconds >= 0 else None


def _extract_groq_telemetry(headers, data=None):
    """
    Extract usage metrics and Groq rate-limit headers from an API response.
    Groq header semantics:
      - x-ratelimit-*-requests: daily request quota (RPD)
      - x-ratelimit-*-tokens: per-minute token quota (TPM)
    """
    usage_raw = data.get("usage") if isinstance(data, dict) else None
    usage = usage_raw if isinstance(usage_raw, dict) else {}

    prompt_tokens = _parse_optional_int(usage.get("prompt_tokens"))
    completion_tokens = _parse_optional_int(usage.get("completion_tokens"))
    total_tokens = _parse_optional_int(usage.get("total_tokens"))
    if total_tokens is None and prompt_tokens is not None and completion_tokens is not None:
        total_tokens = prompt_tokens + completion_tokens
    details_raw = usage.get("completion_tokens_details")
    details = details_raw if isinstance(details_raw, dict) else {}
    reasoning_tokens = _parse_optional_int(details.get("reasoning_tokens"))

    return {
        "usage": {
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": total_tokens,
            "reasoning_tokens": reasoning_tokens,
        },
        "rate_limit": {
            "limit_requests": _parse_optional_int(_get_header_ci(headers, "x-ratelimit-limit-requests")),
            "remaining_requests": _parse_optional_int(_get_header_ci(headers, "x-ratelimit-remaining-requests")),
            "reset_requests_seconds": _parse_groq_duration_seconds(
                _get_header_ci(headers, "x-ratelimit-reset-requests")
            ),
            "limit_tokens": _parse_optional_int(_get_header_ci(headers, "x-ratelimit-limit-tokens")),
            "remaining_tokens": _parse_optional_int(_get_header_ci(headers, "x-ratelimit-remaining-tokens")),
            "reset_tokens_seconds": _parse_groq_duration_seconds(
                _get_header_ci(headers, "x-ratelimit-reset-tokens")
            ),
        },
    }


def _classify_groq_429(resp):
    """
    Inspect Groq HTTP 429 headers and JSON error body to classify the rate limit as
    TPM, RPM, RPD, TPD, or unknown, without fabricating TPM from unsupported responses.
    """
    headers = getattr(resp, "headers", None) or {}
    retry_after_s = _parse_groq_duration_seconds(_get_header_ci(headers, "retry-after"))
    rem_req = _parse_optional_int(_get_header_ci(headers, "x-ratelimit-remaining-requests"))
    rem_tok = _parse_optional_int(_get_header_ci(headers, "x-ratelimit-remaining-tokens"))
    reset_req_s = _parse_groq_duration_seconds(_get_header_ci(headers, "x-ratelimit-reset-requests"))
    reset_tok_s = _parse_groq_duration_seconds(_get_header_ci(headers, "x-ratelimit-reset-tokens"))

    error_code = None
    error_message = ""
    try:
        payload = resp.json()
    except ValueError:
        payload = None

    if isinstance(payload, dict):
        err_obj = payload.get("error")
        if isinstance(err_obj, dict):
            if err_obj.get("code") is not None:
                error_code = str(err_obj.get("code")).strip()
            if err_obj.get("message") is not None:
                error_message = str(err_obj.get("message")).strip()

    msg_lower = error_message.lower()
    if (
        "requests per day" in msg_lower
        or "(rpd)" in msg_lower
        or re.search(r"\brpd\b", msg_lower)
    ):
        limit_type = "RPD"
    elif (
        "tokens per day" in msg_lower
        or "(tpd)" in msg_lower
        or re.search(r"\btpd\b", msg_lower)
    ):
        limit_type = "TPD"
    elif (
        "requests per minute" in msg_lower
        or "(rpm)" in msg_lower
        or re.search(r"\brpm\b", msg_lower)
    ):
        limit_type = "RPM"
    elif (
        "tokens per minute" in msg_lower
        or "(tpm)" in msg_lower
        or re.search(r"\btpm\b", msg_lower)
    ):
        limit_type = "TPM"
    elif rem_req == 0:
        limit_type = "RPD"
    elif rem_tok == 0:
        limit_type = "TPM"
    else:
        limit_type = "unknown"

    oversize_request = False
    limit_match = _LIMIT_REQ_RE.search(error_message)
    if limit_match:
        limit_val = int(limit_match.group(1))
        requested_val = int(limit_match.group(2))
        if requested_val > limit_val:
            oversize_request = True

    msg_wait_s = None
    try_again_match = _TRY_AGAIN_RE.search(error_message)
    if try_again_match:
        msg_wait_s = _parse_groq_duration_seconds(try_again_match.group(1))

    if retry_after_s is not None:
        raw_wait_s = retry_after_s
        wait_source = "retry-after"
    elif limit_type == "TPM" and reset_tok_s is not None:
        raw_wait_s = reset_tok_s
        wait_source = "x-ratelimit-reset-tokens"
    elif limit_type == "TPM" and msg_wait_s is not None:
        raw_wait_s = msg_wait_s
        wait_source = "error.message"
    else:
        # Note: x-ratelimit-reset-requests is RPD reset, never RPM reset.
        raw_wait_s = None
        wait_source = "fallback"

    return {
        "limit_type": limit_type,
        "error_code": error_code,
        "oversize_request": oversize_request,
        "raw_wait_seconds": raw_wait_s,
        "wait_source": wait_source,
        "remaining_requests": rem_req,
        "remaining_tokens": rem_tok,
        "reset_requests_seconds": reset_req_s,
        "reset_tokens_seconds": reset_tok_s,
    }


def call_groq_with_telemetry(
    prompt,
    config=None,
    max_retries=GROQ_MAX_RETRIES,
    max_wait_seconds=GROQ_MAX_WAIT_SECONDS,
):
    """
    Send prompt to Groq (gpt-oss-120b) with rate-limit inspection and bounded retries
    strictly for transient per-minute (TPM/RPM) 429 responses.
    Returns (clusters, telemetry).
    """
    cfg = config or get_config()
    headers = {
        "Authorization": f"Bearer {cfg['GROQ_API_KEY']}",
        "Content-Type": "application/json",
    }
    body = {
        "model": GROQ_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.2,
        "max_tokens": 4096,
        "response_format": {"type": "json_object"},
    }

    max_attempts = max(1, 1 + max_retries)
    for attempt in range(1, max_attempts + 1):
        try:
            resp = requests.post(GROQ_URL, headers=headers, json=body, timeout=60)
        except (requests.Timeout, requests.ConnectionError) as exc:
            if attempt >= max_attempts:
                raise
            delay = min(max_wait_seconds, GROQ_FALLBACK_BACKOFF_SECONDS * attempt)
            print(
                f"  Groq transient network error ({type(exc).__name__}, "
                f"attempt={attempt}/{max_attempts}); waiting {delay:.1f}s before retry..."
            )
            if delay > 0:
                time.sleep(delay)
            continue

        if 500 <= resp.status_code < 600:
            if attempt < max_attempts:
                delay = min(max_wait_seconds, GROQ_FALLBACK_BACKOFF_SECONDS * attempt)
                print(
                    f"  Groq transient server error (HTTP {resp.status_code}, "
                    f"attempt={attempt}/{max_attempts}); waiting {delay:.1f}s before retry..."
                )
                if delay > 0:
                    time.sleep(delay)
                continue
            resp.raise_for_status()

        if resp.status_code == 429:
            info = _classify_groq_429(resp)
            limit_type = info["limit_type"]
            raw_wait = info["raw_wait_seconds"]

            if limit_type in ("RPD", "TPD"):
                reset_s = (
                    info["reset_requests_seconds"]
                    if limit_type == "RPD" and info["reset_requests_seconds"] is not None
                    else raw_wait
                )
                reset_hint = f"{reset_s:.1f}s" if reset_s is not None else "unknown"
                raise RuntimeError(
                    f"Groq API daily rate limit exhausted ({limit_type}; "
                    f"remaining_rpd_requests={info['remaining_requests']}, "
                    f"remaining_tpm_tokens={info['remaining_tokens']}, "
                    f"reset={reset_hint})."
                )

            if limit_type == "unknown":
                raise RuntimeError(
                    f"Groq API rate limit exceeded with unknown cause "
                    f"(code={info['error_code']}, retry_after={raw_wait}); "
                    f"failing safely without retry."
                )

            if info["oversize_request"]:
                raise RuntimeError(
                    f"Groq API request permanently exceeds {limit_type} limit for "
                    f"model {GROQ_MODEL}; waiting will not resolve this batch."
                )

            if raw_wait is not None and raw_wait > max_wait_seconds:
                raise RuntimeError(
                    f"Groq API {limit_type} wait ({raw_wait:.1f}s via {info['wait_source']}) "
                    f"exceeds max allowed wait ({max_wait_seconds:.1f}s)."
                )

            if attempt >= max_attempts:
                raise RuntimeError(
                    f"Groq API {limit_type} rate limit persisted after {max_attempts} attempts "
                    f"(remaining_tokens={info['remaining_tokens']}, "
                    f"remaining_requests={info['remaining_requests']})."
                )

            base_wait = (
                raw_wait
                if raw_wait is not None
                else GROQ_FALLBACK_BACKOFF_SECONDS * attempt
            )
            wait_seconds = min(max_wait_seconds, max(0.0, base_wait) + GROQ_WAIT_BUFFER_SECONDS)
            print(
                f"  Groq rate limited ({limit_type}, source={info['wait_source']}, "
                f"attempt={attempt}/{max_attempts}); waiting {wait_seconds:.1f}s before retry..."
            )
            if wait_seconds > 0:
                time.sleep(wait_seconds)
            continue

        resp.raise_for_status()
        data = resp.json()
        telemetry = _extract_groq_telemetry(getattr(resp, "headers", None), data)

        choices = data.get("choices") if isinstance(data, dict) else None
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise RuntimeError("Groq API returned unexpected response shape: missing choices.")
        choice0 = choices[0]
        finish_reason = choice0.get("finish_reason")
        message = choice0.get("message")
        if not isinstance(message, dict):
            raise RuntimeError(
                f"Groq API returned unexpected choice shape: missing message "
                f"(finish_reason={finish_reason})."
            )

        reasoning_tokens = telemetry["usage"].get("reasoning_tokens")
        reasoning_suffix = (
            f", reasoning_tokens={reasoning_tokens}"
            if reasoning_tokens is not None
            else ""
        )

        content = message.get("content")
        if not isinstance(content, str) or not content.strip():
            raise RuntimeError(
                f"Groq API returned empty content "
                f"(finish_reason={finish_reason}{reasoning_suffix})."
            )

        text = content.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
        if not text:
            raise RuntimeError(
                f"Groq API returned empty content "
                f"(finish_reason={finish_reason}{reasoning_suffix})."
            )

        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            print("  ! Raw model output that failed to parse:")
            print(text[:1000])
            raise

        top_level_keys = list(parsed.keys()) if isinstance(parsed, dict) else None
        telemetry["finish_reason"] = finish_reason
        telemetry["top_level_keys"] = top_level_keys

        # json_object mode requires a top-level object, so we ask for {"clusters": [...]}
        if isinstance(parsed, dict):
            if "clusters" not in parsed:
                raise RuntimeError(
                    f"Groq JSON response missing 'clusters' key "
                    f"(top_level_keys={top_level_keys}, finish_reason={finish_reason}{reasoning_suffix})."
                )
            clusters = parsed["clusters"]
            if not isinstance(clusters, list):
                raise RuntimeError(
                    f"Groq JSON 'clusters' value must be a list, got {type(clusters).__name__} "
                    f"(top_level_keys={top_level_keys}, finish_reason={finish_reason}{reasoning_suffix})."
                )
        elif isinstance(parsed, list):
            clusters = parsed
        else:
            raise RuntimeError(
                f"Groq JSON response must be a dict or list, got {type(parsed).__name__} "
                f"(finish_reason={finish_reason}{reasoning_suffix})."
            )

        return clusters, telemetry

    raise RuntimeError("Groq request failed unexpectedly after exhausting attempts.")


def call_groq(prompt, config=None):
    """Send prompt to Groq (gpt-oss-120b) and return parsed JSON array."""
    clusters, _ = call_groq_with_telemetry(prompt, config=config)
    return clusters


def compute_itch_score(source_posts):
    """
    Pure-math itch score from real post metrics. No AI involved.
    - Raw engagement: upvotes + comments (weighted higher, since replying takes more effort)
    - Recency weight: posts from the last 30 days count full, older posts decay
    - Source diversity: more distinct posts backing a problem = more confidence
    """
    if not source_posts:
        return 0.0

    now = datetime.now(timezone.utc)
    total_engagement = 0.0

    for p in source_posts:
        points = p.get("points") or 0
        comments = p.get("num_comments") or 0
        engagement = points + (comments * 2)

        created_str = p.get("created_at_source")
        recency_weight = 0.5  # default if no date available
        if created_str:
            try:
                created = datetime.fromisoformat(created_str.replace("Z", "+00:00"))
                days_old = (now - created).days
                if days_old <= 30:
                    recency_weight = 1.0
                elif days_old <= 90:
                    recency_weight = 0.75
                elif days_old <= 180:
                    recency_weight = 0.5
                else:
                    recency_weight = 0.25
            except ValueError:
                pass

        total_engagement += engagement * recency_weight

    source_diversity_multiplier = min(len(source_posts), 5) / 5  # caps at 5 sources
    raw_score = total_engagement * (0.5 + 0.5 * source_diversity_multiplier)

    # Normalize to a friendlier 0-100 scale (log-ish compression so outliers don't dominate)
    normalized = min(100, round(10 * math.log10(raw_score + 1) * 5, 1))
    return normalized


def build_cluster_rows(
    clusters,
    posts,
    domain=DOMAIN,
    existing_fingerprints=None,
):
    """Map LLM clusters into idempotent rows keyed by cluster_fingerprint."""
    seen_fingerprints = set(existing_fingerprints or ())
    rows = []
    skipped_duplicates = 0
    skipped_ungrounded = 0

    for c in clusters:
        raw_indices = c.get("source_indices")
        indices = raw_indices if isinstance(raw_indices, list) else []
        seen_post_ids = set()
        source_posts = []
        for idx in indices:
            if isinstance(idx, bool) or not isinstance(idx, int) or idx < 0 or idx >= len(posts):
                continue
            post = posts[idx]
            pid = str(post.get("id") or "").strip()
            if _UUID_PATTERN.match(pid):
                pid = pid.lower()
            if not pid or pid in seen_post_ids:
                continue
            seen_post_ids.add(pid)
            source_posts.append(post)

        if not source_posts:
            skipped_ungrounded += 1
            continue  # never insert an ungrounded problem statement

        source_post_ids = [
            str(p["id"]).strip().lower()
            if _UUID_PATTERN.match(str(p["id"]).strip())
            else str(p["id"]).strip()
            for p in source_posts
        ]
        fingerprint = compute_cluster_fingerprint(
            domain, source_post_ids, require_non_empty=True
        )
        if fingerprint in seen_fingerprints:
            skipped_duplicates += 1
            continue
        seen_fingerprints.add(fingerprint)

        rows.append({
            "domain": domain,
            "title": c.get("title", "Untitled"),
            "summary": c.get("summary", ""),
            "gap": c.get("gap", "unknown"),
            "existing_solutions": c.get("existing_solutions", "unknown"),
            "affected_users": c.get("affected_users", "unknown"),
            "scope_estimate": c.get("scope_estimate", "unknown"),
            "confidence": c.get("confidence", "low"),
            "source_post_ids": source_post_ids,
            "itch_score": compute_itch_score(source_posts),
            "cluster_fingerprint": fingerprint,
        })

    return rows, skipped_duplicates, skipped_ungrounded


def insert_problem_statements(
    clusters,
    posts,
    config=None,
    domain=DOMAIN,
    existing_fingerprints=None,
):
    """Map source_indices back to real post UUIDs and upsert idempotently into Supabase."""
    rows, skipped_duplicates, skipped_ungrounded = build_cluster_rows(
        clusters,
        posts,
        domain=domain,
        existing_fingerprints=existing_fingerprints,
    )

    if not rows:
        print(
            f"  No new clusters to insert (skipped duplicates: {skipped_duplicates}, "
            f"ungrounded: {skipped_ungrounded})."
        )
        return {
            "inserted": 0,
            "skipped_duplicates": skipped_duplicates,
            "skipped_ungrounded": skipped_ungrounded,
        }

    cfg = config or get_config()
    supabase_url = cfg["SUPABASE_URL"].rstrip("/")
    service_role_key = cfg["SUPABASE_SERVICE_ROLE_KEY"]
    url = f"{supabase_url}/rest/v1/problem_statements?on_conflict=cluster_fingerprint"
    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
        "Content-Type": "application/json",
        "Prefer": "resolution=ignore-duplicates,return=representation",
    }

    print(
        f"Supabase POST problem_statements (domain={domain}, rows={len(rows)}, attempt=1/1)..."
    )
    resp = requests.post(url, headers=headers, json=rows, timeout=30)
    if resp.status_code not in (200, 201, 204):
        raise RuntimeError(f"Insert failed ({resp.status_code}): {resp.text[:400]}")

    inserted_count = len(rows)
    db_conflicts = 0
    if resp.text and resp.text.strip():
        try:
            body = resp.json()
            if isinstance(body, list):
                inserted_count = len(body)
                db_conflicts = max(0, len(rows) - inserted_count)
        except ValueError:
            pass

    if existing_fingerprints is not None:
        for row in rows:
            existing_fingerprints.add(row["cluster_fingerprint"])

    total_dup_skipped = skipped_duplicates + db_conflicts
    print(
        f"  Inserted {inserted_count} new problem statements "
        f"(duplicates skipped: {total_dup_skipped}, ungrounded: {skipped_ungrounded})"
    )
    return {
        "inserted": inserted_count,
        "skipped_duplicates": total_dup_skipped,
        "skipped_ungrounded": skipped_ungrounded,
    }


def run_clustering_pipeline(
    domain=DOMAIN,
    batch_size=DEFAULT_BATCH_SIZE,
    config=None,
    dry_run=False,
):
    """Fetch unclustered raw posts across pages and enrich/upsert in bounded batches."""
    domain = (domain or "").strip().lower()
    if not domain:
        raise ValueError("Domain must be a non-empty string.")
    if isinstance(batch_size, bool) or not isinstance(batch_size, int) or batch_size < 1:
        raise ValueError("batch_size must be a positive integer.")
    cfg = config or get_config()
    existing_fingerprints, clustered_post_ids = fetch_existing_clusters(
        domain, config=cfg
    )
    all_posts = fetch_raw_posts(domain, config=cfg)

    if not all_posts:
        print("No posts found — run the scraper first.")
        return {
            "dry_run": dry_run,
            "total_posts": 0,
            "already_clustered_skipped": 0,
            "unclustered_processed": 0,
            "batches": 0,
            "inserted": 0,
            "skipped_duplicates": 0,
        }

    unclustered_posts = [
        p for p in all_posts if str(p.get("id") or "").strip() not in clustered_post_ids
    ]
    already_clustered = len(all_posts) - len(unclustered_posts)

    print(
        f"Found {len(all_posts)} raw posts for domain '{domain}' "
        f"(already clustered: {already_clustered}, unclustered: {len(unclustered_posts)})."
    )

    if not unclustered_posts:
        print("All fetched raw posts are already clustered — nothing to insert.")
        return {
            "dry_run": dry_run,
            "total_posts": len(all_posts),
            "already_clustered_skipped": already_clustered,
            "unclustered_processed": 0,
            "batches": 0,
            "inserted": 0,
            "skipped_duplicates": 0,
        }

    planned_batches = math.ceil(len(unclustered_posts) / batch_size)
    if dry_run:
        print(
            f"[DRY-RUN] Would send {len(unclustered_posts)} unclustered post(s) "
            f"to Groq in {planned_batches} batch(es) (batch_size={batch_size}) "
            f"without modifying Supabase."
        )
        return {
            "dry_run": True,
            "total_posts": len(all_posts),
            "already_clustered_skipped": already_clustered,
            "unclustered_processed": len(unclustered_posts),
            "batches": planned_batches,
            "inserted": 0,
            "skipped_duplicates": 0,
        }

    total_inserted = 0
    total_dups = 0
    batches = 0
    committed_batches = 0
    last_observed_tokens = None

    for start in range(0, len(unclustered_posts), batch_size):
        batch = unclustered_posts[start : start + batch_size]
        batches += 1
        has_more_batches = (start + batch_size) < len(unclustered_posts)
        print(
            f"Sending batch {batches} ({len(batch)} posts) to Groq for clustering + enrichment..."
        )
        prompt = build_prompt(batch, domain=domain)
        try:
            clusters, telemetry = call_groq_with_telemetry(prompt, config=cfg)
            usage = telemetry["usage"]
            rate_limit = telemetry["rate_limit"]
            if usage["total_tokens"] is not None:
                last_observed_tokens = usage["total_tokens"]
            reasoning_part = (
                f", reasoning_tokens={usage['reasoning_tokens']}"
                if usage.get("reasoning_tokens") is not None
                else ""
            )
            print(
                f"  Groq returned {len(clusters)} clusters "
                f"(finish_reason={telemetry.get('finish_reason')}, "
                f"tokens={usage['total_tokens']}{reasoning_part}, "
                f"remaining_tokens={rate_limit['remaining_tokens']}, "
                f"remaining_requests={rate_limit['remaining_requests']})"
            )
            res = insert_problem_statements(
                clusters,
                batch,
                config=cfg,
                domain=domain,
                existing_fingerprints=existing_fingerprints,
            )
            committed_batches += 1
            total_inserted += res["inserted"]
            total_dups += res["skipped_duplicates"]
        except (requests.RequestException, json.JSONDecodeError, RuntimeError) as exc:
            raise RuntimeError(
                f"Batch {batches} failed after {committed_batches} committed batch(es) "
                f"({total_inserted} cluster(s) persisted): {exc}"
            ) from exc

        if has_more_batches:
            rem_requests = rate_limit["remaining_requests"]
            if rem_requests == 0:
                reset_req = rate_limit["reset_requests_seconds"]
                reset_hint = f"{reset_req:.1f}s" if reset_req is not None else "unknown"
                raise RuntimeError(
                    f"Stopped after {committed_batches} committed batch(es) "
                    f"({total_inserted} cluster(s) persisted): Groq daily request quota "
                    f"exhausted (remaining_requests=0, reset={reset_hint})."
                )

            rem_tokens = rate_limit["remaining_tokens"]
            reset_tok = rate_limit["reset_tokens_seconds"]
            if rem_tokens is not None:
                estimated_need = (
                    (last_observed_tokens + GROQ_PACING_TOKEN_BUFFER)
                    if last_observed_tokens is not None
                    else (
                        int(rate_limit["limit_tokens"] * 0.5)
                        if rate_limit["limit_tokens"] is not None
                        else 4000
                    )
                )
                if rem_tokens < estimated_need:
                    cooldown = (
                        min(
                            GROQ_MAX_WAIT_SECONDS,
                            max(0.0, reset_tok) + GROQ_WAIT_BUFFER_SECONDS,
                        )
                        if reset_tok is not None
                        else GROQ_PACING_FALLBACK_SECONDS
                    )
                    print(
                        f"  Cooling down {cooldown:.1f}s before batch {batches + 1} "
                        f"(remaining_tokens={rem_tokens}, estimated_need={estimated_need})..."
                    )
                    if cooldown > 0:
                        time.sleep(cooldown)

    return {
        "dry_run": False,
        "total_posts": len(all_posts),
        "already_clustered_skipped": already_clustered,
        "unclustered_processed": len(unclustered_posts),
        "batches": batches,
        "inserted": total_inserted,
        "skipped_duplicates": total_dups,
    }


def _parse_non_empty_domain(raw_domain):
    """Normalize --domain flag and reject blank or whitespace-only values."""
    normalized = (raw_domain or "").strip().lower()
    if not normalized:
        raise argparse.ArgumentTypeError("Domain must be a non-empty string.")
    return normalized


def _parse_positive_batch_size(raw_value):
    """Validate --batch-size as a positive integer."""
    try:
        parsed = int(raw_value)
    except (TypeError, ValueError) as exc:
        raise argparse.ArgumentTypeError(
            f"batch-size must be a positive integer, got {raw_value!r}."
        ) from exc
    if parsed < 1:
        raise argparse.ArgumentTypeError("batch-size must be >= 1.")
    return parsed


def parse_args(argv=None):
    """Parse CLI arguments for clustering and enrichment."""
    parser = argparse.ArgumentParser(
        description="Cluster unclustered raw_posts into problem_statements for a target domain."
    )
    parser.add_argument(
        "--domain",
        default=DOMAIN,
        type=_parse_non_empty_domain,
        help=f"Target domain slug (default: {DOMAIN}).",
    )
    parser.add_argument(
        "--batch-size",
        default=DEFAULT_BATCH_SIZE,
        type=_parse_positive_batch_size,
        help=f"Number of unclustered posts per Groq batch (default: {DEFAULT_BATCH_SIZE}).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview unclustered post/batch counts without calling Groq or writing to Supabase.",
    )
    return parser.parse_args(argv)


def main(argv=None):
    configure_utf8_stdio()
    args = parse_args(argv)

    try:
        config = get_config()
    except RuntimeError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        raise SystemExit(1)

    try:
        summary = run_clustering_pipeline(
            domain=args.domain,
            batch_size=args.batch_size,
            config=config,
            dry_run=args.dry_run,
        )
    except (requests.RequestException, json.JSONDecodeError, RuntimeError, ValueError) as exc:
        print(f"Clustering pipeline failed: {exc}", file=sys.stderr)
        raise SystemExit(1)

    prefix = "[DRY-RUN] " if summary.get("dry_run") else ""
    print(
        f"\n{prefix}Done (domain '{args.domain}'). "
        f"Processed {summary['unclustered_processed']} unclustered posts in "
        f"{summary['batches']} batch(es); inserted {summary['inserted']} clusters, "
        f"skipped {summary['already_clustered_skipped']} already-clustered posts and "
        f"{summary['skipped_duplicates']} duplicate clusters."
    )


if __name__ == "__main__":
    main()
