-- LudoLive 2.0 — Phase 4 PeerJS Identity Binding, Hashed Proofs & Replay Prevention
-- Run manually in Supabase SQL Editor. Do NOT drop or recreate existing tables.
-- Note: Verify pgcrypto schema in your project if customized:
--   SELECT extnamespace::regnamespace FROM pg_extension WHERE extname = 'pgcrypto';
-- (Supabase installs pgcrypto in the `extensions` schema by default.)

CREATE TABLE IF NOT EXISTS public.peer_join_proofs (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.room_players(id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES public.active_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  peer_id text NOT NULL,
  proof_hash text NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  expires_at timestamptz NOT NULL DEFAULT (pg_catalog.now() + interval '2 minutes'),
  CONSTRAINT uq_peer_join_proofs_request UNIQUE (request_id)
);

-- If upgrading from an earlier draft that used `proof_token`, migrate column safely:
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'peer_join_proofs'
      AND column_name = 'proof_token'
  ) THEN
    ALTER TABLE public.peer_join_proofs RENAME COLUMN proof_token TO proof_hash;
  END IF;
END
$$;

ALTER TABLE public.peer_join_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.peer_join_proofs FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_peer_join_proofs_expires ON public.peer_join_proofs (expires_at);

-- 1. Guest issues a short-lived, room-scoped, peer-bound proof for their own pending OR approved request_id.
--    Stores only the SHA-256 hash of the proof token and serializes concurrent issuance via advisory lock.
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

  -- Serialize concurrent proof issuance for the same request_id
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

-- 2. Host verifies and atomically consumes the hashed peer proof for initial join or guest reconnection.
CREATE OR REPLACE FUNCTION public.verify_peer_proof(
  p_room_id uuid,
  p_request_id uuid,
  p_peer_id text,
  p_proof text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_hash text;
  v_proof_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF p_proof IS NULL OR pg_catalog.length(pg_catalog.btrim(p_proof)) < 16 OR pg_catalog.length(p_proof) > 160 THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.active_rooms ar
    WHERE ar.id = p_room_id
      AND ar.host_id = v_uid
      AND ar.expires_at > pg_catalog.now()
  ) THEN
    RAISE EXCEPTION 'Only the active room host may verify peer proofs';
  END IF;

  v_hash := pg_catalog.encode(
    extensions.digest(pg_catalog.convert_to(p_proof, 'UTF8'), 'sha256'),
    'hex'
  );

  UPDATE public.peer_join_proofs pjp
  SET consumed = true
  WHERE pjp.room_id = p_room_id
    AND pjp.request_id = p_request_id
    AND pjp.peer_id = p_peer_id
    AND pjp.proof_hash = v_hash
    AND pjp.consumed = false
    AND pjp.expires_at > pg_catalog.now()
  RETURNING pjp.id INTO v_proof_id;

  RETURN v_proof_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_peer_proof(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_peer_proof(uuid, uuid, text, text) TO authenticated;

-- 3. Scheduled cleanup function for expired/consumed proofs (integrated with 5-minute pg_cron cleanup).
CREATE OR REPLACE FUNCTION public.cleanup_expired_peer_proofs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.peer_join_proofs
  WHERE expires_at <= pg_catalog.now() OR consumed = true;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_peer_proofs() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule('cleanup-expired-peer-proofs')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-expired-peer-proofs');

    PERFORM cron.schedule(
      'cleanup-expired-peer-proofs',
      '*/5 * * * *',
      'SELECT public.cleanup_expired_peer_proofs();'
    );
  END IF;
END
$$;
