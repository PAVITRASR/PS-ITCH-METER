-- Phase 1 Migration: Enable Row-Level Security and Least-Privilege Grants
-- Target access model:
--   - Public (anon, authenticated): read-only SELECT on raw_posts and problem_statements.
--   - Server-side ingestion (service_role): SELECT, INSERT, UPDATE, DELETE via explicit grants
--     combined with Supabase's built-in BYPASSRLS role attribute.
--
-- Safety guarantees:
--   - Preserves existing tables, records, primary keys (id), and raw_posts.raw_id UNIQUE constraint.
--   - Does NOT drop or recreate tables.
--   - Does NOT use broad GRANT ALL statements.
--   - Does NOT use FORCE ROW LEVEL SECURITY, so service_role (BYPASSRLS) is not blocked.
--   - Pairs RLS policies with explicit SQL REVOKE/GRANT statements (RLS alone does not revoke
--     table-level privileges).

BEGIN;

-- 1. Enable Row-Level Security on existing tables
ALTER TABLE public.raw_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.problem_statements ENABLE ROW LEVEL SECURITY;

-- 2. Revoke all table-level privileges from PUBLIC, anon, and authenticated before re-granting SELECT
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.raw_posts
  FROM PUBLIC, anon, authenticated;

REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.problem_statements
  FROM PUBLIC, anon, authenticated;

-- 3. Grant read-only SELECT privilege to anon and authenticated roles
GRANT SELECT ON TABLE public.raw_posts TO anon, authenticated;
GRANT SELECT ON TABLE public.problem_statements TO anon, authenticated;

-- 4. Preserve explicit DML privileges for server-side service_role (no broad GRANT ALL)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.raw_posts TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.problem_statements TO service_role;

-- 5. Create public read-only SELECT RLS policies for anon and authenticated
--    (No INSERT/UPDATE/DELETE policies are created for anon/authenticated, so writes are denied.)
DROP POLICY IF EXISTS "public_read_raw_posts" ON public.raw_posts;
CREATE POLICY "public_read_raw_posts"
  ON public.raw_posts
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "public_read_problem_statements" ON public.problem_statements;
CREATE POLICY "public_read_problem_statements"
  ON public.problem_statements
  FOR SELECT
  TO anon, authenticated
  USING (true);

COMMIT;
