import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';

const SUPABASE_URL = 'https://gwppgvbhgyfzphqidcts.supabase.co';
const SUPABASE_KEY = 'sb_publishable_KtMD6tU6yqkLFLm4EDCsng_tKEOIy1h';

async function signInAnon() {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Anon signup failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return {
    accessToken: data.access_token,
    userId: data.user?.id,
  };
}

async function getUser(accessToken) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${accessToken}`,
    },
  });
  const data = await res.json();
  return { ok: res.ok, status: res.status, data };
}

async function rpc(fnName, params = {}, accessToken = null) {
  const headers = {
    apikey: SUPABASE_KEY,
    'Content-Type': 'application/json',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data };
}

async function directTableGet(table, accessToken) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*&limit=1`, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${accessToken}`,
    },
  });
  return { ok: res.ok, status: res.status };
}

describe('Phase 4 Live Supabase Security Verification', () => {
  let host;
  let guest;
  let attacker;
  let roomId = null;
  let requestId = null;
  let roomCode = String(Math.floor(100000 + Math.random() * 899999));

  after(async () => {
    if (host?.accessToken && roomId) {
      await rpc('end_room', { p_room_id: roomId }, host.accessToken).catch(() => {});
    }
  });

  it('1. authenticates anonymously and reuses existing session without creating a duplicate account', async () => {
    host = await signInAnon();
    guest = await signInAnon();
    attacker = await signInAnon();

    assert.ok(host.accessToken && host.userId);
    assert.ok(guest.accessToken && guest.userId);
    assert.notEqual(host.userId, guest.userId);
    assert.notEqual(host.userId, attacker.userId);

    const reused = await getUser(host.accessToken);
    assert.equal(reused.ok, true);
    assert.equal(reused.data.id, host.userId);
  });

  it('2. creates a live room and submits a guest join request', async () => {
    const createRes = await rpc(
      'create_room',
      {
        p_room_code: roomCode,
        p_mode: 'classic',
        p_nickname: 'LiveSecHost',
        p_max_players: 4,
      },
      host.accessToken
    );
    assert.equal(createRes.ok, true, `create_room failed: ${JSON.stringify(createRes.data)}`);
    roomId = typeof createRes.data === 'object' ? createRes.data.room_id || createRes.data.id : createRes.data;
    assert.ok(roomId, 'Expected roomId from create_room');

    const joinRes = await rpc(
      'request_join',
      {
        p_room_code: roomCode,
        p_nickname: 'LiveSecGuest',
      },
      guest.accessToken
    );
    assert.equal(joinRes.ok, true, `request_join failed: ${JSON.stringify(joinRes.data)}`);
    requestId = typeof joinRes.data === 'object' ? joinRes.data.request_id || joinRes.data.id : joinRes.data;
    assert.ok(requestId, 'Expected requestId from request_join');
  });

  it('3. issues a valid peer proof for pending guest and verifies it once', async () => {
    const issueRes = await rpc(
      'issue_peer_proof',
      { p_request_id: requestId, p_peer_id: 'usr_live_guest_1' },
      guest.accessToken
    );
    assert.equal(issueRes.ok, true, `issue_peer_proof failed: ${JSON.stringify(issueRes.data)}`);
    assert.match(issueRes.data, /^[0-9a-f]{48}$/);

    const verifyRes = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_1',
        p_proof: issueRes.data,
      },
      host.accessToken
    );
    assert.equal(verifyRes.ok, true);
    assert.equal(verifyRes.data, true);

    // 4a. Replay of consumed proof must return false
    const replayRes = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_1',
        p_proof: issueRes.data,
      },
      host.accessToken
    );
    assert.equal(replayRes.ok, true);
    assert.equal(replayRes.data, false);
  });

  it('4. rejects invalid proofs, wrong peer IDs, and wrong room IDs without consuming valid proof', async () => {
    const issueRes = await rpc(
      'issue_peer_proof',
      { p_request_id: requestId, p_peer_id: 'usr_live_guest_1' },
      guest.accessToken
    );
    assert.equal(issueRes.ok, true);

    const wrongProof = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_1',
        p_proof: '0'.repeat(48),
      },
      host.accessToken
    );
    assert.equal(wrongProof.ok, true);
    assert.equal(wrongProof.data, false);

    const wrongPeer = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_spoofed_peer',
        p_proof: issueRes.data,
      },
      host.accessToken
    );
    assert.equal(wrongPeer.ok, true);
    assert.equal(wrongPeer.data, false);

    const wrongRoom = await rpc(
      'verify_peer_proof',
      {
        p_room_id: '00000000-0000-0000-0000-000000000000',
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_1',
        p_proof: issueRes.data,
      },
      host.accessToken
    );
    assert.equal(wrongRoom.ok, false);

    // Valid proof must still succeed after failed attempts
    const validRes = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_1',
        p_proof: issueRes.data,
      },
      host.accessToken
    );
    assert.equal(validRes.ok, true);
    assert.equal(validRes.data, true);
  });

  it('5. rejects unauthorized proof issuance, unauthorized verification, and unauthenticated RPC calls', async () => {
    const unauthIssue = await rpc(
      'issue_peer_proof',
      { p_request_id: requestId, p_peer_id: 'usr_live_guest_1' },
      null
    );
    assert.equal(unauthIssue.ok, false);

    const attackerIssue = await rpc(
      'issue_peer_proof',
      { p_request_id: requestId, p_peer_id: 'usr_attacker_peer' },
      attacker.accessToken
    );
    assert.equal(attackerIssue.ok, false);

    const attackerVerify = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_1',
        p_proof: '0'.repeat(48),
      },
      attacker.accessToken
    );
    assert.equal(attackerVerify.ok, false);
  });

  it('6. serializes concurrent proof issuance without unique constraint errors', async () => {
    const results = await Promise.all([
      rpc('issue_peer_proof', { p_request_id: requestId, p_peer_id: 'usr_live_guest_c1' }, guest.accessToken),
      rpc('issue_peer_proof', { p_request_id: requestId, p_peer_id: 'usr_live_guest_c2' }, guest.accessToken),
      rpc('issue_peer_proof', { p_request_id: requestId, p_peer_id: 'usr_live_guest_c3' }, guest.accessToken),
    ]);
    for (const r of results) {
      assert.equal(r.ok, true, `Concurrent issue_peer_proof failed: ${JSON.stringify(r.data)}`);
      assert.match(r.data, /^[0-9a-f]{48}$/);
    }
  });

  it('7. supports approved guest reconnection with a fresh proof and rejects replay', async () => {
    const approveRes = await rpc(
      'respond_to_join',
      { p_room_id: roomId, p_request_id: requestId, p_accept: true },
      host.accessToken
    );
    assert.equal(approveRes.ok, true, `respond_to_join failed: ${JSON.stringify(approveRes.data)}`);

    const reconnectIssue = await rpc(
      'issue_peer_proof',
      { p_request_id: requestId, p_peer_id: 'usr_live_guest_reconn_2' },
      guest.accessToken
    );
    assert.equal(reconnectIssue.ok, true, `Approved reconnect proof failed: ${JSON.stringify(reconnectIssue.data)}`);

    const reconnectVerify = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_reconn_2',
        p_proof: reconnectIssue.data,
      },
      host.accessToken
    );
    assert.equal(reconnectVerify.ok, true);
    assert.equal(reconnectVerify.data, true);

    const reconnectReplay = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_live_guest_reconn_2',
        p_proof: reconnectIssue.data,
      },
      host.accessToken
    );
    assert.equal(reconnectReplay.ok, true);
    assert.equal(reconnectReplay.data, false);
  });

  it('8. denies direct table access and denies authenticated execution of cleanup_expired_peer_proofs', async () => {
    const t1 = await directTableGet('peer_join_proofs', guest.accessToken);
    const t2 = await directTableGet('active_rooms', guest.accessToken);
    const t3 = await directTableGet('room_players', guest.accessToken);
    assert.equal(t1.ok, false);
    assert.equal(t2.ok, false);
    assert.equal(t3.ok, false);

    const cleanupRes = await rpc('cleanup_expired_peer_proofs', {}, host.accessToken);
    assert.equal(cleanupRes.ok, false);
  });

  it('9. cleans up temporary room and cascaded proofs via end_room and fails closed on missing RPC', async () => {
    const endRes = await rpc('end_room', { p_room_id: roomId }, host.accessToken);
    assert.equal(endRes.ok, true, `end_room failed: ${JSON.stringify(endRes.data)}`);
    const endedId = roomId;
    roomId = null;

    const getRes = await rpc('get_room', { p_room_id: endedId }, host.accessToken);
    assert.equal(getRes.ok && getRes.data !== null, false);

    // Fail-closed check against non-existent RPC
    const missingRpc = await rpc('verify_peer_proof_nonexistent', {}, host.accessToken);
    assert.equal(missingRpc.ok, false);
  });
});
