-- Phase 4C-4 Migration: Problem Statement Duplicate Reconciliation & Fingerprint Idempotency
--
-- Purpose:
--   1. Add nullable `cluster_fingerprint` column to `public.problem_statements`.
--   2. Create `public.problem_statements_archive` and `public.problem_statements_survivor_backup`
--      with restrictive service_role-only RLS and privileges.
--   3. Deterministically backfill `cluster_fingerprint` using PostgreSQL's built-in
--      `pg_catalog.sha256` (byte-for-byte parity with Python `compute_cluster_fingerprint`).
--   4. Archive the 5 approved duplicate records AND back up all original canonical survivor
--      columns before any modification.
--   5. Verify full-column parity and exact canonical_survivor_id mappings (abort on mismatch).
--   6. Merge verified absent Group 1 summary sentence and Group 3 Blaze.money context
--      preserving original survivor text verbatim (exact-substring idempotency).
--   7. Remove the 5 verified-archived duplicates, validate zero empty/NULL/duplicate rows,
--      and enforce CHECK, UNIQUE, and NOT NULL constraints idempotently.

BEGIN;

-- 1. Add nullable cluster_fingerprint column first (zero existing-row breakage)
ALTER TABLE public.problem_statements
  ADD COLUMN IF NOT EXISTS cluster_fingerprint text;

-- 2A. Create dedicated archive table matching live column definitions via LIKE
CREATE TABLE IF NOT EXISTS public.problem_statements_archive (
  archive_id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  archived_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  archive_reason text NOT NULL,
  canonical_survivor_id uuid NOT NULL,
  LIKE public.problem_statements,
  CONSTRAINT uq_problem_statements_archive_original_id UNIQUE (id)
);

ALTER TABLE public.problem_statements_archive ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.problem_statements_archive
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.problem_statements_archive
  TO service_role;

-- 2B. Create dedicated survivor backup table to preserve exact original survivor values
CREATE TABLE IF NOT EXISTS public.problem_statements_survivor_backup (
  backup_id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  backed_up_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  backup_reason text NOT NULL,
  LIKE public.problem_statements,
  CONSTRAINT uq_problem_statements_survivor_backup_original_id UNIQUE (id)
);

ALTER TABLE public.problem_statements_survivor_backup ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.problem_statements_survivor_backup
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.problem_statements_survivor_backup
  TO service_role;

-- 3. Backfill deterministic SHA-256 cluster_fingerprint for all existing rows
WITH computed AS (
  SELECT
    ps.id,
    pg_catalog.encode(
      pg_catalog.sha256(
        pg_catalog.convert_to(
          pg_catalog.lower(pg_catalog.btrim(COALESCE(ps.domain, ''))) || ':' ||
          COALESCE(
            (
              SELECT pg_catalog.string_agg(s.val, ',' ORDER BY s.val COLLATE "C")
              FROM (
                SELECT DISTINCT
                  CASE
                    WHEN pg_catalog.btrim(raw_sid::text) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      THEN pg_catalog.lower(pg_catalog.btrim(raw_sid::text))
                    ELSE pg_catalog.btrim(raw_sid::text)
                  END AS val
                FROM unnest(COALESCE(ps.source_post_ids::text[], ARRAY[]::text[])) AS raw_sid
                WHERE raw_sid IS NOT NULL
                  AND pg_catalog.btrim(raw_sid::text) <> ''
              ) AS s
            ),
            ''
          ),
          'UTF8'
        )
      ),
      'hex'
    ) AS fp
  FROM public.problem_statements AS ps
)
UPDATE public.problem_statements AS ps
SET cluster_fingerprint = computed.fp
FROM computed
WHERE ps.id = computed.id
  AND ps.cluster_fingerprint IS DISTINCT FROM computed.fp;

