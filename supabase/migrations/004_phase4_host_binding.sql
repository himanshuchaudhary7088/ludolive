-- LudoLive 2.0 — Phase 4 Guest-Specific, Connection-Bound, Single-Use Host Identity Authentication
-- Run manually in Supabase SQL Editor AFTER 003_phase4_rate_limits.sql.
-- Do NOT drop or recreate existing tables.



CREATE TABLE public.host_identity_proofs (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.active_rooms(id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES public.room_players(id) ON DELETE CASCADE,
  host_id uuid NOT NULL,
  host_peer_id text NOT NULL,
  guest_peer_id text NOT NULL,
  proof_hash text NOT NULL,
  consumed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  expires_at timestamptz NOT NULL DEFAULT (pg_catalog.now() + interval '2 minutes'),
  CONSTRAINT uq_host_identity_proofs_room_req UNIQUE (room_id, request_id)
);

ALTER TABLE public.host_identity_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.host_identity_proofs FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_host_identity_proofs_expires ON public.host_identity_proofs (expires_at);

-- 1. Room owner (host_id = auth.uid()) issues a short-lived, guest-specific, connection-bound,
--    single-use host identity proof on initial approval and on each approved guest reconnection.
CREATE OR REPLACE FUNCTION public.issue_host_proof(
  p_room_id uuid,
  p_request_id uuid,
  p_host_peer_id text,
  p_guest_peer_id text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_room record;
  v_token text;
  v_hash text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF p_host_peer_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_host_peer_id)) < 4 OR pg_catalog.length(p_host_peer_id) > 120 THEN
    RAISE EXCEPTION 'Invalid host_peer_id';
  END IF;
  IF p_guest_peer_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_guest_peer_id)) < 4 OR pg_catalog.length(p_guest_peer_id) > 120 THEN
    RAISE EXCEPTION 'Invalid guest_peer_id';
  END IF;

  -- Enforce server-side rate limit for host proof issuance (max 8 proofs / 10s per host)
  PERFORM public.enforce_user_rate_limit('issue_host_proof', 10, 8);
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('host:' || p_room_id::text || ':' || p_request_id::text)
  );

  SELECT ar.id, ar.host_id
  INTO v_room
  FROM public.active_rooms ar
  JOIN public.room_players rp ON rp.room_id = ar.id
  WHERE ar.id = p_room_id
    AND ar.host_id = v_uid
    AND ar.expires_at > pg_catalog.now()
    AND rp.id = p_request_id
    AND rp.approval_status = 'approved'
  FOR UPDATE OF rp;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active room or approved guest request not found for authenticated host';
  END IF;

  v_token := pg_catalog.encode(extensions.gen_random_bytes(24), 'hex');
  v_hash := pg_catalog.encode(
    extensions.digest(pg_catalog.convert_to(v_token, 'UTF8'), 'sha256'),
    'hex'
  );

  INSERT INTO public.host_identity_proofs (
    room_id,
    request_id,
    host_id,
    host_peer_id,
    guest_peer_id,
    proof_hash,
    consumed,
    created_at,
    expires_at
  )
  VALUES (
    p_room_id,
    p_request_id,
    v_uid,
    p_host_peer_id,
    p_guest_peer_id,
    v_hash,
    false,
    pg_catalog.now(),
    pg_catalog.now() + interval '2 minutes'
  )
  ON CONFLICT (room_id, request_id) DO UPDATE
  SET host_id = EXCLUDED.host_id,
      host_peer_id = EXCLUDED.host_peer_id,
      guest_peer_id = EXCLUDED.guest_peer_id,
      proof_hash = EXCLUDED.proof_hash,
      consumed = false,
      created_at = pg_catalog.now(),
      expires_at = EXCLUDED.expires_at;

  RETURN v_token;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_host_proof(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_host_proof(uuid, uuid, text, text) TO authenticated;

-- 2. Approved guest verifies and atomically consumes their own single-use host proof,
--    bound to both the actual transport host_peer_id and guest_peer_id.
CREATE OR REPLACE FUNCTION public.verify_host_proof(
  p_room_id uuid,
  p_host_peer_id text,
  p_guest_peer_id text,
  p_proof text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_req_id uuid;
  v_hash text;
  v_proof_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF p_proof IS NULL OR pg_catalog.length(pg_catalog.btrim(p_proof)) < 16 OR pg_catalog.length(p_proof) > 160 THEN
    RETURN false;
  END IF;

  SELECT rp.id
  INTO v_req_id
  FROM public.room_players rp
  JOIN public.active_rooms ar ON ar.id = rp.room_id
  WHERE rp.room_id = p_room_id
    AND rp.user_id = v_uid
    AND rp.approval_status = 'approved'
    AND ar.expires_at > pg_catalog.now();

  IF v_req_id IS NULL THEN
    RAISE EXCEPTION 'Only approved participants of an active room may verify the host';
  END IF;

  v_hash := pg_catalog.encode(
    extensions.digest(pg_catalog.convert_to(p_proof, 'UTF8'), 'sha256'),
    'hex'
  );

  UPDATE public.host_identity_proofs hip
  SET consumed = true
  FROM public.active_rooms ar
  WHERE ar.id = hip.room_id
    AND hip.room_id = p_room_id
    AND hip.request_id = v_req_id
    AND hip.host_id = ar.host_id
    AND hip.host_peer_id = p_host_peer_id
    AND hip.guest_peer_id = p_guest_peer_id
    AND hip.proof_hash = v_hash
    AND hip.consumed = false
    AND hip.expires_at > pg_catalog.now()
    AND ar.expires_at > pg_catalog.now()
  RETURNING hip.id INTO v_proof_id;

  RETURN v_proof_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_host_proof(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_host_proof(uuid, text, text, text) TO authenticated;

-- 3. Scheduled cleanup for expired or consumed host identity proofs.
CREATE OR REPLACE FUNCTION public.cleanup_expired_host_proofs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.host_identity_proofs
  WHERE expires_at <= pg_catalog.now() OR consumed = true;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_host_proofs() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule('cleanup-expired-host-proofs')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-expired-host-proofs');

    PERFORM cron.schedule(
      'cleanup-expired-host-proofs',
      '*/5 * * * *',
      'SELECT public.cleanup_expired_host_proofs();'
    );
  END IF;
END
$$;
