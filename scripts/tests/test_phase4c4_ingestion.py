"""Deterministic unit and local-simulation tests for Phase 4C-4."""

import contextlib
import hashlib
import io
import json
import re
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch
import requests

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import cluster_and_enrich as ce  # noqa: E402
import env_config as ec  # noqa: E402
import scrape_hn as sh  # noqa: E402

PHASE2_MIGRATION_PATH = (
    REPO_ROOT
    / "supabase"
    / "migrations"
    / "20261223000001_phase2_indexes_and_privileges.sql"
)


MIGRATION_PATH = (
    REPO_ROOT
    / "supabase"
    / "migrations"
    / "20261213000001_phase4c4_cluster_reconciliation.sql"
)


def make_mock_response(status_code=200, json_data=None, text=None, headers=None):
    resp = MagicMock()
    resp.status_code = status_code
    resp.headers = dict(headers or {})
    if text is not None:
        resp.text = text
    elif json_data is not None:
        resp.text = json.dumps(json_data)
    else:
        resp.text = ""
    resp.json.return_value = json_data
    if status_code >= 400:
        import requests

        resp.raise_for_status.side_effect = requests.HTTPError(
            f"HTTP {status_code}", response=resp
        )
    else:
        resp.raise_for_status.return_value = None
    return resp


_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


def sql_equivalent_fingerprint(domain, source_post_ids):
    """Mirrors the SQL migration's pg_catalog.sha256 expression step-by-step."""
    norm_domain = (domain or "").strip().lower()
    distinct_set = set()
    for x in source_post_ids or []:
        if x is None:
            continue
        val = str(x).strip()
        if not val:
            continue
        if _UUID_RE.match(val):
            val = val.lower()
        distinct_set.add(val)
    distinct_vals = sorted(distinct_set)
    payload = f"{norm_domain}:{','.join(distinct_vals)}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


class TestFingerprint(unittest.TestCase):
    def test_order_and_duplicate_invariance(self):
        id_a = "12ac75df-8333-41f4-aa9a-9790328bee31"
        id_b = "9700979a-981b-4b22-aefe-04853fd29b47"
        fp1 = ce.compute_cluster_fingerprint("fintech", [id_a, id_b])
        fp2 = ce.compute_cluster_fingerprint("FinTech ", [id_b, id_a, id_b])
        self.assertEqual(fp1, fp2)
        self.assertEqual(len(fp1), 64)
        self.assertEqual(fp1, sql_equivalent_fingerprint("fintech", [id_a, id_b]))

    def test_domain_and_set_sensitivity(self):
        id_a = "12ac75df-8333-41f4-aa9a-9790328bee31"
        id_b = "9700979a-981b-4b22-aefe-04853fd29b47"
        self.assertNotEqual(
            ce.compute_cluster_fingerprint("fintech", [id_a]),
            ce.compute_cluster_fingerprint("healthcare", [id_a]),
        )
        self.assertNotEqual(
            ce.compute_cluster_fingerprint("fintech", [id_a]),
            ce.compute_cluster_fingerprint("fintech", [id_a, id_b]),
        )

    def test_empty_and_null_source_arrays(self):
        fp_none = ce.compute_cluster_fingerprint("fintech", None)
        fp_empty = ce.compute_cluster_fingerprint("fintech", [])
        fp_blank = ce.compute_cluster_fingerprint("fintech", ["", None])  # type: ignore[list-item]
        expected = hashlib.sha256(b"fintech:").hexdigest()
        self.assertEqual(fp_none, expected)
        self.assertEqual(fp_empty, expected)
        self.assertEqual(fp_blank, expected)

        # Creating new problem statements must reject empty or NULL source_post_ids
        with self.assertRaises(ValueError):
            ce.compute_cluster_fingerprint("fintech", None, require_non_empty=True)
        with self.assertRaises(ValueError):
            ce.compute_cluster_fingerprint("fintech", [], require_non_empty=True)
        with self.assertRaises(ValueError):
            ce.compute_cluster_fingerprint("fintech", ["  "], require_non_empty=True)

    def test_uuid_case_parity_and_build_cluster_rows_rejects_empty_sources(self):
        upper_id = "12AC75DF-8333-41F4-AA9A-9790328BEE31"
        lower_id = "12ac75df-8333-41f4-aa9a-9790328bee31"
        self.assertEqual(
            ce.compute_cluster_fingerprint("fintech", [upper_id]),
            sql_equivalent_fingerprint("fintech", [lower_id]),
        )

        # Ungrounded clusters (empty or None source_indices) are rejected safely
        rows, skipped_dups, skipped_ungrounded = ce.build_cluster_rows(
            [
                {"title": "Empty array", "source_indices": []},
                {"title": "Null indices", "source_indices": None},
                {"title": "Out of range", "source_indices": [99]},
            ],
            [{"id": lower_id, "points": 1, "num_comments": 0}],
            domain="fintech",
        )
        self.assertEqual(len(rows), 0)
        self.assertEqual(skipped_dups, 0)
        self.assertEqual(skipped_ungrounded, 3)

    def test_repeated_db_conflict_fingerprint_insertion(self):
        fp = ce.compute_cluster_fingerprint(
            "fintech", ["12ac75df-8333-41f4-aa9a-9790328bee31"]
        )
        posts = [
            {
                "id": "12ac75df-8333-41f4-aa9a-9790328bee31",
                "title": "Bank apps",
                "points": 6,
                "num_comments": 1,
                "url": "https://example.com",
                "created_at_source": "2026-03-13T21:59:55+00:00",
            }
        ]
        clusters = [
            {
                "title": "Privacy leak",
                "summary": "Summary",
                "gap": "Gap",
                "existing_solutions": "unknown",
                "affected_users": "Users",
                "scope_estimate": "weekend",
                "confidence": "low",
                "source_indices": [0],
            }
        ]
        cfg = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "test-service-key",
            "GROQ_API_KEY": "test-groq-key",
        }
        # Simulate race condition where PostgREST ignores duplicate fingerprint (returns [])
        with patch.object(ce.requests, "post", return_value=make_mock_response(201, json_data=[])):
            res = ce.insert_problem_statements(clusters, posts, config=cfg)
        self.assertEqual(res["inserted"], 0)
        self.assertEqual(res["skipped_duplicates"], 1)