-- 4A. Archive the 5 approved duplicate rows before removing them from problem_statements
WITH approved_duplicates (dup_id, survivor_id, reason) AS (
  VALUES
    (
      '8c57b4b1-fc74-4a84-9cab-c379f214cf3e'::uuid,
      '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid,
      'Phase 4C-4 Group 1 duplicate (unscored 12:46 batch; superseded by 575a6d7d-1350-4cc5-b12a-f3c24c57452c)'
    ),
    (
      '016fb02a-55d6-4ccd-a02e-5ed202facf31'::uuid,
      '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid,
      'Phase 4C-4 Group 1 duplicate (terser 18:40 batch; superseded by 575a6d7d-1350-4cc5-b12a-f3c24c57452c)'
    ),
    (
      '43ed9a24-629c-446e-b0c3-6f3399ac0871'::uuid,
      'c2abbe4f-7201-4fa2-8222-3bc91611875f'::uuid,
      'Phase 4C-4 Group 2 duplicate (unscored 12:46 batch; superseded by c2abbe4f-7201-4fa2-8222-3bc91611875f)'
    ),
    (
      '81dd6a25-d8c3-45c8-8cac-a2a503a8efb7'::uuid,
      'c2abbe4f-7201-4fa2-8222-3bc91611875f'::uuid,
      'Phase 4C-4 Group 2 duplicate (prompt-index leak "Pool (post 53)."; superseded by c2abbe4f-7201-4fa2-8222-3bc91611875f)'
    ),
    (
      '6db81fe3-645c-429f-8270-89a9ed8b073f'::uuid,
      '650103ff-e2f8-414c-9570-2b905c86ab95'::uuid,
      'Phase 4C-4 Group 3 duplicate (unscored 12:46 batch; superseded by 650103ff-e2f8-414c-9570-2b905c86ab95)'
    )
)
INSERT INTO public.problem_statements_archive (
  archive_reason, canonical_survivor_id, id, domain, title, summary, gap,
  existing_solutions, affected_users, scope_estimate, itch_score, confidence,
  source_post_ids, created_at, cluster_fingerprint
)
SELECT
  ad.reason, ad.survivor_id, ps.id, ps.domain, ps.title, ps.summary, ps.gap,
  ps.existing_solutions, ps.affected_users, ps.scope_estimate, ps.itch_score,
  ps.confidence, ps.source_post_ids, ps.created_at, ps.cluster_fingerprint
FROM approved_duplicates AS ad
JOIN public.problem_statements AS ps
  ON ps.id = ad.dup_id
ON CONFLICT (id) DO NOTHING;

-- 4B. Back up exact pre-merge canonical survivor records before any modification
WITH approved_survivors (survivor_id, reason) AS (
  VALUES
    (
      '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid,
      'Phase 4C-4 Group 1 canonical survivor pre-merge snapshot'
    ),
    (
      'c2abbe4f-7201-4fa2-8222-3bc91611875f'::uuid,
      'Phase 4C-4 Group 2 canonical survivor pre-merge snapshot'
    ),
    (
      '650103ff-e2f8-414c-9570-2b905c86ab95'::uuid,
      'Phase 4C-4 Group 3 canonical survivor pre-merge snapshot'
    )
)
INSERT INTO public.problem_statements_survivor_backup (
  backup_reason, id, domain, title, summary, gap, existing_solutions,
  affected_users, scope_estimate, itch_score, confidence, source_post_ids,
  created_at, cluster_fingerprint
)
SELECT
  sv.reason, ps.id, ps.domain, ps.title, ps.summary, ps.gap, ps.existing_solutions,
  ps.affected_users, ps.scope_estimate, ps.itch_score, ps.confidence, ps.source_post_ids,
  ps.created_at, ps.cluster_fingerprint
FROM approved_survivors AS sv
JOIN public.problem_statements AS ps
  ON ps.id = sv.survivor_id
ON CONFLICT (id) DO NOTHING;

-- 5. Verify FULL-COLUMN archive parity, survivor backup parity, and exact survivor mapping BEFORE any merge/delete
DO $$
DECLARE
  v_archived_count integer;
  v_matched_mapping_count integer;
  v_survivor_count integer;
  v_backup_count integer;
  v_active_dup_count integer;
  v_mismatch_count integer;
  v_backup_mismatch_count integer;
