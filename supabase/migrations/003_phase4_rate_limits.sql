-- LudoLive 2.0 — Phase 4 Enforceable Server-Side Rate Limiting
-- Run manually in Supabase SQL Editor. Do NOT drop or recreate existing tables.
-- Preserves existing create_room, request_join, and issue_peer_proof signatures.
--
-- IMPORTANT LIMITATION (Transactional Rate Limits):
-- Because enforce_user_rate_limit() runs inside the caller's PostgreSQL transaction,
-- if create_room, request_join, issue_peer_proof, or issue_host_proof subsequently raises
-- an exception and rolls back (e.g., invalid/non-existent 6-digit room code, duplicate
-- room code collision, or unauthorized access), the rpc_rate_limits increment is ALSO
-- rolled back. Brute-force attempts against invalid room codes must therefore also be
-- mitigated by Supabase Auth / API gateway IP rate limits and mandatory host approval.

CREATE TABLE IF NOT EXISTS public.rpc_rate_limits (
  user_id uuid NOT NULL,
  action_name text NOT NULL,
  window_started_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  hit_count integer NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, action_name)
);

ALTER TABLE public.rpc_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rpc_rate_limits FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_rpc_rate_limits_window ON public.rpc_rate_limits (window_started_at);

-- 1. Atomic, concurrency-safe per-user rate limit helper (not directly callable by clients).
CREATE OR REPLACE FUNCTION public.enforce_user_rate_limit(
  p_action text,
  p_window_seconds integer,
  p_max_hits integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := pg_catalog.now();
  v_row record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  INSERT INTO public.rpc_rate_limits (user_id, action_name, window_started_at, hit_count)
  VALUES (v_uid, p_action, v_now, 1)
  ON CONFLICT (user_id, action_name) DO UPDATE
  SET hit_count = CASE
        WHEN public.rpc_rate_limits.window_started_at + pg_catalog.make_interval(secs => p_window_seconds) <= v_now
          THEN 1
        ELSE public.rpc_rate_limits.hit_count + 1
      END,
      window_started_at = CASE
        WHEN public.rpc_rate_limits.window_started_at + pg_catalog.make_interval(secs => p_window_seconds) <= v_now
          THEN v_now
        ELSE public.rpc_rate_limits.window_started_at
      END
  RETURNING hit_count INTO v_row;

  IF v_row.hit_count > p_max_hits THEN
    RAISE EXCEPTION 'Rate limit exceeded for %; please wait a moment and retry.', p_action
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_user_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;

-- 2. Enforce on create_room via BEFORE INSERT trigger on active_rooms (max 3 rooms / 10s per user, allows collision retries).
CREATE OR REPLACE FUNCTION public.trg_fn_rate_limit_create_room()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    PERFORM public.enforce_user_rate_limit('create_room', 10, 3);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_rate_limit_create_room() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rate_limit_create_room ON public.active_rooms;
CREATE TRIGGER trg_rate_limit_create_room
  BEFORE INSERT ON public.active_rooms
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_rate_limit_create_room();

-- 3. Enforce on request_join via BEFORE INSERT trigger on room_players (max 5 joins / 10s per user).
CREATE OR REPLACE FUNCTION public.trg_fn_rate_limit_request_join()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NEW.approval_status = 'pending' THEN
    PERFORM public.enforce_user_rate_limit('request_join', 10, 5);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_fn_rate_limit_request_join() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rate_limit_request_join ON public.room_players;
CREATE TRIGGER trg_rate_limit_request_join
  BEFORE INSERT ON public.room_players
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_rate_limit_request_join();

-- 4. Enforce directly inside issue_peer_proof (max 6 proofs / 10s per user, preserves signature).
CREATE OR REPLACE FUNCTION public.issue_peer_proof(p_request_id uuid, p_peer_id text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_req record;
  v_token text;
  v_hash text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF p_peer_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_peer_id)) < 4 OR pg_catalog.length(p_peer_id) > 120 THEN
    RAISE EXCEPTION 'Invalid peer_id';
  END IF;

  PERFORM public.enforce_user_rate_limit('issue_peer_proof', 10, 6);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_request_id::text));

  SELECT rp.id, rp.room_id, rp.user_id, rp.approval_status
  INTO v_req
  FROM public.room_players rp
  JOIN public.active_rooms ar ON ar.id = rp.room_id
  WHERE rp.id = p_request_id
    AND rp.user_id = v_uid
    AND rp.approval_status IN ('pending', 'approved')
    AND ar.expires_at > pg_catalog.now()
  FOR UPDATE OF rp;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active pending or approved join request not found for authenticated user';
  END IF;

  v_token := pg_catalog.encode(extensions.gen_random_bytes(24), 'hex');
  v_hash := pg_catalog.encode(
    extensions.digest(pg_catalog.convert_to(v_token, 'UTF8'), 'sha256'),
    'hex'
  );

  INSERT INTO public.peer_join_proofs (
    request_id,
    room_id,
    user_id,
    peer_id,
    proof_hash,
    consumed,
    created_at,
    expires_at
  )
  VALUES (
    p_request_id,
    v_req.room_id,
    v_uid,
    p_peer_id,
    v_hash,
    false,
    pg_catalog.now(),
    pg_catalog.now() + interval '2 minutes'
  )
  ON CONFLICT (request_id) DO UPDATE
  SET room_id = EXCLUDED.room_id,
      user_id = EXCLUDED.user_id,
      peer_id = EXCLUDED.peer_id,
      proof_hash = EXCLUDED.proof_hash,
      consumed = false,
      created_at = pg_catalog.now(),
      expires_at = EXCLUDED.expires_at;

  RETURN v_token;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_peer_proof(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_peer_proof(uuid, text) TO authenticated;

-- 5. Scheduled cleanup of expired rate-limit records (prevents permanent user data storage).
CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.rpc_rate_limits
  WHERE window_started_at < pg_catalog.now() - interval '15 minutes';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_rate_limits() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule('cleanup-expired-rate-limits')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-expired-rate-limits');

    PERFORM cron.schedule(
      'cleanup-expired-rate-limits',
      '*/10 * * * *',
      'SELECT public.cleanup_expired_rate_limits();'
    );
  END IF;
END
$$;
