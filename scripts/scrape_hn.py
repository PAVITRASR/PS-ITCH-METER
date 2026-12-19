"""
Hacker News scraper for Problem Statement Itch Meter.
Pulls real posts matching domain keywords from HN's Algolia Search API
(no auth needed) and inserts them into Supabase `raw_posts` table.
"""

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
KEYWORDS = [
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
]

HN_SEARCH_URL = "https://hn.algolia.com/api/v1/search"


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


def main():
    try:
        config = get_config()
    except RuntimeError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        raise SystemExit(1)

    total_fetched = 0
    total_attempted = 0
    total_deduped = 0
    seen_run_raw_ids = set()

    try:
        for keyword in KEYWORDS:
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
                    "domain": DOMAIN,
                    "title": title,
                    "body": hit.get("story_text") or "",
                    "url": hit.get("url") or f"https://news.ycombinator.com/item?id={raw_id}",
                    "points": hit.get("points") or 0,
                    "num_comments": hit.get("num_comments") or 0,
                    "created_at_source": hit.get("created_at"),
                    "raw_id": raw_id,
                })

            total_fetched += len(hits)
            stats = insert_into_supabase(rows, config=config)
            total_attempted += stats["attempted"]
            total_deduped += stats["deduped_in_batch"]
    except (requests.RequestException, RuntimeError) as exc:
        print(f"Ingestion failed: {exc}", file=sys.stderr)
        raise SystemExit(1)

    print(
        f"\nDone. Hits fetched: {total_fetched}, unique rows submitted: {total_attempted}, "
        f"duplicates skipped in-memory: {total_deduped}."
    )
    print("Check your Supabase 'raw_posts' table to confirm.")


if __name__ == "__main__":
    main()
