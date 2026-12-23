"""
Hacker News scraper for Problem Statement Itch Meter.
Pulls real posts matching domain keywords from HN's Algolia Search API
(no auth needed) and inserts them into Supabase `raw_posts` table.
"""

import argparse
import sys
import time
import requests
from datetime import datetime, timedelta, timezone

try:
    from env_config import configure_utf8_stdio, load_required_env
except ImportError:
    from scripts.env_config import configure_utf8_stdio, load_required_env

# ---- CONFIG ----
REQUIRED_ENV = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")

DOMAIN = "fintech"
DOMAIN_KEYWORDS = {
    "fintech": [
        "fintech frustrating",
        "banking app hate",
        "payment processing broken",
        "invoicing pain",
        "expense tracking annoying",
        "wish there was a fintech",
        "budgeting app problem",
        "credit card fees hate",
        "stripe alternative",
        "accounting software pain",
        "personal finance frustrating",
        "tax software broken",
        "cross border payments slow",
        "crypto wallet annoying",
        "subscription billing pain",
        "small business banking problem",
    ],
    "devtools": [
        "ci cd pipeline slow",
        "kubernetes debugging painful",
        "cloud observability expensive",
        "local dev environment broken",
        "api documentation frustrating",
        "docker build slow",
        "terraform state pain",
        "monitoring alerting fatigue",
    ],
    "security": [
        "soc2 compliance painful",
        "iam permissions nightmare",
        "secrets management annoying",
        "vulnerability scanner noisy",
        "oauth implementation frustrating",
        "dependency audit broken",
        "sso tax enterprise",
        "security questionnaire pain",
    ],
    "ai_tooling": [
        "llm evaluation broken",
        "rag retrieval inaccurate",
        "ai agent unreliable",
        "llm latency unpredictable",
        "prompt debugging frustrating",
        "structured json llm fail",
        "ai coding tool annoying",
        "vector database pain",
    ],
    "healthcare": [
        "ehr interoperability broken",
        "medical billing frustrating",
        "health insurance prior authorization",
        "patient portal unusable",
        "healthcare scheduling pain",
        "clinical documentation burden",
        "hipaa compliance annoying",
        "electronic health records hate",
    ],
}
KEYWORDS = DOMAIN_KEYWORDS[DOMAIN]

HN_SEARCH_URL = "https://hn.algolia.com/api/v1/search"
HTTP_MAX_RETRIES = 2
HTTP_BACKOFF_SECONDS = 1.0


def _normalize_domain(raw_domain):
    """Normalize --domain flag and reject unsupported domains."""
    normalized = (raw_domain or "").strip().lower()
    if normalized not in DOMAIN_KEYWORDS:
        supported = ", ".join(sorted(DOMAIN_KEYWORDS.keys()))
        raise argparse.ArgumentTypeError(
            f"Unsupported domain {raw_domain!r}. Supported domains: {supported}."
        )
    return normalized


def parse_args(argv=None):
    """Parse CLI arguments for Hacker News scraping."""
    parser = argparse.ArgumentParser(
        description="Scrape Hacker News stories into Supabase raw_posts for a target domain."
    )
    parser.add_argument(
        "--domain",
        default=DOMAIN,
        type=_normalize_domain,
        help=(
            f"Target domain slug (default: {DOMAIN}; "
            f"supported: {', '.join(sorted(DOMAIN_KEYWORDS.keys()))})."
        ),
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Fetch and deduplicate Hacker News posts without inserting into Supabase.",
    )
    return parser.parse_args(argv)


