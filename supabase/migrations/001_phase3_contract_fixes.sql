-- LudoLive 2.0 — Phase 3 Contract & Security Fixes (Aligned with Actual Schema)
-- Run manually in Supabase SQL Editor. Do NOT drop or recreate existing tables.

-- 1. Secure join-status RPC for pending/approved/rejected/expired guests.
--    Returns room_id ONLY when the caller's own request is 'approved' and the room is not expired.
CREATE OR REPLACE FUNCTION public.get_join_status(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_req record;
  v_room record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT rp.id, rp.room_id, rp.approval_status, rp.user_id
  INTO v_req
  FROM public.room_players rp
  WHERE rp.id = p_request_id
    AND rp.user_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'expired', 'room_id', NULL);
  END IF;

  IF v_req.approval_status = 'approved' THEN
    SELECT ar.id, ar.room_code, ar.status, ar.expires_at
    INTO v_room
    FROM public.active_rooms ar
    WHERE ar.id = v_req.room_id;

    IF NOT FOUND OR v_room.expires_at <= now() THEN
      RETURN jsonb_build_object('status', 'expired', 'room_id', NULL);
    END IF;

    RETURN jsonb_build_object(
      'status', 'approved',
      'room_id', v_room.id,
      'room_code', v_room.room_code
    );
  END IF;

  -- Never expose room_id to pending or rejected requesters
  RETURN jsonb_build_object(
    'status', v_req.approval_status,
    'room_id', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_join_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_join_status(uuid) TO authenticated;

-- 2. Host-only pending requests listing RPC (binds host_id = auth.uid()).
CREATE OR REPLACE FUNCTION public.get_pending_requests(p_room_id uuid)
RETURNS TABLE (
  request_id uuid,
  user_id uuid,
  nickname text,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.active_rooms ar
    WHERE ar.id = p_room_id AND ar.host_id = v_uid AND ar.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'Only the active room host may view pending requests';
  END IF;

  RETURN QUERY
  SELECT rp.id, rp.user_id, rp.nickname, rp.joined_at AS created_at
  FROM public.room_players rp
  WHERE rp.room_id = p_room_id
    AND rp.approval_status = 'pending'
  ORDER BY rp.joined_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_pending_requests(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_pending_requests(uuid) TO authenticated;