class TestClusteringIdempotency(unittest.TestCase):
    def setUp(self):
        self.cfg = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "test-service-key",
            "GROQ_API_KEY": "test-groq-key",
        }
        self.posts = [
            {
                "id": "11111111-1111-1111-1111-111111111111",
                "title": "Invoice delays",
                "points": 20,
                "num_comments": 5,
                "url": "https://example.com/1",
                "created_at_source": "2026-01-10T00:00:00Z",
            },
            {
                "id": "22222222-2222-2222-2222-222222222222",
                "title": "Billing API errors",
                "points": 15,
                "num_comments": 3,
                "url": "https://example.com/2",
                "created_at_source": "2026-01-11T00:00:00Z",
            },
        ]

    def test_new_cluster_inserted_once_and_replay_skipped(self):
        clusters = [
            {
                "title": "Billing delays",
                "summary": "Users report invoice delays.",
                "gap": "Missing automated tracking",
                "existing_solutions": "unknown",
                "affected_users": "SMBs",
                "scope_estimate": "weekend",
                "confidence": "low",
                "source_indices": [0],
            }
        ]
        existing_fps = set()
        expected_fp = ce.compute_cluster_fingerprint(
            "fintech", ["11111111-1111-1111-1111-111111111111"]
        )

        with patch.object(ce.requests, "post") as mock_post:
            mock_post.return_value = make_mock_response(
                201,
                json_data=[{"id": "new-row", "cluster_fingerprint": expected_fp}],
            )
            res1 = ce.insert_problem_statements(
                clusters, self.posts, config=self.cfg, existing_fingerprints=existing_fps
            )
            res2 = ce.insert_problem_statements(
                clusters, self.posts, config=self.cfg, existing_fingerprints=existing_fps
            )

        self.assertEqual(mock_post.call_count, 1)
        called_url = mock_post.call_args[0][0]
        self.assertIn("on_conflict=cluster_fingerprint", called_url)
        self.assertEqual(res1["inserted"], 1)
        self.assertEqual(res2["inserted"], 0)
        self.assertEqual(res2["skipped_duplicates"], 1)

    def test_partial_source_overlap_does_not_merge_distinct_clusters(self):
        fp_single = ce.compute_cluster_fingerprint(
            "fintech", ["11111111-1111-1111-1111-111111111111"]
        )
        existing_fps = {fp_single}
        overlapping_clusters = [
            {
                "title": "Broader billing + invoice cluster",
                "summary": "Two posts about billing.",
                "gap": "Missing reconciliation",
                "existing_solutions": "unknown",
                "affected_users": "SMBs",
                "scope_estimate": "semester",
                "confidence": "medium",
                "source_indices": [0, 1],
            }
        ]
        rows, skipped_dups, _ = ce.build_cluster_rows(
            overlapping_clusters,
            self.posts,
            domain="fintech",
            existing_fingerprints=existing_fps,
        )
        self.assertEqual(len(rows), 1)
        self.assertEqual(skipped_dups, 0)
        self.assertEqual(
            rows[0]["source_post_ids"],
            [
                "11111111-1111-1111-1111-111111111111",
                "22222222-2222-2222-2222-222222222222",
            ],
        )

    def test_pagination_beyond_60_and_skipping_already_clustered_posts(self):
        # Simulate 85 raw_posts (page_size=100, or split via smaller page_size in fetch_raw_posts)
        # First 10 are already clustered; remaining 75 are unclustered -> 2 Groq batches (60 + 15)
        all_raw = [
            {
                "id": f"00000000-0000-0000-0000-{i:012d}",
                "title": f"Post {i}",
                "points": 100 - i,
                "num_comments": 2,
                "url": f"https://example.com/{i}",
                "created_at_source": "2026-02-01T00:00:00Z",
            }
            for i in range(85)
        ]
        already_clustered = [
            {
                "id": "existing-1",
                "domain": "fintech",
                "source_post_ids": [all_raw[i]["id"] for i in range(10)],
                "cluster_fingerprint": ce.compute_cluster_fingerprint(
                    "fintech", [all_raw[i]["id"] for i in range(10)]
                ),
            }
        ]

        def fake_get(url, headers=None, params=None, timeout=15):
            if "problem_statements" in url:
                offset = int(params["offset"])
                return make_mock_response(200, json_data=already_clustered if offset == 0 else [])
            if "raw_posts" in url:
                offset = int(params["offset"])
                limit = int(params["limit"])
                return make_mock_response(200, json_data=all_raw[offset : offset + limit])
            raise AssertionError(f"Unexpected GET {url}")

        posted_batches = []

        def fake_post(url, headers=None, json=None, timeout=30):
            if "api.groq.com" in url:
                return make_mock_response(
                    200,
                    json_data={
                        "choices": [
                            {
                                "message": {
                                    "content": __import__("json").dumps(
                                        {
                                            "clusters": [
                                                {
                                                    "title": "Batch cluster",
                                                    "summary": "Grounded problem.",
                                                    "gap": "Missing tool",
                                                    "existing_solutions": "unknown",
                                                    "affected_users": "Developers",
                                                    "scope_estimate": "weekend",
                                                    "confidence": "low",
                                                    "source_indices": [0],
                                                }
                                            ]
                                        }
                                    )
                                }
                            }
                        ]
                    },
                )
            if "problem_statements" in url:
                posted_batches.append(json)
                return make_mock_response(201, json_data=json)
            raise AssertionError(f"Unexpected POST {url}")

        with patch.object(ce.requests, "get", side_effect=fake_get), patch.object(
            ce.requests, "post", side_effect=fake_post
        ):
            summary = ce.run_clustering_pipeline(domain="fintech", batch_size=60, config=self.cfg)

        self.assertEqual(summary["total_posts"], 85)
        self.assertEqual(summary["already_clustered_skipped"], 10)
        self.assertEqual(summary["unclustered_processed"], 75)
        self.assertEqual(summary["batches"], 2)
        self.assertEqual(summary["inserted"], 2)

        # Replay immediately -> 0 unclustered posts if existing_clusters reflects new inserts
        # Verify empty/all-clustered path does not call Groq
        def fake_get_all_done(url, headers=None, params=None, timeout=15):
            if "problem_statements" in url:
                return make_mock_response(
                    200,
                    json_data=[
                        {
                            "id": "all",
                            "domain": "fintech",
                            "source_post_ids": [r["id"] for r in all_raw],
                            "cluster_fingerprint": ce.compute_cluster_fingerprint(
                                "fintech", [r["id"] for r in all_raw]
                            ),
                        }
                    ],
                )
            return make_mock_response(200, json_data=all_raw)

        with patch.object(ce.requests, "get", side_effect=fake_get_all_done), patch.object(
            ce.requests, "post"
        ) as mock_post_none:
            summary_noop = ce.run_clustering_pipeline(domain="fintech", config=self.cfg)

        self.assertEqual(summary_noop["unclustered_processed"], 0)
        self.assertEqual(summary_noop["batches"], 0)
        self.assertEqual(mock_post_none.call_count, 0)


class TestScrapeHnIngestion(unittest.TestCase):
    def setUp(self):
        self.cfg = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "test-service-key",
        }

    def test_in_batch_dedup_and_empty_batch_and_api_failure(self):
        rows = [
            {"raw_id": "101", "title": "First"},
            {"raw_id": "102", "title": "Second"},
            {"raw_id": "101", "title": "Duplicate in batch"},
            {"raw_id": "", "title": "Missing raw_id"},
        ]
        deduped, removed = sh.deduplicate_rows_by_raw_id(rows)
        self.assertEqual([r["raw_id"] for r in deduped], ["101", "102"])
        self.assertEqual(removed, 2)

        with patch.object(sh.requests, "post") as mock_post:
            mock_post.return_value = make_mock_response(201, text="")
            stats = sh.insert_into_supabase(rows, config=self.cfg)
        self.assertEqual(stats["attempted"], 2)
        self.assertEqual(stats["deduped_in_batch"], 2)
        self.assertEqual(len(mock_post.call_args[1]["json"]), 2)
        self.assertIn("on_conflict=raw_id", mock_post.call_args[0][0])

        # Empty batch should not perform network request
        with patch.object(sh.requests, "post") as mock_post_empty:
            empty_stats = sh.insert_into_supabase([], config=self.cfg)
        self.assertEqual(empty_stats["attempted"], 0)
        self.assertEqual(mock_post_empty.call_count, 0)

        # HTTP 500 must raise instead of silently reporting success
        with patch.object(
            sh.requests, "post", return_value=make_mock_response(500, text="db error")
        ):
            with self.assertRaises(RuntimeError):
                sh.insert_into_supabase([{"raw_id": "999", "title": "Fail"}], config=self.cfg)