def _request_with_retry(
    method,
    url,
    *,
    operation,
    max_retries=HTTP_MAX_RETRIES,
    backoff_seconds=HTTP_BACKOFF_SECONDS,
    **kwargs,
):
    """Execute HTTP GET/POST with bounded retries for transient 429, 5xx, and network errors."""
    max_attempts = max(1, 1 + max_retries)
    request_fn = requests.get if method == "GET" else requests.post

    for attempt in range(1, max_attempts + 1):
        try:
            resp = request_fn(url, **kwargs)
        except (requests.Timeout, requests.ConnectionError) as exc:
            if attempt >= max_attempts:
                raise
            delay = backoff_seconds * attempt
            print(
                f"  {operation} transient network error ({type(exc).__name__}; "
                f"attempt {attempt}/{max_attempts}); retrying in {delay:.1f}s..."
            )
            if delay > 0:
                time.sleep(delay)
            continue

        status = getattr(resp, "status_code", 200)
        if status == 429 or (500 <= status < 600):
            if attempt >= max_attempts:
                return resp
            delay = backoff_seconds * attempt
            if status == 429:
                retry_after = (getattr(resp, "headers", None) or {}).get("retry-after")
                if retry_after is not None:
                    try:
                        parsed_wait = float(str(retry_after).strip())
                        if parsed_wait >= 0:
                            delay = min(30.0, parsed_wait)
                    except ValueError:
                        pass
            print(
                f"  {operation} returned HTTP {status} "
                f"(attempt {attempt}/{max_attempts}); retrying in {delay:.1f}s..."
            )
            if delay > 0:
                time.sleep(delay)
            continue

        return resp

    raise RuntimeError(f"{operation} failed after {max_attempts} attempt(s).")


def fetch_hn_posts(query, days_back=180, hits_per_page=50):
    """Fetch HN posts matching a query from the last N days (UTC)."""
    since_timestamp = int(
        (datetime.now(timezone.utc) - timedelta(days=days_back)).timestamp()
    )
    params = {
        "query": query,
        "tags": "story",
        "numericFilters": f"created_at_i>{since_timestamp}",
        "hitsPerPage": hits_per_page,
    }
    resp = _request_with_retry(
        "GET",
        HN_SEARCH_URL,
        operation=f"HN search ({query})",
        params=params,
        timeout=15,
    )
    resp.raise_for_status()
    return resp.json().get("hits", [])


def get_config():
    """Load and validate required environment variables."""
    return load_required_env(REQUIRED_ENV)


def partition_rows_by_raw_id(rows):
    """Partition rows into unique valid rows plus separate duplicate and missing raw_id counts."""
    deduped = []
    seen_raw_ids = set()
    duplicates = 0
    missing = 0

    for row in rows:
        raw_id = row.get("raw_id")
        key = str(raw_id).strip() if raw_id is not None else ""
        if not key:
            missing += 1
            continue
        if key in seen_raw_ids:
            duplicates += 1
            continue
        seen_raw_ids.add(key)
        deduped.append(row)

    return deduped, duplicates, missing


def deduplicate_rows_by_raw_id(rows):
    """Deduplicate raw_post rows within a batch by raw_id while preserving order."""
    deduped, duplicates, missing = partition_rows_by_raw_id(rows)
    return deduped, duplicates + missing


def insert_into_supabase(rows, config=None, dry_run=False):
    """Insert deduplicated rows into Supabase raw_posts via PostgREST, skipping DB duplicates."""
    unique_rows, duplicate_count, missing_count = partition_rows_by_raw_id(rows)
    total_removed = duplicate_count + missing_count
    if not unique_rows:
        return {
            "attempted": 0,
            "deduped_in_batch": total_removed,
            "duplicate_raw_ids": duplicate_count,
            "missing_raw_ids": missing_count,
            "status_code": None,
        }

    if dry_run:
        print(
            f"  [DRY-RUN] Would submit {len(unique_rows)} unique rows "
            f"(duplicate raw_ids skipped: {duplicate_count}, missing raw_id skipped: {missing_count})"
        )
        return {
            "attempted": len(unique_rows),
            "deduped_in_batch": total_removed,
            "duplicate_raw_ids": duplicate_count,
            "missing_raw_ids": missing_count,
            "status_code": None,
        }

    cfg = config or get_config()
    supabase_url = cfg["SUPABASE_URL"].rstrip("/")
    service_role_key = cfg["SUPABASE_SERVICE_ROLE_KEY"]
    url = f"{supabase_url}/rest/v1/raw_posts?on_conflict=raw_id"
    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
        "Content-Type": "application/json",
        "Prefer": "resolution=ignore-duplicates",  # skip rows with duplicate raw_id
    }
    resp = _request_with_retry(
        "POST",
        url,
        operation="Supabase POST raw_posts",
        headers=headers,
        json=unique_rows,
        timeout=30,
    )
    if resp.status_code not in (200, 201, 204):
        raise RuntimeError(f"Insert failed ({resp.status_code}): {resp.text[:300]}")

    print(
        f"  Processed {len(unique_rows)} unique rows "
        f"(duplicate raw_ids skipped: {duplicate_count}, missing raw_id skipped: {missing_count}; DB conflicts ignored)"
    )
    return {
        "attempted": len(unique_rows),
        "deduped_in_batch": total_removed,
        "duplicate_raw_ids": duplicate_count,
        "missing_raw_ids": missing_count,
        "status_code": resp.status_code,
    }


