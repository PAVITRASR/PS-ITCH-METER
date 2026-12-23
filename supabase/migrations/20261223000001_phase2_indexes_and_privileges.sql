-- Phase 2 Hardening Migration: Query Indexes and Least-Privilege ACL Cleanup
--
-- 1. Add composite index matching fetch_raw_posts filter + sort (domain, points DESC, id ASC).
-- 2. Add composite index matching fetch_existing_clusters filter + sort (domain, created_at ASC, id ASC).
-- 3. Explicitly revoke PostgreSQL 17 MAINTAIN privilege from PUBLIC, anon, and authenticated.

BEGIN;

CREATE INDEX IF NOT EXISTS idx_raw_posts_domain_points_id
  ON public.raw_posts (domain, points DESC, id ASC);

CREATE INDEX IF NOT EXISTS idx_problem_statements_domain_created
  ON public.problem_statements (domain, created_at ASC, id ASC);

REVOKE MAINTAIN ON TABLE public.raw_posts, public.problem_statements
  FROM PUBLIC, anon, authenticated;

COMMIT;
