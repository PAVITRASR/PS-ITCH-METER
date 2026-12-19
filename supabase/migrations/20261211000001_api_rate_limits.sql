-- Migration: Shared PostgreSQL-backed API Rate Limiting
-- Creates public.api_rate_limits and an atomic public.consume_rate_limit RPC.
--
-- Security & Concurrency Guarantees:
--   1. Atomic single-statement INSERT ... ON CONFLICT (bucket_key) DO UPDATE prevents
--      read-then-write races under concurrent serverless invocations.
--   2. RLS is enabled on public.api_rate_limits with NO policies for anon or authenticated,
--      and all table/function privileges are explicitly revoked from PUBLIC, anon, and authenticated.
--   3. SECURITY DEFINER uses SET search_path = '' and fully qualified object names to prevent
--      search_path hijacking; EXECUTE is restricted strictly to service_role.

BEGIN;

CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  bucket_key text PRIMARY KEY,
  request_count integer NOT NULL CHECK (request_count >= 0),
  window_start timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_updated_at
  ON public.api_rate_limits (updated_at);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.api_rate_limits
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.api_rate_limits
  TO service_role;

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_bucket_key text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS TABLE (
  allowed boolean,
  current_count integer,
  remaining integer,
  retry_after_seconds integer,
  reset_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_window interval;
  v_count integer;
  v_window_start timestamptz;
  v_reset_at timestamptz;
  v_allowed boolean;
  v_remaining integer;
  v_retry_after integer;
BEGIN
  IF p_bucket_key IS NULL OR pg_catalog.length(pg_catalog.btrim(p_bucket_key)) = 0 THEN
    RAISE EXCEPTION 'p_bucket_key must be a non-empty string';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 1000000';
  END IF;

  IF p_window_seconds IS NULL OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'p_window_seconds must be >= 1';
  END IF;

  v_window := pg_catalog.make_interval(secs => p_window_seconds);

  INSERT INTO public.api_rate_limits AS rl (
    bucket_key,
    request_count,
    window_start,
    updated_at
  )
  VALUES (
    p_bucket_key,
    1,
    v_now,
    v_now
  )
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    request_count = CASE
      WHEN rl.window_start + v_window <= v_now THEN 1
      ELSE LEAST(rl.request_count + 1, p_limit + 1)
    END,
    window_start = CASE
      WHEN rl.window_start + v_window <= v_now THEN v_now
      ELSE rl.window_start
    END,
    updated_at = v_now
  RETURNING rl.request_count, rl.window_start
  INTO v_count, v_window_start;

  v_reset_at := v_window_start + v_window;
  v_allowed := v_count <= p_limit;
  v_remaining := GREATEST(0, p_limit - v_count);
  v_retry_after := CASE
    WHEN v_allowed THEN 0
    ELSE GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (v_reset_at - v_now)))::integer
    )
  END;

  -- Opportunistic bounded cleanup of stale expired buckets (> 1 day old)
  IF pg_catalog.random() < 0.02 THEN
    WITH stale AS MATERIALIZED (
      SELECT rl_old.bucket_key
      FROM public.api_rate_limits AS rl_old
      WHERE rl_old.updated_at < v_now - interval '1 day'
      ORDER BY rl_old.updated_at ASC
      LIMIT 500
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.api_rate_limits AS rl_del
    USING stale
    WHERE rl_del.bucket_key = stale.bucket_key;
  END IF;

  RETURN QUERY SELECT v_allowed, v_count, v_remaining, v_retry_after, v_reset_at;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, integer)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer)
  TO service_role;

COMMIT;
