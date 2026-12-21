"""
Hacker News scraper for Problem Statement Itch Meter.
Pulls real posts matching domain keywords from HN's Algolia Search API
(no auth needed) and inserts them into Supabase `raw_posts` table.
"""

import argparse
import sys
import requests
from datetime import datetime, timedelta

try:
    from env_config import load_required_env
except ImportError:
    from scripts.env_config import load_required_env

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
    return parser.parse_args(argv)


def fetch_hn_posts(query, days_back=180, hits_per_page=50):
    """Fetch HN posts matching a query from the last N days."""
    since_timestamp = int((datetime.now() - timedelta(days=days_back)).timestamp())
    params = {
        "query": query,
        "tags": "story",
        "numericFilters": f"created_at_i>{since_timestamp}",
        "hitsPerPage": hits_per_page,
    }
    resp = requests.get(HN_SEARCH_URL, params=params, timeout=15)
    resp.raise_for_status()
    return resp.json().get("hits", [])


def get_config():
    """Load and validate required environment variables."""
    return load_required_env(REQUIRED_ENV)


def deduplicate_rows_by_raw_id(rows):
    """Deduplicate raw_post rows within a batch by raw_id while preserving order."""
    deduped = []
    seen_raw_ids = set()
    removed = 0

    for row in rows:
        raw_id = row.get("raw_id")
        key = str(raw_id).strip() if raw_id is not None else ""
        if not key:
            removed += 1
            continue
        if key in seen_raw_ids:
            removed += 1
            continue
        seen_raw_ids.add(key)
        deduped.append(row)

    return deduped, removed


def insert_into_supabase(rows, config=None):
    """Insert deduplicated rows into Supabase raw_posts via PostgREST, skipping DB duplicates."""
    unique_rows, removed = deduplicate_rows_by_raw_id(rows)
    if not unique_rows:
        return {"attempted": 0, "deduped_in_batch": removed, "status_code": None}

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
    resp = requests.post(url, headers=headers, json=unique_rows, timeout=30)
    if resp.status_code not in (200, 201, 204):
        raise RuntimeError(f"Insert failed ({resp.status_code}): {resp.text[:300]}")

    print(
        f"  Processed {len(unique_rows)} unique rows "
        f"(in-batch deduped: {removed}; DB conflicts ignored)"
    )
    return {
        "attempted": len(unique_rows),
        "deduped_in_batch": removed,
        "status_code": resp.status_code,
    }


def run_scrape_pipeline(domain=DOMAIN, config=None):
    """Scrape Hacker News posts for the selected domain and insert into raw_posts."""
    normalized_domain = (domain or "").strip().lower()
    if normalized_domain not in DOMAIN_KEYWORDS:
        supported = ", ".join(sorted(DOMAIN_KEYWORDS.keys()))
        raise ValueError(
            f"Unsupported domain {domain!r}. Supported domains: {supported}."
        )

    cfg = config or get_config()
    keywords = DOMAIN_KEYWORDS[normalized_domain]
    total_fetched = 0
    total_attempted = 0
    total_deduped = 0
    seen_run_raw_ids = set()

    print(
        f"Scraping Hacker News for domain '{normalized_domain}' "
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
            if not raw_id or raw_id in seen_run_raw_ids:
                total_deduped += 1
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
        stats = insert_into_supabase(rows, config=cfg)
        total_attempted += stats["attempted"]
        total_deduped += stats["deduped_in_batch"]

    return {
        "domain": normalized_domain,
        "total_fetched": total_fetched,
        "total_attempted": total_attempted,
        "total_deduped": total_deduped,
    }


def main(argv=None):
    args = parse_args(argv)

    try:
        config = get_config()
    except RuntimeError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        raise SystemExit(1)

    try:
        summary = run_scrape_pipeline(domain=args.domain, config=config)
    except (requests.RequestException, RuntimeError, ValueError) as exc:
        print(f"Ingestion failed: {exc}", file=sys.stderr)
        raise SystemExit(1)

    print(
        f"\nDone (domain '{summary['domain']}'). "
        f"Hits fetched: {summary['total_fetched']}, "
        f"unique rows submitted: {summary['total_attempted']}, "
        f"duplicates skipped in-memory: {summary['total_deduped']}."
    )
    print("Check your Supabase 'raw_posts' table to confirm.")


if __name__ == "__main__":
    main()