class TestMigrationReconciliationSimulation(unittest.TestCase):
    def test_migration_sql_clauses_and_reconciliation_simulation(self):
        sql = MIGRATION_PATH.read_text(encoding="utf-8")
        self.assertIn("ADD COLUMN IF NOT EXISTS cluster_fingerprint text", sql)
        self.assertIn("CREATE TABLE IF NOT EXISTS public.problem_statements_archive", sql)
        self.assertIn("ENABLE ROW LEVEL SECURITY", sql)
        self.assertIn("REVOKE ALL ON TABLE public.problem_statements_archive", sql)
        self.assertIn("uq_problem_statements_cluster_fingerprint UNIQUE (cluster_fingerprint)", sql)
        self.assertIn("pg_catalog.sha256", sql)
        self.assertEqual(sql.index("INSERT INTO public.problem_statements_archive") < sql.index("DELETE FROM public.problem_statements"), True)

        # Verify SQL checks ALL 12 columns in full-column parity check + survivor mapping + non-empty check
        for col in (
            "domain",
            "title",
            "summary",
            "gap",
            "existing_solutions",
            "affected_users",
            "scope_estimate",
            "itch_score",
            "confidence",
            "source_post_ids",
            "created_at",
            "cluster_fingerprint",
        ):
            self.assertIn(f"ps.{col} IS DISTINCT FROM ar.{col}", sql)
        self.assertIn("ar.canonical_survivor_id = em.expected_survivor_id", sql)
        self.assertIn("chk_problem_statements_non_empty_sources", sql)
        self.assertIn("CREATE TABLE IF NOT EXISTS public.problem_statements_survivor_backup", sql)
        self.assertIn("REVOKE ALL ON TABLE public.problem_statements_survivor_backup", sql)
        self.assertIsNone(
            re.search(
                r"pg_catalog\.(coalesce|least|greatest|extract|nullif|substring)\b",
                sql,
                re.IGNORECASE,
            ),
            "SQL special expressions must never be schema-qualified with pg_catalog.",
        )
        self.assertIn("v_restored_dup_count <> 5", sql)
        self.assertIn("v_dup_parity_mismatch <> 0", sql)
        self.assertIn("v_restored_surv_count <> 3", sql)
        self.assertIn("v_surv_parity_mismatch <> 0", sql)
        self.assertIn("v_total_active_count <> 12", sql)
        rollback_section = sql[sql.index("-- ROLLBACK_SQL_BEGIN"):]
        self.assertNotIn("regexp_replace", rollback_section)
        self.assertLess(
            sql.index("Rollback failed: expected total active row count 12"),
            sql.index("DROP TABLE IF EXISTS public.problem_statements_archive"),
        )
        self.assertLess(
            sql.index("Rollback failed: expected total active row count 12"),
            sql.index("DROP TABLE IF EXISTS public.problem_statements_survivor_backup"),
        )
        self.assertNotIn("SET summary = 'A post notes that banking apps", sql)
        self.assertNotIn("SET existing_solutions = 'Blaze.money (the showcased AI finance agents); Mint", sql)

        # Exact 12-row dataset fixture matching live DB with all 12 columns
        records = [
            ("8c57b4b1-fc74-4a84-9cab-c379f214cf3e", "fintech", "Bank apps tracking installed apps – privacy leakage", "A post notes that banking applications can detect which other apps are installed on a user's device, raising concerns about undisclosed data collection and privacy. Users may be unaware that banks gather this information, potentially for risk assessment or marketing purposes.", "Missing transparency gap", "unknown", "Banking app users", "weekend", None, "low", "2026-09-09T12:46:47.53096+00:00", ["12ac75df-8333-41f4-aa9a-9790328bee31"]),
            ("43ed9a24-629c-446e-b0c3-6f3399ac0871", "fintech", "Lightweight shared financial accounts for groups", "Pool shared account summary.", "Lack of group platform", "Pool (the showcased project) and traditional bank joint accounts.", "Small groups", "semester", None, "low", "2026-09-09T12:46:47.53096+00:00", ["9700979a-981b-4b22-aefe-04853fd29b47"]),
            ("6db81fe3-645c-429f-8270-89a9ed8b073f", "fintech", "AI agents automating personal finance tasks", "AI agents summary.", "Absence of AI agents", "Blaze.money (the showcased AI finance agents).", "Individuals", "funded-team", None, "low", "2026-09-09T12:46:47.53096+00:00", ["e7c7e0ed-f8a1-4bda-b4d9-b81a4ae77706"]),
            ("575a6d7d-1350-4cc5-b12a-f3c24c57452c", "fintech", "Banking apps data sharing without user consent", "A post notes that banking apps can now detect which other apps are installed on a user's device, raising privacy concerns. Users lack visibility and control over this data collection.", "Mechanisms for users to see and control", "unknown", "banking app users concerned about privacy", "weekend", 26.6, "low", "2026-09-09T12:51:15.326769+00:00", ["12ac75df-8333-41f4-aa9a-9790328bee31"]),
            ("c2abbe4f-7201-4fa2-8222-3bc91611875f", "fintech", "Lightweight group financial account management", "Pool summary.", "Simple group platform", "Splitwise, Venmo, traditional bank joint accounts (implied)", "friends, roommates", "semester", 13.9, "low", "2026-09-09T12:51:15.326769+00:00", ["9700979a-981b-4b22-aefe-04853fd29b47"]),
            ("650103ff-e2f8-414c-9570-2b905c86ab95", "fintech", "AI agents for automated personal finance", "Show HN agents summary.", "Trustworthy AI assistants", "Mint, YNAB, personal finance software (implied), but not AI agents", "individuals", "funded-team", 10.2, "low", "2026-09-09T12:51:15.326769+00:00", ["e7c7e0ed-f8a1-4bda-b4d9-b81a4ae77706"]),
            ("1ede068d-f20d-4d2a-82d2-488241227ebe", "fintech", "High fees and limited open-source options for payment-split platforms", "Summary", "Gap", "Stripe", "Developers", "funded-team", 100.0, "medium", "2026-09-09T18:40:17.640355+00:00", ["76382fb5-fa9a-4a92-981f-95897205f92b", "6896eafa-206b-4b0b-900b-64e353593095", "23e9622c-6fd6-4936-a009-9eb762d80217"]),
            ("c9f7241d-bfdd-43cc-8bf1-7befb7d2e7ae", "fintech", "Difficulty debugging complex Stripe integration flows", "Summary", "Gap", "Stripe", "Developers", "weekend", 19.9, "low", "2026-09-09T18:40:17.640355+00:00", ["c219d143-2e9d-46d8-a4e6-f320081bc0b9"]),
            ("52614d92-a5b0-4164-8ed7-ad23ab888966", "fintech", "Limited personal finance simulation and receipt analysis tools", "Summary", "Gap", "unknown", "Consumers", "semester", 57.2, "medium", "2026-09-09T18:40:17.640355+00:00", ["13e8afb7-2629-4f51-9887-6467f757c390", "5aab270c-fa6e-48e7-a9b6-e67909440231"]),
            ("016fb02a-55d6-4ccd-a02e-5ed202facf31", "fintech", "Banking apps exposing installed app data, raising privacy concerns", "Terse summary.", "Privacy safeguards", "unknown", "Bank customers", "weekend", 26.6, "low", "2026-09-09T18:40:17.640355+00:00", ["12ac75df-8333-41f4-aa9a-9790328bee31"]),
            ("0922374c-7d70-4e41-a418-a9ffee1a0b84", "fintech", "Unreliable API billing infrastructure and lack of transparent tooling", "Summary", "Gap", "Stripe", "SaaS builders", "semester", 24.6, "medium", "2026-09-09T18:40:17.640355+00:00", ["5b90e83b-56a1-4c58-8621-4d64b9097dec", "25b9581c-a391-409d-a4da-0a877f79a7a8"]),
            ("81dd6a25-d8c3-45c8-8cac-a2a503a8efb7", "fintech", "Lightweight group financial account management is underserved", "Pool tool summary.", "Simple platform", "Pool (post 53).", "Friends", "weekend", 13.9, "low", "2026-09-09T18:40:17.640355+00:00", ["9700979a-981b-4b22-aefe-04853fd29b47"]),
        ]

        active = {
            r[0]: {
                "id": r[0],
                "domain": r[1],
                "title": r[2],
                "summary": r[3],
                "gap": r[4],
                "existing_solutions": r[5],
                "affected_users": r[6],
                "scope_estimate": r[7],
                "itch_score": r[8],
                "confidence": r[9],
                "created_at": r[10],
                "source_post_ids": r[11],
                "cluster_fingerprint": ce.compute_cluster_fingerprint(r[1], r[11], require_non_empty=True),
            }
            for r in records
        }
        self.assertEqual(len(active), 12)
        for row in active.values():
            self.assertEqual(
                row["cluster_fingerprint"],
                sql_equivalent_fingerprint(row["domain"], row["source_post_ids"]),
            )

        archive_ids = {
            "8c57b4b1-fc74-4a84-9cab-c379f214cf3e": "575a6d7d-1350-4cc5-b12a-f3c24c57452c",
            "016fb02a-55d6-4ccd-a02e-5ed202facf31": "575a6d7d-1350-4cc5-b12a-f3c24c57452c",
            "43ed9a24-629c-446e-b0c3-6f3399ac0871": "c2abbe4f-7201-4fa2-8222-3bc91611875f",
            "81dd6a25-d8c3-45c8-8cac-a2a503a8efb7": "c2abbe4f-7201-4fa2-8222-3bc91611875f",
            "6db81fe3-645c-429f-8270-89a9ed8b073f": "650103ff-e2f8-414c-9570-2b905c86ab95",
        }
        archive = {
            dup_id: {**active[dup_id], "canonical_survivor_id": surv_id}
            for dup_id, surv_id in archive_ids.items()
        }

        def assert_archive_verified(active_map, archive_map, expected_map):
            if len(archive_map) != 5:
                raise AssertionError("Expected 5 archived rows")
            for dup_id, expected_surv in expected_map.items():
                if archive_map[dup_id]["canonical_survivor_id"] != expected_surv:
                    raise AssertionError("Incorrect survivor mapping")
                for col in (
                    "domain", "title", "summary", "gap", "existing_solutions",
                    "affected_users", "scope_estimate", "itch_score", "confidence",
                    "source_post_ids", "created_at", "cluster_fingerprint",
                ):
                    if active_map[dup_id][col] != archive_map[dup_id][col]:
                        raise AssertionError(f"Full-column parity mismatch on {col}")

        assert_archive_verified(active, archive, archive_ids)

        # Verify mismatched column fails parity check
        bad_archive = {k: dict(v) for k, v in archive.items()}
        bad_archive["8c57b4b1-fc74-4a84-9cab-c379f214cf3e"]["gap"] = "Corrupted gap"
        with self.assertRaises(AssertionError):
            assert_archive_verified(active, bad_archive, archive_ids)

        # Verify wrong canonical_survivor_id fails mapping check
        wrong_map_archive = {k: dict(v) for k, v in archive.items()}
        wrong_map_archive["6db81fe3-645c-429f-8270-89a9ed8b073f"]["canonical_survivor_id"] = "575a6d7d-1350-4cc5-b12a-f3c24c57452c"
        with self.assertRaises(AssertionError):
            assert_archive_verified(active, wrong_map_archive, archive_ids)

        # Apply non-destructive merges preserving original survivor fields (idempotently)
        orig_g1_summary = active["575a6d7d-1350-4cc5-b12a-f3c24c57452c"]["summary"]
        orig_g3_solutions = active["650103ff-e2f8-414c-9570-2b905c86ab95"]["existing_solutions"]

        # Verify exact Group 1 extracted text on the real archived summary
        extracted_g1 = re.search(
            r"Users may be unaware[^.]*\.",
            archive["8c57b4b1-fc74-4a84-9cab-c379f214cf3e"]["summary"],
        )
        self.assertIsNotNone(extracted_g1)
        self.assertEqual(
            extracted_g1.group(0),
            "Users may be unaware that banks gather this information, potentially for risk assessment or marketing purposes.",
        )

        # Missing expected text must abort rather than producing NULL/empty merge
        self.assertIsNone(re.search(r"Users may be unaware[^.]*\.", "No matching clause"))

        # Snapshot all 3 canonical survivors in survivor_backup BEFORE any merge
        survivor_ids = (
            "575a6d7d-1350-4cc5-b12a-f3c24c57452c",
            "c2abbe4f-7201-4fa2-8222-3bc91611875f",
            "650103ff-e2f8-414c-9570-2b905c86ab95",
        )
        survivor_backup = {sid: dict(active[sid]) for sid in survivor_ids}

        def apply_merges():
            g1 = active["575a6d7d-1350-4cc5-b12a-f3c24c57452c"]
            ar1 = archive["8c57b4b1-fc74-4a84-9cab-c379f214cf3e"]
            m = re.search(r"Users may be unaware[^.]*\.", ar1["summary"])
            if not m:
                raise RuntimeError("Expected Group 1 sentence absent")
            extracted_clean = m.group(0).strip()
            # Check exact sentence presence (not broad keyword match)
            if extracted_clean not in g1["summary"]:
                sep = "" if g1["summary"].endswith((" ", "\t", "\n")) else " "
                g1["summary"] = g1["summary"] + sep + extracted_clean

            g3 = active["650103ff-e2f8-414c-9570-2b905c86ab95"]
            ar3 = archive["6db81fe3-645c-429f-8270-89a9ed8b073f"]
            blaze_note = re.sub(r"\.\s*$", "", ar3["existing_solutions"]).strip()
            if "blaze.money" not in (g3["existing_solutions"] or "").lower():
                g3["existing_solutions"] = g3["existing_solutions"] + "; " + blaze_note

        apply_merges()
        apply_merges()  # Idempotent second evaluation must not duplicate text

        self.assertTrue(
            active["575a6d7d-1350-4cc5-b12a-f3c24c57452c"]["summary"].startswith(orig_g1_summary)
        )
        self.assertIn(
            "risk assessment or marketing purposes",
            active["575a6d7d-1350-4cc5-b12a-f3c24c57452c"]["summary"],
        )
        self.assertEqual(
            active["575a6d7d-1350-4cc5-b12a-f3c24c57452c"]["summary"].lower().count("risk assessment"),
            1,
        )
        self.assertTrue(
            active["650103ff-e2f8-414c-9570-2b905c86ab95"]["existing_solutions"].startswith(orig_g3_solutions)
        )
        self.assertEqual(
            active["650103ff-e2f8-414c-9570-2b905c86ab95"]["existing_solutions"].lower().count("blaze.money"),
            1,
        )

        for dup_id in archive_ids:
            del active[dup_id]

        self.assertEqual(len(active), 7)
        fps = [r["cluster_fingerprint"] for r in active.values()]
        self.assertEqual(len(set(fps)), 7, "Zero duplicate active fingerprints remain")
        self.assertNotIn("Pool (post 53).", active["c2abbe4f-7201-4fa2-8222-3bc91611875f"]["existing_solutions"])

        # Exact rollback restores all 3 survivors from survivor_backup and 5 duplicates from archive
        for sid, orig_row in survivor_backup.items():
            active[sid] = dict(orig_row)
        for dup_id, row in archive.items():
            active[dup_id] = {k: v for k, v in row.items() if k != "canonical_survivor_id"}

        self.assertEqual(len(active), 12)
        self.assertEqual(active["575a6d7d-1350-4cc5-b12a-f3c24c57452c"]["summary"], orig_g1_summary)
        self.assertEqual(active["650103ff-e2f8-414c-9570-2b905c86ab95"]["existing_solutions"], orig_g3_solutions)
        for sid, orig_row in survivor_backup.items():
            self.assertEqual(active[sid], orig_row)
        for dup_id in archive_ids:
            self.assertEqual(active[dup_id]["id"], dup_id)