BEGIN
  SELECT count(*) INTO v_archived_count
  FROM public.problem_statements_archive
  WHERE id IN (
    '8c57b4b1-fc74-4a84-9cab-c379f214cf3e'::uuid,
    '016fb02a-55d6-4ccd-a02e-5ed202facf31'::uuid,
    '43ed9a24-629c-446e-b0c3-6f3399ac0871'::uuid,
    '81dd6a25-d8c3-45c8-8cac-a2a503a8efb7'::uuid,
    '6db81fe3-645c-429f-8270-89a9ed8b073f'::uuid
  );

  IF v_archived_count <> 5 THEN
    RAISE EXCEPTION 'Archive verification failed: expected 5 archived duplicate rows, found %', v_archived_count;
  END IF;

  -- Reject conflicting duplicate archive entries whose canonical_survivor_id does not match
  WITH expected_mapping (dup_id, expected_survivor_id) AS (
    VALUES
      ('8c57b4b1-fc74-4a84-9cab-c379f214cf3e'::uuid, '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid),
      ('016fb02a-55d6-4ccd-a02e-5ed202facf31'::uuid, '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid),
      ('43ed9a24-629c-446e-b0c3-6f3399ac0871'::uuid, 'c2abbe4f-7201-4fa2-8222-3bc91611875f'::uuid),
      ('81dd6a25-d8c3-45c8-8cac-a2a503a8efb7'::uuid, 'c2abbe4f-7201-4fa2-8222-3bc91611875f'::uuid),
      ('6db81fe3-645c-429f-8270-89a9ed8b073f'::uuid, '650103ff-e2f8-414c-9570-2b905c86ab95'::uuid)
  )
  SELECT count(*) INTO v_matched_mapping_count
  FROM expected_mapping AS em
  JOIN public.problem_statements_archive AS ar
    ON ar.id = em.dup_id
   AND ar.canonical_survivor_id = em.expected_survivor_id;

  IF v_matched_mapping_count <> 5 THEN
    RAISE EXCEPTION 'Archive survivor-mapping check failed: expected 5 exact mappings, found %', v_matched_mapping_count;
  END IF;

  SELECT count(*) INTO v_survivor_count
  FROM public.problem_statements
  WHERE id IN (
    '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid,
    'c2abbe4f-7201-4fa2-8222-3bc91611875f'::uuid,
    '650103ff-e2f8-414c-9570-2b905c86ab95'::uuid
  );

  IF v_survivor_count <> 3 THEN
    RAISE EXCEPTION 'Canonical survivor verification failed: expected 3 survivors, found %', v_survivor_count;
  END IF;

  SELECT count(*) INTO v_backup_count
  FROM public.problem_statements_survivor_backup
  WHERE id IN (
    '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid,
    'c2abbe4f-7201-4fa2-8222-3bc91611875f'::uuid,
    '650103ff-e2f8-414c-9570-2b905c86ab95'::uuid
  );

  IF v_backup_count <> 3 THEN
    RAISE EXCEPTION 'Survivor backup verification failed: expected 3 backup rows, found %', v_backup_count;
  END IF;

  -- Full-column parity check for any duplicate rows still present in problem_statements
  SELECT count(*) INTO v_mismatch_count
  FROM public.problem_statements AS ps
  JOIN public.problem_statements_archive AS ar ON ar.id = ps.id
  WHERE ps.domain IS DISTINCT FROM ar.domain
     OR ps.title IS DISTINCT FROM ar.title
     OR ps.summary IS DISTINCT FROM ar.summary
     OR ps.gap IS DISTINCT FROM ar.gap
     OR ps.existing_solutions IS DISTINCT FROM ar.existing_solutions
     OR ps.affected_users IS DISTINCT FROM ar.affected_users
     OR ps.scope_estimate IS DISTINCT FROM ar.scope_estimate
     OR ps.itch_score IS DISTINCT FROM ar.itch_score
     OR ps.confidence IS DISTINCT FROM ar.confidence
     OR ps.source_post_ids IS DISTINCT FROM ar.source_post_ids
     OR ps.created_at IS DISTINCT FROM ar.created_at
     OR ps.cluster_fingerprint IS DISTINCT FROM ar.cluster_fingerprint;

  IF v_mismatch_count <> 0 THEN
    RAISE EXCEPTION 'Full-column archive parity check failed for % row(s)', v_mismatch_count;
  END IF;

  -- Before initial reconciliation deletes duplicates, survivor backup must match ps 100%
  SELECT count(*) INTO v_active_dup_count
  FROM public.problem_statements
  WHERE id IN (
    '8c57b4b1-fc74-4a84-9cab-c379f214cf3e'::uuid,
    '016fb02a-55d6-4ccd-a02e-5ed202facf31'::uuid,
    '43ed9a24-629c-446e-b0c3-6f3399ac0871'::uuid,
    '81dd6a25-d8c3-45c8-8cac-a2a503a8efb7'::uuid,
    '6db81fe3-645c-429f-8270-89a9ed8b073f'::uuid
  );

  IF v_active_dup_count > 0 THEN
    SELECT count(*) INTO v_backup_mismatch_count
    FROM public.problem_statements AS ps
    JOIN public.problem_statements_survivor_backup AS sb ON sb.id = ps.id
    WHERE ps.domain IS DISTINCT FROM sb.domain
       OR ps.title IS DISTINCT FROM sb.title
       OR ps.summary IS DISTINCT FROM sb.summary
       OR ps.gap IS DISTINCT FROM sb.gap
       OR ps.existing_solutions IS DISTINCT FROM sb.existing_solutions
       OR ps.affected_users IS DISTINCT FROM sb.affected_users
       OR ps.scope_estimate IS DISTINCT FROM sb.scope_estimate
       OR ps.itch_score IS DISTINCT FROM sb.itch_score
       OR ps.confidence IS DISTINCT FROM sb.confidence
       OR ps.source_post_ids IS DISTINCT FROM sb.source_post_ids
       OR ps.created_at IS DISTINCT FROM sb.created_at
       OR ps.cluster_fingerprint IS DISTINCT FROM sb.cluster_fingerprint;

    IF v_backup_mismatch_count <> 0 THEN
      RAISE EXCEPTION 'Pre-merge survivor backup parity check failed for % row(s)', v_backup_mismatch_count;
    END IF;
  END IF;
END;
$$;

-- 6. Apply explicitly approved non-destructive field merges onto canonical survivors
-- Group 1 survivor (575a6d7d): extract exact sentence from archived record 8c57b4b1,
-- abort if missing, check whether that exact sentence is already in ps.summary, and
-- append only if absent while preserving the original summary verbatim.
DO $$
DECLARE
  v_surv_summary text;
  v_arch_summary text;
  v_extracted text;
  v_extracted_clean text;
BEGIN
  SELECT ps.summary INTO v_surv_summary
  FROM public.problem_statements AS ps
  WHERE ps.id = '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid;

  SELECT ar.summary INTO v_arch_summary
  FROM public.problem_statements_archive AS ar
  WHERE ar.id = '8c57b4b1-fc74-4a84-9cab-c379f214cf3e'::uuid;

  IF v_arch_summary IS NULL OR pg_catalog.btrim(v_arch_summary) = '' THEN
    RAISE EXCEPTION 'Group 1 archived record 8c57b4b1 summary is missing';
  END IF;

  v_extracted := SUBSTRING(v_arch_summary FROM 'Users may be unaware[^.]*\.');
  v_extracted_clean := pg_catalog.btrim(v_extracted);

  IF v_extracted_clean IS NULL OR v_extracted_clean = '' THEN
    RAISE EXCEPTION 'Group 1 expected summary sentence could not be extracted from archived record 8c57b4b1';
  END IF;

  IF v_surv_summary IS NULL OR pg_catalog.btrim(v_surv_summary) = '' THEN
    RAISE EXCEPTION 'Group 1 canonical survivor 575a6d7d summary is missing';
  END IF;

  -- Exact sentence presence check (never broad keywords)
  IF pg_catalog.strpos(v_surv_summary, v_extracted_clean) = 0 THEN
    UPDATE public.problem_statements
    SET summary =
      CASE
        WHEN v_surv_summary ~ '\s$' THEN v_surv_summary || v_extracted_clean
        ELSE v_surv_summary || ' ' || v_extracted_clean
      END
    WHERE id = '575a6d7d-1350-4cc5-b12a-f3c24c57452c'::uuid
      AND summary IS NOT DISTINCT FROM v_surv_summary
      AND pg_catalog.strpos(COALESCE(summary, ''), v_extracted_clean) = 0;
  END IF;
END;
$$;

-- Group 2 survivor (c2abbe4f): intentionally unmodified (excludes "Pool (post 53)." artifact)

-- Group 3 survivor (650103ff): preserve exact survivor existing_solutions before merging
-- exact Blaze.money note from archived record 6db81fe3; abort if archived note is absent.
DO $$
DECLARE
  v_surv_solutions text;
  v_arch_solutions text;
  v_blaze_note text;
BEGIN
  SELECT ps.existing_solutions INTO v_surv_solutions
  FROM public.problem_statements AS ps
  WHERE ps.id = '650103ff-e2f8-414c-9570-2b905c86ab95'::uuid;

  SELECT ar.existing_solutions INTO v_arch_solutions
  FROM public.problem_statements_archive AS ar
  WHERE ar.id = '6db81fe3-645c-429f-8270-89a9ed8b073f'::uuid;

  IF v_arch_solutions IS NULL OR pg_catalog.strpos(pg_catalog.lower(v_arch_solutions), 'blaze.money') = 0 THEN
    RAISE EXCEPTION 'Group 3 expected Blaze.money context missing from archived record 6db81fe3';
  END IF;

  v_blaze_note := pg_catalog.btrim(pg_catalog.regexp_replace(v_arch_solutions, '\.\s*$', ''));

  IF v_blaze_note IS NULL OR v_blaze_note = '' THEN
    RAISE EXCEPTION 'Group 3 extracted Blaze.money context is unexpectedly empty';
  END IF;

  IF pg_catalog.strpos(pg_catalog.lower(COALESCE(v_surv_solutions, '')), pg_catalog.lower(v_blaze_note)) = 0
     AND pg_catalog.strpos(pg_catalog.lower(COALESCE(v_surv_solutions, '')), 'blaze.money') = 0 THEN
    UPDATE public.problem_statements
    SET existing_solutions =
      CASE
        WHEN v_surv_solutions IS NULL
          OR pg_catalog.btrim(v_surv_solutions) = ''
          OR pg_catalog.lower(pg_catalog.btrim(v_surv_solutions)) = 'unknown'
        THEN v_blaze_note
        ELSE v_surv_solutions || '; ' || v_blaze_note
      END
    WHERE id = '650103ff-e2f8-414c-9570-2b905c86ab95'::uuid
      AND existing_solutions IS NOT DISTINCT FROM v_surv_solutions;
  END IF;
END;
$$;

-- 7. Remove verified-archived duplicate rows from active problem_statements
DELETE FROM public.problem_statements
WHERE id IN (
  '8c57b4b1-fc74-4a84-9cab-c379f214cf3e'::uuid,
  '016fb02a-55d6-4ccd-a02e-5ed202facf31'::uuid,
  '43ed9a24-629c-446e-b0c3-6f3399ac0871'::uuid,
  '81dd6a25-d8c3-45c8-8cac-a2a503a8efb7'::uuid,
  '6db81fe3-645c-429f-8270-89a9ed8b073f'::uuid
);

-- 8. Verify non-empty source_post_ids, zero NULL fingerprints, and zero active duplicates
DO $$
DECLARE
  v_empty_sources integer;
  v_null_fps integer;
  v_dup_groups integer;
BEGIN
  SELECT count(*) INTO v_empty_sources
  FROM public.problem_statements
  WHERE source_post_ids IS NULL
     OR COALESCE(pg_catalog.array_length(source_post_ids, 1), 0) = 0;

  IF v_empty_sources <> 0 THEN
    RAISE EXCEPTION 'Cannot enforce non-empty sources check: % row(s) have NULL/empty source_post_ids', v_empty_sources;
  END IF;

  SELECT count(*) INTO v_null_fps
  FROM public.problem_statements
  WHERE cluster_fingerprint IS NULL OR pg_catalog.btrim(cluster_fingerprint) = '';

  IF v_null_fps <> 0 THEN
    RAISE EXCEPTION 'Cannot enforce constraint: % row(s) have NULL/empty cluster_fingerprint', v_null_fps;
  END IF;

  SELECT count(*) INTO v_dup_groups
  FROM (
    SELECT cluster_fingerprint
    FROM public.problem_statements
    GROUP BY cluster_fingerprint
    HAVING count(*) > 1
  ) AS dups;

  IF v_dup_groups <> 0 THEN
    RAISE EXCEPTION 'Cannot enforce UNIQUE constraint: % duplicate cluster_fingerprint group(s) remain', v_dup_groups;
  END IF;
END;
$$;

-- 9. Enforce non-empty sources, UNIQUE, and NOT NULL constraints idempotently
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS c
    JOIN pg_catalog.pg_class AS t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'problem_statements'
      AND c.conname = 'chk_problem_statements_non_empty_sources'
  ) THEN
    ALTER TABLE public.problem_statements
      ADD CONSTRAINT chk_problem_statements_non_empty_sources
      CHECK (source_post_ids IS NOT NULL AND COALESCE(pg_catalog.array_length(source_post_ids, 1), 0) > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS c
    JOIN pg_catalog.pg_class AS t ON t.oid = c.conrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'problem_statements'
      AND c.conname = 'uq_problem_statements_cluster_fingerprint'
  ) THEN
    ALTER TABLE public.problem_statements
      ADD CONSTRAINT uq_problem_statements_cluster_fingerprint UNIQUE (cluster_fingerprint);
  END IF;
END;
$$;

ALTER TABLE public.problem_statements
  ALTER COLUMN cluster_fingerprint SET NOT NULL;

COMMIT;

-- ============================================================================
-- EXACT ROLLBACK PROCEDURE (Controlled transaction restoration via backup/archive)
-- Inspect carefully before executing in a controlled transaction. Do NOT run unprompted.
-- ============================================================================
-- ROLLBACK_SQL_BEGIN
-- BEGIN;
--
-- -- 1. Remove newly added constraints and NOT NULL requirement
-- ALTER TABLE public.problem_statements ALTER COLUMN cluster_fingerprint DROP NOT NULL;
-- ALTER TABLE public.problem_statements DROP CONSTRAINT IF EXISTS uq_problem_statements_cluster_fingerprint;
-- ALTER TABLE public.problem_statements DROP CONSTRAINT IF EXISTS chk_problem_statements_non_empty_sources;
--
-- -- 2. Restore exact original canonical survivor columns from problem_statements_survivor_backup
-- UPDATE public.problem_statements AS ps
-- SET
--   domain = sb.domain,
--   title = sb.title,
--   summary = sb.summary,
--   gap = sb.gap,
--   existing_solutions = sb.existing_solutions,
--   affected_users = sb.affected_users,
--   scope_estimate = sb.scope_estimate,
--   itch_score = sb.itch_score,
--   confidence = sb.confidence,
--   source_post_ids = sb.source_post_ids,
--   created_at = sb.created_at,
--   cluster_fingerprint = sb.cluster_fingerprint
-- FROM public.problem_statements_survivor_backup AS sb
-- WHERE ps.id = sb.id;
--
-- -- 3. Restore all 5 archived duplicate records with original UUIDs and exact original values
-- INSERT INTO public.problem_statements (
--   id, domain, title, summary, gap, existing_solutions, affected_users,
--   scope_estimate, itch_score, confidence, source_post_ids, created_at, cluster_fingerprint
-- )
-- SELECT
--   id, domain, title, summary, gap, existing_solutions, affected_users,
--   scope_estimate, itch_score, confidence, source_post_ids, created_at, cluster_fingerprint
-- FROM public.problem_statements_archive
-- ON CONFLICT (id) DO NOTHING;
--
-- -- 4. Verify all 8 original records match saved backup/archive snapshots and active count = 12
-- DO $$
-- DECLARE
--   v_restored_dup_count integer;
--   v_dup_parity_mismatch integer;
--   v_restored_surv_count integer;
--   v_surv_parity_mismatch integer;
--   v_total_active_count integer;
-- BEGIN
--   SELECT count(*) INTO v_restored_dup_count
--   FROM public.problem_statements AS ps
--   JOIN public.problem_statements_archive AS ar ON ar.id = ps.id;
--
--   IF v_restored_dup_count <> 5 THEN
--     RAISE EXCEPTION 'Rollback failed: expected 5 restored archived rows, found %', v_restored_dup_count;
--   END IF;
--
--   SELECT count(*) INTO v_dup_parity_mismatch
--   FROM public.problem_statements AS ps
--   JOIN public.problem_statements_archive AS ar ON ar.id = ps.id
--   WHERE ps.domain IS DISTINCT FROM ar.domain
--      OR ps.title IS DISTINCT FROM ar.title
--      OR ps.summary IS DISTINCT FROM ar.summary
--      OR ps.gap IS DISTINCT FROM ar.gap
--      OR ps.existing_solutions IS DISTINCT FROM ar.existing_solutions
--      OR ps.affected_users IS DISTINCT FROM ar.affected_users
--      OR ps.scope_estimate IS DISTINCT FROM ar.scope_estimate
--      OR ps.itch_score IS DISTINCT FROM ar.itch_score
--      OR ps.confidence IS DISTINCT FROM ar.confidence
--      OR ps.source_post_ids IS DISTINCT FROM ar.source_post_ids
--      OR ps.created_at IS DISTINCT FROM ar.created_at
--      OR ps.cluster_fingerprint IS DISTINCT FROM ar.cluster_fingerprint;
--
--   IF v_dup_parity_mismatch <> 0 THEN
--     RAISE EXCEPTION 'Rollback failed: % archived row(s) failed full-column parity; retaining backup/archive tables', v_dup_parity_mismatch;
--   END IF;
--
--   SELECT count(*) INTO v_restored_surv_count
--   FROM public.problem_statements AS ps
--   JOIN public.problem_statements_survivor_backup AS sb ON sb.id = ps.id;
--
--   IF v_restored_surv_count <> 3 THEN
--     RAISE EXCEPTION 'Rollback failed: expected 3 restored survivor rows, found %', v_restored_surv_count;
--   END IF;
--
--   SELECT count(*) INTO v_surv_parity_mismatch
--   FROM public.problem_statements AS ps
--   JOIN public.problem_statements_survivor_backup AS sb ON sb.id = ps.id
--   WHERE ps.domain IS DISTINCT FROM sb.domain
--      OR ps.title IS DISTINCT FROM sb.title
--      OR ps.summary IS DISTINCT FROM sb.summary
--      OR ps.gap IS DISTINCT FROM sb.gap
--      OR ps.existing_solutions IS DISTINCT FROM sb.existing_solutions
--      OR ps.affected_users IS DISTINCT FROM sb.affected_users
--      OR ps.scope_estimate IS DISTINCT FROM sb.scope_estimate
--      OR ps.itch_score IS DISTINCT FROM sb.itch_score
--      OR ps.confidence IS DISTINCT FROM sb.confidence
--      OR ps.source_post_ids IS DISTINCT FROM sb.source_post_ids
--      OR ps.created_at IS DISTINCT FROM sb.created_at
--      OR ps.cluster_fingerprint IS DISTINCT FROM sb.cluster_fingerprint;
--
--   IF v_surv_parity_mismatch <> 0 THEN
--     RAISE EXCEPTION 'Rollback failed: % survivor row(s) failed full-column parity; retaining backup/archive tables', v_surv_parity_mismatch;
--   END IF;
--
--   SELECT count(*) INTO v_total_active_count
--   FROM public.problem_statements;
--
--   IF v_total_active_count <> 12 THEN
--     RAISE EXCEPTION 'Rollback failed: expected total active row count 12, found %; retaining backup/archive tables', v_total_active_count;
--   END IF;
-- END;
-- $$;
--
-- -- 5. Drop migration column and backup/archive tables ONLY after all verifications pass
-- ALTER TABLE public.problem_statements DROP COLUMN IF EXISTS cluster_fingerprint;
-- DROP TABLE IF EXISTS public.problem_statements_archive;
-- DROP TABLE IF EXISTS public.problem_statements_survivor_backup;
--
-- COMMIT;
-- ROLLBACK_SQL_END