def run_scrape_pipeline(domain=DOMAIN, config=None, dry_run=False):
    """Scrape Hacker News posts for the selected domain and insert into raw_posts."""
    normalized_domain = (domain or "").strip().lower()
    if normalized_domain not in DOMAIN_KEYWORDS:
        supported = ", ".join(sorted(DOMAIN_KEYWORDS.keys()))
        raise ValueError(
            f"Unsupported domain {domain!r}. Supported domains: {supported}."
        )

    cfg = config if (config is not None or dry_run) else get_config()
    keywords = DOMAIN_KEYWORDS[normalized_domain]
    total_fetched = 0
    total_attempted = 0
    total_duplicates = 0
    total_missing_raw_ids = 0
    seen_run_raw_ids = set()

    mode_label = " [DRY-RUN]" if dry_run else ""
    print(
        f"Scraping Hacker News for domain '{normalized_domain}'{mode_label} "
        f"({len(keywords)} keyword(s))..."
    )

    for keyword in keywords:
        print(f"Searching HN for: '{keyword}'")
        hits = fetch_hn_posts(keyword)
        print(f"  Found {len(hits)} raw hits")

        rows = []
        for hit in hits:
            title = hit.get("title") or hit.get("story_title")
            if not title:
                continue  # skip comments-only hits with no title

            raw_id = str(hit.get("objectID") or "").strip()
            if not raw_id:
                total_missing_raw_ids += 1
                continue
            if raw_id in seen_run_raw_ids:
                total_duplicates += 1
                continue
            seen_run_raw_ids.add(raw_id)

            rows.append({
                "source": "hackernews",
                "domain": normalized_domain,
                "title": title,
                "body": hit.get("story_text") or "",
                "url": hit.get("url") or f"https://news.ycombinator.com/item?id={raw_id}",
                "points": hit.get("points") or 0,
                "num_comments": hit.get("num_comments") or 0,
                "created_at_source": hit.get("created_at"),
                "raw_id": raw_id,
            })

        total_fetched += len(hits)
        stats = insert_into_supabase(rows, config=cfg, dry_run=dry_run)
        total_attempted += stats["attempted"]
        total_duplicates += stats["duplicate_raw_ids"]
        total_missing_raw_ids += stats["missing_raw_ids"]

    return {
        "domain": normalized_domain,
        "dry_run": dry_run,
        "total_fetched": total_fetched,
        "total_attempted": total_attempted,
        "total_deduped": total_duplicates,
        "total_missing_raw_ids": total_missing_raw_ids,
    }


def main(argv=None):
    configure_utf8_stdio()
    args = parse_args(argv)

    config = None
    if not args.dry_run:
        try:
            config = get_config()
        except RuntimeError as exc:
            print(f"Configuration error: {exc}", file=sys.stderr)
            raise SystemExit(1)

    try:
        summary = run_scrape_pipeline(
            domain=args.domain, config=config, dry_run=args.dry_run
        )
    except (requests.RequestException, RuntimeError, ValueError) as exc:
        print(f"Ingestion failed: {exc}", file=sys.stderr)
        raise SystemExit(1)

    verb = "previewed (dry-run)" if summary["dry_run"] else "submitted"
    print(
        f"\nDone (domain '{summary['domain']}'). "
        f"Hits fetched: {summary['total_fetched']}, "
        f"unique rows {verb}: {summary['total_attempted']}, "
        f"duplicate raw_ids skipped in-memory: {summary['total_deduped']}, "
        f"missing raw_id hits skipped: {summary['total_missing_raw_ids']}."
    )
    if not summary["dry_run"]:
        print("Check your Supabase 'raw_posts' table to confirm.")


if __name__ == "__main__":
    main()