class TestSupabaseGetReliability(unittest.TestCase):
    def setUp(self):
        self.cfg = {
            "SUPABASE_URL": "https://secret-staging-host.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "super-secret-service-role-key",
            "GROQ_API_KEY": "super-secret-groq-key",
        }
        self.sample_posts = [
            {
                "id": "11111111-1111-1111-1111-111111111111",
                "title": "Invoice delays",
                "points": 20,
                "num_comments": 5,
                "url": "https://example.com/1",
                "created_at_source": "2026-01-10T00:00:00Z",
            }
        ]
        self.sample_clusters = [
            {
                "title": "Billing delays",
                "summary": "Users report invoice delays.",
                "gap": "Missing automated tracking",
                "existing_solutions": "unknown",
                "affected_users": "SMBs",
                "scope_estimate": "weekend",
                "confidence": "low",
                "source_indices": [0],
            }
        ]

    def test_fetch_raw_posts_selects_exact_required_columns_and_timeout(self):
        captured_calls = []

        def fake_get(url, headers=None, params=None, timeout=None):
            captured_calls.append({"url": url, "params": dict(params or {}), "timeout": timeout})
            return make_mock_response(200, json_data=self.sample_posts)

        with patch.object(ce.requests, "get", side_effect=fake_get):
            posts = ce.fetch_raw_posts("fintech", page_size=100, config=self.cfg)

        self.assertEqual(len(posts), 1)
        self.assertEqual(len(captured_calls), 1)
        self.assertEqual(
            captured_calls[0]["params"].get("select"),
            "id,title,url,points,num_comments,created_at_source",
        )
        self.assertEqual(captured_calls[0]["timeout"], (10, 30))

    def test_fetch_existing_clusters_uses_connect_read_timeout(self):
        captured_timeouts = []

        def fake_get(url, headers=None, params=None, timeout=None):
            captured_timeouts.append(timeout)
            return make_mock_response(200, json_data=[])

        with patch.object(ce.requests, "get", side_effect=fake_get):
            fps, clustered_ids = ce.fetch_existing_clusters("fintech", config=self.cfg)

        self.assertEqual(fps, set())
        self.assertEqual(clustered_ids, set())
        self.assertEqual(captured_timeouts, [(10, 30)])

    def test_get_retries_on_transient_timeout_then_succeeds(self):
        raw_effects = [
            requests.ReadTimeout("read timed out 1"),
            requests.ConnectTimeout("connect timed out 2"),
            make_mock_response(200, json_data=self.sample_posts),
        ]
        cluster_effects = [
            requests.ReadTimeout("read timed out 1"),
            make_mock_response(200, json_data=[]),
        ]

        with patch.object(ce.requests, "get", side_effect=raw_effects) as mock_raw_get, patch.object(
            ce.time, "sleep"
        ) as mock_sleep:
            posts = ce.fetch_raw_posts("fintech", config=self.cfg)

        self.assertEqual(len(posts), 1)
        self.assertEqual(mock_raw_get.call_count, 3)
        self.assertEqual([call.args[0] for call in mock_sleep.call_args_list], [1.0, 2.0])

        with patch.object(
            ce.requests, "get", side_effect=cluster_effects
        ) as mock_cluster_get, patch.object(ce.time, "sleep") as mock_sleep_cluster:
            ce.fetch_existing_clusters("fintech", config=self.cfg)

        self.assertEqual(mock_cluster_get.call_count, 2)
        self.assertEqual([call.args[0] for call in mock_sleep_cluster.call_args_list], [1.0])

    def test_get_retry_exhaustion_raises_after_three_attempts_and_no_retry_on_http_error(self):
        with patch.object(
            ce.requests,
            "get",
            side_effect=[
                requests.ReadTimeout("t1"),
                requests.ReadTimeout("t2"),
                requests.ReadTimeout("t3"),
                make_mock_response(200, json_data=[]),
            ],
        ) as mock_get, patch.object(ce.time, "sleep") as mock_sleep:
            with self.assertRaises(requests.ReadTimeout):
                ce.fetch_raw_posts("fintech", config=self.cfg)

        self.assertEqual(mock_get.call_count, 3)
        self.assertEqual([call.args[0] for call in mock_sleep.call_args_list], [1.0, 2.0])

        with patch.object(
            ce.requests,
            "get",
            return_value=make_mock_response(500, text="server error"),
        ) as mock_http_err, patch.object(ce.time, "sleep") as mock_sleep_err:
            with self.assertRaises(requests.HTTPError):
                ce.fetch_existing_clusters("fintech", config=self.cfg)

        self.assertEqual(mock_http_err.call_count, 1)
        self.assertEqual(mock_sleep_err.call_count, 0)

    def test_post_does_not_retry_and_groq_retries_bounded_on_timeout(self):
        with patch.object(
            ce.requests, "post", side_effect=requests.ReadTimeout("post timed out")
        ) as mock_post, patch.object(ce.time, "sleep") as mock_sleep:
            with self.assertRaises(requests.ReadTimeout):
                ce.insert_problem_statements(
                    self.sample_clusters, self.sample_posts, config=self.cfg
                )

        self.assertEqual(mock_post.call_count, 1)
        self.assertEqual(mock_sleep.call_count, 0)

        with patch.object(
            ce.requests, "post", side_effect=requests.ReadTimeout("groq timed out")
        ) as mock_groq_post, patch.object(ce.time, "sleep") as mock_sleep_groq:
            with self.assertRaises(requests.ReadTimeout):
                ce.call_groq("prompt", config=self.cfg)

        self.assertEqual(mock_groq_post.call_count, 1 + ce.GROQ_MAX_RETRIES)
        self.assertEqual(mock_sleep_groq.call_count, ce.GROQ_MAX_RETRIES)

    def test_pagination_and_request_logging_are_concise_and_redacted(self):
        page1 = [dict(self.sample_posts[0], id=f"00000000-0000-0000-0000-{i:012d}") for i in range(2)]
        page2 = [dict(self.sample_posts[0], id="00000000-0000-0000-0000-000000000002")]

        get_responses = [
            make_mock_response(200, json_data=[]),
            requests.ReadTimeout("transient page 1 timeout"),
            make_mock_response(200, json_data=page1),
            make_mock_response(200, json_data=page2),
        ]

        stdout_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf), patch.object(
            ce.requests, "get", side_effect=get_responses
        ), patch.object(ce.time, "sleep"), patch.object(
            ce.requests, "post", return_value=make_mock_response(201, json_data=[{"id": "row-1"}])
        ):
            ce.fetch_existing_clusters("fintech", page_size=2, config=self.cfg)
            fetched = ce.fetch_raw_posts("fintech", page_size=2, config=self.cfg)
            ce.insert_problem_statements(self.sample_clusters, fetched, config=self.cfg)

        logs = stdout_buf.getvalue()
        self.assertIn("Supabase GET existing_clusters (domain=fintech, page=1, offset=0, attempt=1/3)...", logs)
        self.assertIn("Supabase GET raw_posts (domain=fintech, page=1, offset=0, attempt=1/3)...", logs)
        self.assertIn("retrying in 1.0s...", logs)
        self.assertIn("Supabase GET raw_posts (domain=fintech, page=1, offset=0, attempt=2/3)...", logs)
        self.assertIn("Supabase GET raw_posts (domain=fintech, page=2, offset=2, attempt=1/3)...", logs)
        self.assertIn("Supabase POST problem_statements (domain=fintech, rows=1, attempt=1/1)...", logs)

        self.assertNotIn(self.cfg["SUPABASE_URL"], logs)
        self.assertNotIn(self.cfg["SUPABASE_SERVICE_ROLE_KEY"], logs)
        self.assertNotIn(self.cfg["GROQ_API_KEY"], logs)
        self.assertNotIn("Bearer", logs)


class TestGroqRateLimitReliability(unittest.TestCase):
    def setUp(self):
        self.cfg = {
            "SUPABASE_URL": "https://secret-staging-host.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "super-secret-service-role-key",
            "GROQ_API_KEY": "gsk_super_secret_groq_key_12345",
        }
        self.posts = [
            {
                "id": f"00000000-0000-0000-0000-{i:012d}",
                "title": f"Post {i} problem",
                "points": 50 - i,
                "num_comments": 4,
                "url": f"https://example.com/{i}",
                "created_at_source": "2026-03-01T00:00:00Z",
            }
            for i in range(4)
        ]

    @staticmethod
    def _groq_ok(cluster_title="Detected cluster", source_indices=None, total_tokens=4500, headers=None):
        indices = [0] if source_indices is None else source_indices
        return make_mock_response(
            200,
            json_data={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "clusters": [
                                        {
                                            "title": cluster_title,
                                            "summary": "Users face a clear recurring issue.",
                                            "gap": "Missing workflow",
                                            "existing_solutions": "unknown",
                                            "affected_users": "Users",
                                            "scope_estimate": "weekend",
                                            "confidence": "low",
                                            "source_indices": indices,
                                        }
                                    ]
                                }
                            )
                        }
                    }
                ],
                "usage": {
                    "prompt_tokens": max(0, total_tokens - 500),
                    "completion_tokens": 500,
                    "total_tokens": total_tokens,
                },
            },
            headers=headers or {},
        )

    def test_1_transient_429_recovery_respects_retry_after_and_reset_headers(self):
        tpm_429 = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached for model on tokens per minute (TPM): Limit 8000, Used 5200, Requested 2500.",
                }
            },
            headers={
                "Retry-After": "6.5",
                "x-ratelimit-reset-tokens": "19.0s",
                "x-ratelimit-remaining-tokens": "2800",
                "x-ratelimit-remaining-requests": "98",
            },
        )
        rpm_429_with_retry_after = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached for model on requests per minute (RPM).",
                }
            },
            headers={
                "Retry-After": "3.0",
                "x-ratelimit-reset-requests": "3h12m",
                "x-ratelimit-remaining-requests": "97",
            },
        )
        rpm_429_no_retry_after = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached for model on requests per minute (RPM).",
                }
            },
            headers={
                "x-ratelimit-reset-requests": "40.0s",
                "x-ratelimit-remaining-requests": "96",
            },
        )

        with patch.object(
            ce.requests, "post", side_effect=[tpm_429, self._groq_ok("Recovered TPM")]
        ) as mock_post, patch.object(ce.time, "sleep") as mock_sleep:
            clusters, telemetry = ce.call_groq_with_telemetry("prompt", config=self.cfg)

        self.assertEqual(len(clusters), 1)
        self.assertEqual(clusters[0]["title"], "Recovered TPM")
        self.assertEqual(mock_post.call_count, 2)
        # Retry-After (6.5s) takes precedence over x-ratelimit-reset-tokens (19.0s), plus 1.0s buffer
        self.assertEqual([c.args[0] for c in mock_sleep.call_args_list], [7.5])
        self.assertEqual(telemetry["usage"]["total_tokens"], 4500)

        with patch.object(
            ce.requests,
            "post",
            side_effect=[rpm_429_with_retry_after, self._groq_ok("Recovered RPM retry-after")],
        ) as mock_rpm_post, patch.object(ce.time, "sleep") as mock_rpm_sleep:
            clusters_rpm, _ = ce.call_groq_with_telemetry("prompt", config=self.cfg)

        self.assertEqual(clusters_rpm[0]["title"], "Recovered RPM retry-after")
        self.assertEqual(mock_rpm_post.call_count, 2)
        # Uses Retry-After (3.0 + 1.0 = 4.0s), ignoring RPD x-ratelimit-reset-requests (3h12m)
        self.assertEqual([c.args[0] for c in mock_rpm_sleep.call_args_list], [4.0])

        with patch.object(
            ce.requests,
            "post",
            side_effect=[rpm_429_no_retry_after, self._groq_ok("Recovered RPM fallback")],
        ) as mock_rpm_fb_post, patch.object(ce.time, "sleep") as mock_rpm_fb_sleep:
            clusters_rpm_fb, _ = ce.call_groq_with_telemetry("prompt", config=self.cfg)

        self.assertEqual(clusters_rpm_fb[0]["title"], "Recovered RPM fallback")
        self.assertEqual(mock_rpm_fb_post.call_count, 2)
        # Without Retry-After, RPM uses bounded fallback (5.0 * 1 + 1.0 = 6.0s), NOT RPD reset (40.0s)
        self.assertEqual([c.args[0] for c in mock_rpm_fb_sleep.call_args_list], [6.0])

    def test_2_duration_parsing_and_compound_reset_header_fallback(self):
        self.assertEqual(ce._parse_groq_duration_seconds("12"), 12.0)
        self.assertEqual(ce._parse_groq_duration_seconds("7.66s"), 7.66)
        self.assertEqual(ce._parse_groq_duration_seconds("500ms"), 0.5)
        self.assertAlmostEqual(ce._parse_groq_duration_seconds("2m59.56s"), 179.56, places=2)
        self.assertAlmostEqual(ce._parse_groq_duration_seconds("1h2m3.5s"), 3723.5, places=2)
        self.assertEqual(ce._parse_groq_duration_seconds("0s"), 0.0)
        self.assertIsNone(ce._parse_groq_duration_seconds(None))
        self.assertIsNone(ce._parse_groq_duration_seconds(""))
        self.assertIsNone(ce._parse_groq_duration_seconds("-5s"))
        self.assertIsNone(ce._parse_groq_duration_seconds("5s_garbage"))

        tpm_compound = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached on tokens per minute (TPM).",
                }
            },
            headers={"x-ratelimit-reset-tokens": "1m2s"},
        )
        with patch.object(
            ce.requests, "post", side_effect=[tpm_compound, self._groq_ok()]
        ), patch.object(ce.time, "sleep") as mock_sleep:
            clusters, _ = ce.call_groq_with_telemetry("prompt", config=self.cfg)

        self.assertEqual(len(clusters), 1)
        self.assertEqual([c.args[0] for c in mock_sleep.call_args_list], [63.0])

    def test_3_daily_limit_and_unknown_or_oversize_fail_fast(self):
        rpd_resp = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached for model on requests per day (RPD): Limit 100, Used 100.",
                }
            },
            headers={"x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "3h12m"},
        )
        with patch.object(ce.requests, "post", return_value=rpd_resp) as mock_rpd, patch.object(
            ce.time, "sleep"
        ) as mock_sleep_rpd:
            with self.assertRaises(RuntimeError) as ctx_rpd:
                ce.call_groq_with_telemetry("prompt", config=self.cfg)
        self.assertIn("RPD", str(ctx_rpd.exception))
        self.assertEqual(mock_rpd.call_count, 1)
        self.assertEqual(mock_sleep_rpd.call_count, 0)

        # Header-only RPD exhaustion (x-ratelimit-remaining-requests == 0 without RPD text)
        rpd_hdr_resp = make_mock_response(
            429,
            json_data={"error": {"code": "rate_limit_exceeded", "message": "Rate limit reached."}},
            headers={"x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2h"},
        )
        with patch.object(ce.requests, "post", return_value=rpd_hdr_resp) as mock_rpd_hdr, patch.object(
            ce.time, "sleep"
        ) as mock_sleep_rpd_hdr:
            with self.assertRaises(RuntimeError) as ctx_rpd_hdr:
                ce.call_groq_with_telemetry("prompt", config=self.cfg)
        self.assertIn("RPD", str(ctx_rpd_hdr.exception))
        self.assertEqual(mock_rpd_hdr.call_count, 1)
        self.assertEqual(mock_sleep_rpd_hdr.call_count, 0)

        tpd_resp = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached for model on tokens per day (TPD).",
                }
            },
            headers={"x-ratelimit-reset-tokens": "4h"},
        )
        with patch.object(ce.requests, "post", return_value=tpd_resp) as mock_tpd, patch.object(
            ce.time, "sleep"
        ) as mock_sleep_tpd:
            with self.assertRaises(RuntimeError) as ctx_tpd:
                ce.call_groq_with_telemetry("prompt", config=self.cfg)
        self.assertIn("TPD", str(ctx_tpd.exception))
        self.assertEqual(mock_tpd.call_count, 1)
        self.assertEqual(mock_sleep_tpd.call_count, 0)

        # Unsupported 429 must classify as unknown (never fabricate TPM) and fail safely
        unknown_resp = make_mock_response(
            429,
            json_data={"error": {"code": "rate_limit_exceeded", "message": "Too many requests."}},
            headers={"Retry-After": "3", "x-ratelimit-remaining-tokens": "1500"},
        )
        with patch.object(ce.requests, "post", return_value=unknown_resp) as mock_unk, patch.object(
            ce.time, "sleep"
        ) as mock_sleep_unk:
            with self.assertRaises(RuntimeError) as ctx_unk:
                ce.call_groq_with_telemetry("prompt", config=self.cfg)
        self.assertIn("unknown", str(ctx_unk.exception))
        self.assertNotIn("TPM", str(ctx_unk.exception))
        self.assertEqual(mock_unk.call_count, 1)
        self.assertEqual(mock_sleep_unk.call_count, 0)

        # Oversize single request (requested > limit) fails fast without pointless sleep
        oversize_resp = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached on tokens per minute (TPM): Limit 8000, Used 0, Requested 9200.",
                }
            },
            headers={"Retry-After": "5"},
        )
        with patch.object(ce.requests, "post", return_value=oversize_resp) as mock_over, patch.object(
            ce.time, "sleep"
        ) as mock_sleep_over:
            with self.assertRaises(RuntimeError):
                ce.call_groq_with_telemetry("prompt", config=self.cfg)
        self.assertEqual(mock_over.call_count, 1)
        self.assertEqual(mock_sleep_over.call_count, 0)

    def test_4_retry_exhaustion_and_secret_redaction(self):
        tpm_429 = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached on tokens per minute (TPM).",
                }
            },
            headers={"Retry-After": "2", "x-ratelimit-remaining-tokens": "0"},
        )
        secret_prompt = "SECRET_PROMPT_MARKER_DO_NOT_LOG"
        stdout_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf), patch.object(
            ce.requests, "post", side_effect=[tpm_429, tpm_429, tpm_429, self._groq_ok()]
        ) as mock_post, patch.object(ce.time, "sleep") as mock_sleep:
            with self.assertRaises(RuntimeError) as ctx:
                ce.call_groq_with_telemetry(secret_prompt, config=self.cfg)

        self.assertEqual(mock_post.call_count, 3)
        self.assertEqual([c.args[0] for c in mock_sleep.call_args_list], [3.0, 3.0])
        combined_output = stdout_buf.getvalue() + "\n" + str(ctx.exception)
        self.assertNotIn(self.cfg["GROQ_API_KEY"], combined_output)
        self.assertNotIn("Bearer", combined_output)
        self.assertNotIn("Authorization", combined_output)
        self.assertNotIn(secret_prompt, combined_output)

    def test_5_non_429_client_errors_fail_immediately(self):
        for status in (400, 401):
            err_resp = make_mock_response(status, json_data={"error": {"message": "bad request"}})
            with patch.object(ce.requests, "post", return_value=err_resp) as mock_post, patch.object(
                ce.time, "sleep"
            ) as mock_sleep:
                with self.assertRaises(requests.HTTPError):
                    ce.call_groq_with_telemetry("prompt", config=self.cfg)
            self.assertEqual(mock_post.call_count, 1)
            self.assertEqual(mock_sleep.call_count, 0)

    def test_6_proactive_inter_batch_pacing_skips_sleep_after_final_batch(self):
        def fake_get(url, headers=None, params=None, timeout=None):
            if "problem_statements" in url:
                return make_mock_response(200, json_data=[])
            return make_mock_response(200, json_data=self.posts[:3])

        batch1_resp = self._groq_ok(
            "Batch 1 cluster",
            total_tokens=4500,
            headers={
                "x-ratelimit-limit-tokens": "8000",
                "x-ratelimit-remaining-tokens": "3500",
                "x-ratelimit-reset-tokens": "12.5s",
                "x-ratelimit-remaining-requests": "99",
            },
        )
        # Final batch has very low remaining tokens, but NO sleep should happen after the final batch
        batch2_resp = self._groq_ok(
            "Batch 2 cluster",
            total_tokens=2000,
            headers={
                "x-ratelimit-limit-tokens": "8000",
                "x-ratelimit-remaining-tokens": "100",
                "x-ratelimit-reset-tokens": "45.0s",
                "x-ratelimit-remaining-requests": "98",
            },
        )
        groq_resps = iter([batch1_resp, batch2_resp])

        def fake_post(url, headers=None, json=None, timeout=None):
            if "api.groq.com" in url:
                return next(groq_resps)
            return make_mock_response(201, json_data=json)

        with patch.object(ce.requests, "get", side_effect=fake_get), patch.object(
            ce.requests, "post", side_effect=fake_post
        ), patch.object(ce.time, "sleep") as mock_sleep:
            summary = ce.run_clustering_pipeline(domain="fintech", batch_size=2, config=self.cfg)

        self.assertEqual(summary["batches"], 2)
        self.assertEqual(summary["inserted"], 2)
        # Cooled down once (12.5 + 1.0 = 13.5s) between Batch 1 and Batch 2; zero sleep after Batch 2
        self.assertEqual([c.args[0] for c in mock_sleep.call_args_list], [13.5])

        # Verify no cooldown occurs when remaining_tokens comfortably exceeds usage + buffer
        batch1_plenty = self._groq_ok(
            "Batch 1 plenty",
            total_tokens=2000,
            headers={
                "x-ratelimit-limit-tokens": "8000",
                "x-ratelimit-remaining-tokens": "6000",
                "x-ratelimit-reset-tokens": "10.0s",
                "x-ratelimit-remaining-requests": "99",
            },
        )
        batch2_plenty = self._groq_ok("Batch 2 plenty", total_tokens=1500)
        groq_resps_plenty = iter([batch1_plenty, batch2_plenty])

        def fake_post_plenty(url, headers=None, json=None, timeout=None):
            if "api.groq.com" in url:
                return next(groq_resps_plenty)
            return make_mock_response(201, json_data=json)

        with patch.object(ce.requests, "get", side_effect=fake_get), patch.object(
            ce.requests, "post", side_effect=fake_post_plenty
        ), patch.object(ce.time, "sleep") as mock_sleep_plenty:
            ce.run_clustering_pipeline(domain="fintech", batch_size=2, config=self.cfg)

        self.assertEqual(mock_sleep_plenty.call_count, 0)

    def test_7_resume_after_committed_batch_without_duplicate_insertion(self):
        stored_rows = []
        rpd_429 = make_mock_response(
            429,
            json_data={
                "error": {
                    "code": "rate_limit_exceeded",
                    "message": "Rate limit reached on requests per day (RPD).",
                }
            },
            headers={"x-ratelimit-remaining-requests": "0"},
        )

        def fake_get_run1(url, headers=None, params=None, timeout=None):
            if "problem_statements" in url:
                return make_mock_response(200, json_data=list(stored_rows))
            return make_mock_response(200, json_data=self.posts)

        groq_run1 = iter([self._groq_ok("Batch 1 cluster", source_indices=[0, 1]), rpd_429])

        def fake_post_run1(url, headers=None, json=None, timeout=None):
            if "api.groq.com" in url:
                return next(groq_run1)
            stored_rows.extend(json)
            return make_mock_response(201, json_data=json)

        with patch.object(ce.requests, "get", side_effect=fake_get_run1), patch.object(
            ce.requests, "post", side_effect=fake_post_run1
        ), patch.object(ce.time, "sleep"):
            with self.assertRaises(RuntimeError) as ctx_run1:
                ce.run_clustering_pipeline(domain="fintech", batch_size=2, config=self.cfg)

        self.assertIn("Batch 2 failed after 1 committed batch(es) (1 cluster(s) persisted)", str(ctx_run1.exception))
        self.assertEqual(len(stored_rows), 1)
        batch1_fp = stored_rows[0]["cluster_fingerprint"]

        # Run 2: resume after Batch 1 already committed
        seen_groq_prompts = []

        def fake_get_run2(url, headers=None, params=None, timeout=None):
            if "problem_statements" in url:
                return make_mock_response(200, json_data=list(stored_rows))
            return make_mock_response(200, json_data=self.posts)

        def fake_post_run2(url, headers=None, json=None, timeout=None):
            if "api.groq.com" in url:
                seen_groq_prompts.append(json["messages"][0]["content"])
                return self._groq_ok("Batch 2 cluster", source_indices=[0, 1])
            stored_rows.extend(json)
            return make_mock_response(201, json_data=json)

        with patch.object(ce.requests, "get", side_effect=fake_get_run2), patch.object(
            ce.requests, "post", side_effect=fake_post_run2
        ), patch.object(ce.time, "sleep"):
            summary_run2 = ce.run_clustering_pipeline(domain="fintech", batch_size=2, config=self.cfg)

        self.assertEqual(summary_run2["already_clustered_skipped"], 2)
        self.assertEqual(summary_run2["unclustered_processed"], 2)
        self.assertEqual(summary_run2["batches"], 1)
        self.assertEqual(summary_run2["inserted"], 1)
        self.assertEqual(len(seen_groq_prompts), 1)
        self.assertNotIn(self.posts[0]["title"], seen_groq_prompts[0])
        self.assertNotIn(self.posts[1]["title"], seen_groq_prompts[0])
        self.assertIn(self.posts[2]["title"], seen_groq_prompts[0])
        self.assertIn(self.posts[3]["title"], seen_groq_prompts[0])
        self.assertNotIn(self.posts[2]["id"], seen_groq_prompts[0])
        self.assertEqual(len(stored_rows), 2)
        self.assertEqual(stored_rows[0]["cluster_fingerprint"], batch1_fp)
        self.assertNotEqual(stored_rows[1]["cluster_fingerprint"], batch1_fp)

    def test_8_missing_clusters_key_raises_with_top_level_keys(self):
        resp = make_mock_response(
            200,
            json_data={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {"content": json.dumps({"problems": [], "meta": {"ok": True}})},
                    }
                ],
                "usage": {"total_tokens": 300},
            },
        )
        with patch.object(ce.requests, "post", return_value=resp):
            with self.assertRaises(RuntimeError) as ctx:
                ce.call_groq_with_telemetry("prompt", config=self.cfg)
        msg = str(ctx.exception)
        self.assertIn("problems", msg)
        self.assertIn("meta", msg)
        self.assertIn("finish_reason=stop", msg)

    def test_9_non_list_clusters_or_scalar_json_raises_runtime_error(self):
        for bad_payload in ({"clusters": None}, {"clusters": {"title": "single"}}):
            resp = make_mock_response(
                200,
                json_data={
                    "choices": [
                        {
                            "finish_reason": "stop",
                            "message": {"content": json.dumps(bad_payload)},
                        }
                    ],
                },
            )
            with patch.object(ce.requests, "post", return_value=resp):
                with self.assertRaises(RuntimeError):
                    ce.call_groq_with_telemetry("prompt", config=self.cfg)

        scalar_resp = make_mock_response(
            200,
            json_data={
                "choices": [
                    {"finish_reason": "stop", "message": {"content": "null"}},
                ],
            },
        )
        with patch.object(ce.requests, "post", return_value=scalar_resp):
            with self.assertRaises(RuntimeError) as ctx_scalar:
                ce.call_groq_with_telemetry("prompt", config=self.cfg)
        self.assertIn("NoneType", str(ctx_scalar.exception))

    def test_10_empty_or_none_content_with_finish_reason_length_raises(self):
        for empty_content in (None, "", "   "):
            resp = make_mock_response(
                200,
                json_data={
                    "choices": [
                        {
                            "finish_reason": "length",
                            "message": {"content": empty_content, "reasoning": "long chain"},
                        }
                    ],
                    "usage": {
                        "total_tokens": 4096,
                        "completion_tokens_details": {"reasoning_tokens": 4096},
                    },
                },
            )
            with patch.object(ce.requests, "post", return_value=resp):
                with self.assertRaises(RuntimeError) as ctx:
                    ce.call_groq_with_telemetry("prompt", config=self.cfg)
            msg = str(ctx.exception)
            self.assertIn("finish_reason=length", msg)
            self.assertIn("reasoning_tokens=4096", msg)

    def test_11_explicit_empty_clusters_returns_empty_and_logs_diagnostics(self):
        resp = make_mock_response(
            200,
            json_data={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {"content": json.dumps({"clusters": []})},
                    }
                ],
                "usage": {
                    "prompt_tokens": 1000,
                    "completion_tokens": 150,
                    "total_tokens": 1150,
                    "completion_tokens_details": {"reasoning_tokens": 120},
                },
            },
        )
        with patch.object(ce.requests, "post", return_value=resp):
            clusters, telemetry = ce.call_groq_with_telemetry("prompt", config=self.cfg)

        self.assertEqual(clusters, [])
        self.assertEqual(telemetry["finish_reason"], "stop")
        self.assertEqual(telemetry["top_level_keys"], ["clusters"])
        self.assertEqual(telemetry["usage"]["reasoning_tokens"], 120)

        stdout_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf), patch.object(
            ce.requests,
            "get",
            side_effect=[
                make_mock_response(200, json_data=[]),
                make_mock_response(200, json_data=self.posts[:2]),
            ],
        ), patch.object(ce.requests, "post", return_value=resp):
            summary = ce.run_clustering_pipeline(domain="fintech", batch_size=2, config=self.cfg)

        self.assertEqual(summary["inserted"], 0)
        logs = stdout_buf.getvalue()
        self.assertIn("finish_reason=stop", logs)
        self.assertIn("reasoning_tokens=120", logs)
        self.assertNotIn(self.cfg["GROQ_API_KEY"], logs)
        self.assertNotIn(self.posts[0]["title"], logs)


class TestMultiDomainCliAndIsolation(unittest.TestCase):
    def setUp(self):
        self.cfg = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "test-service-key",
            "GROQ_API_KEY": "test-groq-key",
        }
        self.posts = [
            {
                "id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                "title": "CI/CD pipeline takes 45 minutes per PR",
                "points": 80,
                "num_comments": 12,
                "url": "https://example.com/ci",
                "created_at_source": "2026-03-01T00:00:00Z",
            }
        ]

    def test_scrape_hn_domain_cli_defaults_normalization_and_validation(self):
        self.assertEqual(sh.DOMAIN, "fintech")
        self.assertEqual(sh.KEYWORDS, sh.DOMAIN_KEYWORDS["fintech"])
        self.assertEqual(len(sh.DOMAIN_KEYWORDS["fintech"]), 16)
        for starter in ("devtools", "security", "ai_tooling", "healthcare"):
            self.assertEqual(len(sh.DOMAIN_KEYWORDS[starter]), 8)

        self.assertEqual(sh.parse_args([]).domain, "fintech")
        self.assertEqual(sh.parse_args(["--domain", " DevTools "]).domain, "devtools")

        stderr_buf = io.StringIO()
        with contextlib.redirect_stderr(stderr_buf):
            with self.assertRaises(SystemExit) as ctx:
                sh.parse_args(["--domain", "nonexistent_domain"])
        self.assertEqual(ctx.exception.code, 2)
        self.assertIn("Unsupported domain", stderr_buf.getvalue())

    def test_scrape_hn_pipeline_writes_selected_domain_and_logs(self):
        posted_payloads = []
        seen_keywords = []

        def fake_hn_get(url, params=None, timeout=None):
            seen_keywords.append(params["query"])
            return make_mock_response(
                200,
                json_data={
                    "hits": [
                        {
                            "objectID": f"hn-{len(seen_keywords)}",
                            "title": f"Pain: {params['query']}",
                            "points": 25,
                            "num_comments": 5,
                            "created_at": "2026-03-01T00:00:00Z",
                        }
                    ]
                },
            )

        def fake_supabase_post(url, headers=None, json=None, timeout=None):
            posted_payloads.extend(json)
            return make_mock_response(201, text="")

        stdout_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf), patch.object(
            sh.requests, "get", side_effect=fake_hn_get
        ), patch.object(sh.requests, "post", side_effect=fake_supabase_post):
            with patch.object(sh, "get_config", return_value=self.cfg):
                sh.main(["--domain", "devtools"])

        self.assertEqual(seen_keywords, sh.DOMAIN_KEYWORDS["devtools"])
        self.assertEqual(len(posted_payloads), len(sh.DOMAIN_KEYWORDS["devtools"]))
        self.assertTrue(all(r["domain"] == "devtools" for r in posted_payloads))
        logs = stdout_buf.getvalue()
        self.assertIn("Scraping Hacker News for domain 'devtools'", logs)
        self.assertIn("Done (domain 'devtools')", logs)

    def test_cluster_and_enrich_cli_defaults_and_blank_rejection(self):
        self.assertEqual(ce.parse_args([]).domain, "fintech")
        self.assertEqual(ce.parse_args(["--domain", "  AI_Tooling  "]).domain, "ai_tooling")

        stderr_buf = io.StringIO()
        with contextlib.redirect_stderr(stderr_buf):
            with self.assertRaises(SystemExit) as ctx:
                ce.parse_args(["--domain", "   "])
        self.assertEqual(ctx.exception.code, 2)
        self.assertIn("non-empty", stderr_buf.getvalue())

    def test_build_prompt_uses_passed_domain(self):
        devtools_prompt = ce.build_prompt(self.posts, domain="devtools")
        self.assertIn('about the "devtools" domain', devtools_prompt)
        self.assertNotIn('about the "fintech" domain', devtools_prompt)
        self.assertNotIn("fintech", devtools_prompt)

    def test_non_fintech_clustering_produces_distinct_domain_scoped_fingerprints(self):
        fintech_fp = ce.compute_cluster_fingerprint(
            "fintech", [self.posts[0]["id"]], require_non_empty=True
        )
        captured = {"prompts": [], "inserted_rows": [], "get_domains": []}

        def fake_get(url, headers=None, params=None, timeout=None):
            captured["get_domains"].append(params.get("domain"))
            if "problem_statements" in url:
                return make_mock_response(200, json_data=[])
            return make_mock_response(200, json_data=self.posts)

        def fake_post(url, headers=None, json=None, timeout=None):
            if "api.groq.com" in url:
                captured["prompts"].append(json["messages"][0]["content"])
                return make_mock_response(
                    200,
                    json_data={
                        "choices": [
                            {
                                "finish_reason": "stop",
                                "message": {
                                    "content": __import__("json").dumps(
                                        {
                                            "clusters": [
                                                {
                                                    "title": "Slow CI/CD pull request feedback",
                                                    "summary": "Developers report 45-minute PR pipelines.",
                                                    "gap": "Fast incremental builds",
                                                    "existing_solutions": "unknown",
                                                    "affected_users": "Backend engineers",
                                                    "scope_estimate": "semester",
                                                    "confidence": "low",
                                                    "source_indices": [0],
                                                }
                                            ]
                                        }
                                    )
                                },
                            }
                        ],
                        "usage": {"total_tokens": 1200},
                    },
                )
            captured["inserted_rows"].extend(json)
            return make_mock_response(201, json_data=json)

        with patch.object(ce.requests, "get", side_effect=fake_get), patch.object(
            ce.requests, "post", side_effect=fake_post
        ), patch.object(ce, "get_config", return_value=self.cfg):
            ce.main(["--domain", "devtools"])

        self.assertEqual(captured["get_domains"], ["eq.devtools", "eq.devtools"])
        self.assertEqual(len(captured["prompts"]), 1)
        self.assertIn('about the "devtools" domain', captured["prompts"][0])
        self.assertEqual(len(captured["inserted_rows"]), 1)
        row = captured["inserted_rows"][0]
        self.assertEqual(row["domain"], "devtools")
        self.assertNotEqual(row["cluster_fingerprint"], fintech_fp)
        self.assertEqual(
            row["cluster_fingerprint"],
            ce.compute_cluster_fingerprint("devtools", [self.posts[0]["id"]], require_non_empty=True),
        )


class TestPhase2BackendHardening(unittest.TestCase):
    def setUp(self):
        self.cfg = {
            "SUPABASE_URL": "https://hardened-example.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "sb-secret-service-key",
            "GROQ_API_KEY": "gsk_secret_groq_key",
        }
        self.posts = [
            {
                "id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                "title": "Unicode test — café & em-dash™",
                "points": 55,
                "num_comments": 9,
                "url": "https://example.com/post-1",
                "created_at_source": "2026-03-01T00:00:00Z",
            },
            {
                "id": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                "title": "Second billing friction thread",
                "points": 31,
                "num_comments": 4,
                "url": "https://example.com/post-2",
                "created_at_source": "2026-03-02T00:00:00Z",
            },
        ]

    def test_phase2_migration_and_gitignore(self):
        sql = PHASE2_MIGRATION_PATH.read_text(encoding="utf-8")
        self.assertIn(
            "CREATE INDEX IF NOT EXISTS idx_raw_posts_domain_points_id", sql
        )
        self.assertIn("ON public.raw_posts (domain, points DESC, id ASC)", sql)
        self.assertIn(
            "CREATE INDEX IF NOT EXISTS idx_problem_statements_domain_created", sql
        )
        self.assertIn(
            "ON public.problem_statements (domain, created_at ASC, id ASC)", sql
        )
        self.assertIn(
            "REVOKE MAINTAIN ON TABLE public.raw_posts, public.problem_statements", sql
        )

        gitignore = (REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
        self.assertIn("supabase/.temp/", gitignore)

    def test_env_config_utf8_and_safe_host_logging(self):
        ec.configure_utf8_stdio()
        fake_env = {
            "SUPABASE_URL": "https://my-staging-ref.supabase.co",
            "SUPABASE_SERVICE_ROLE_KEY": "super-secret-service-key",
        }
        stdout_buf = io.StringIO()
        with patch.dict("os.environ", fake_env, clear=True), patch.object(
            ec, "ENV_CANDIDATES", ()
        ), contextlib.redirect_stdout(stdout_buf):
            loaded = ec.load_required_env(("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"))

        self.assertEqual(loaded["SUPABASE_URL"], fake_env["SUPABASE_URL"])
        logs = stdout_buf.getvalue()
        self.assertIn("supabase_host=my-staging-ref.supabase.co", logs)
        self.assertNotIn("super-secret-service-key", logs)

    def test_scrape_hn_retries_separated_counts_and_dry_run(self):
        calls = {"get": 0, "post": 0}

        def flaky_hn_get(url, params=None, timeout=None):
            calls["get"] += 1
            if calls["get"] == 1:
                raise sh.requests.Timeout("timed out")
            if calls["get"] == 2:
                return make_mock_response(429, headers={"retry-after": "0"})
            return make_mock_response(
                200,
                json_data={
                    "hits": [
                        {
                            "objectID": "hn-100",
                            "title": "Invoice pain",
                            "points": 10,
                            "num_comments": 2,
                            "created_at": "2026-03-01T00:00:00Z",
                        }
                    ]
                },
            )

        with patch.object(sh.requests, "get", side_effect=flaky_hn_get), patch.object(
            sh.time, "sleep"
        ):
            hits = sh.fetch_hn_posts("invoicing pain")
        self.assertEqual(len(hits), 1)
        self.assertEqual(calls["get"], 3)

        # Duplicate raw_id vs missing raw_id separated accurately
        rows = [
            {"raw_id": "101", "title": "First"},
            {"raw_id": "101", "title": "Duplicate"},
            {"raw_id": "", "title": "Missing"},
            {"raw_id": None, "title": "Missing 2"},
        ]
        deduped, dups, missing = sh.partition_rows_by_raw_id(rows)
        self.assertEqual(len(deduped), 1)
        self.assertEqual(dups, 1)
        self.assertEqual(missing, 2)

        def flaky_supabase_post(url, headers=None, json=None, timeout=None):
            calls["post"] += 1
            if calls["post"] == 1:
                return make_mock_response(503, text="upstream unavailable")
            return make_mock_response(201, text="")

        with patch.object(
            sh.requests, "post", side_effect=flaky_supabase_post
        ), patch.object(sh.time, "sleep"):
            stats = sh.insert_into_supabase(rows, config=self.cfg)
        self.assertEqual(calls["post"], 2)
        self.assertEqual(stats["duplicate_raw_ids"], 1)
        self.assertEqual(stats["missing_raw_ids"], 2)

        # --dry-run must NOT call Supabase POST or require Supabase credentials
        parsed = sh.parse_args(["--domain", "security", "--dry-run"])
        self.assertTrue(parsed.dry_run)
        with patch.object(
            sh.requests,
            "get",
            return_value=make_mock_response(
                200,
                json_data={
                    "hits": [
                        {"objectID": "sec-1", "title": "IAM permissions nightmare"}
                    ]
                },
            ),
        ), patch.object(sh.requests, "post") as mock_post_dry:
            stdout_buf = io.StringIO()
            with contextlib.redirect_stdout(stdout_buf):
                sh.main(["--domain", "security", "--dry-run"])
        self.assertEqual(mock_post_dry.call_count, 0)
        self.assertIn("previewed (dry-run)", stdout_buf.getvalue())

    def test_cluster_prompt_omits_uuid_and_url_and_defaults_batch_40(self):
        prompt = ce.build_prompt(self.posts, domain="devtools")
        self.assertIn('[0] title="Unicode test — café & em-dash™" | points=55 | comments=9', prompt)
        self.assertNotIn("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", prompt)
        self.assertNotIn("https://example.com/post-1", prompt)
        self.assertNotIn("id=", prompt)
        self.assertNotIn("url=", prompt)

        args_default = ce.parse_args([])
        self.assertEqual(args_default.batch_size, 40)
        self.assertFalse(args_default.dry_run)
        args_custom = ce.parse_args(["--domain", "security", "--batch-size", "25", "--dry-run"])
        self.assertEqual(args_custom.batch_size, 25)
        self.assertTrue(args_custom.dry_run)

        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as ctx:
                ce.parse_args(["--batch-size", "0"])
            self.assertEqual(ctx.exception.code, 2)

    def test_groq_retries_transient_5xx_and_timeout(self):
        ok_resp = make_mock_response(
            200,
            json_data={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {"content": json.dumps({"clusters": []})},
                    }
                ],
                "usage": {"total_tokens": 300},
            },
        )
        responses = [
            ce.requests.Timeout("groq slow"),
            make_mock_response(503, text="service unavailable"),
            ok_resp,
        ]

        def flaky_post(*args, **kwargs):
            nxt = responses.pop(0)
            if isinstance(nxt, Exception):
                raise nxt
            return nxt

        with patch.object(ce.requests, "post", side_effect=flaky_post), patch.object(
            ce.time, "sleep"
        ) as mock_sleep:
            clusters, _telemetry = ce.call_groq_with_telemetry("prompt", config=self.cfg)
        self.assertEqual(clusters, [])
        self.assertEqual(mock_sleep.call_count, 2)

    def test_max_pages_truncation_warning_and_dry_run_skip(self):
        full_cluster_page = [
            {
                "id": "11111111-1111-1111-1111-111111111111",
                "domain": "fintech",
                "source_post_ids": ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"],
                "cluster_fingerprint": "fp-1",
            }
        ]
        stdout_buf = io.StringIO()
        with patch.object(
            ce.requests, "get", return_value=make_mock_response(200, json_data=full_cluster_page)
        ), contextlib.redirect_stdout(stdout_buf):
            ce.fetch_existing_clusters("fintech", config=self.cfg, page_size=1, max_pages=2)
        self.assertIn("WARNING: fetch_existing_clusters reached max_pages=2", stdout_buf.getvalue())

        stdout_posts = io.StringIO()
        with patch.object(
            ce.requests, "get", return_value=make_mock_response(200, json_data=[self.posts[0]])
        ), contextlib.redirect_stdout(stdout_posts):
            ce.fetch_raw_posts("fintech", page_size=1, max_pages=2, config=self.cfg)
        self.assertIn("WARNING: fetch_raw_posts reached max_pages=2", stdout_posts.getvalue())

        def fake_get(url, headers=None, params=None, timeout=None):
            if "problem_statements" in url:
                return make_mock_response(200, json_data=[])
            return make_mock_response(200, json_data=self.posts)

        stdout_dry = io.StringIO()
        with patch.object(ce.requests, "get", side_effect=fake_get), patch.object(
            ce.requests, "post"
        ) as mock_post, patch.object(ce, "get_config", return_value=self.cfg), contextlib.redirect_stdout(stdout_dry):
            ce.main(["--domain", "devtools", "--batch-size", "1", "--dry-run"])
        self.assertEqual(mock_post.call_count, 0)
        logs = stdout_dry.getvalue()
        self.assertIn("2 batch(es)", logs)
        self.assertIn("[DRY-RUN]", logs)


if __name__ == "__main__":
    unittest.main()
