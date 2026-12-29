import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';

const SUPABASE_URL = 'https://gwppgvbhgyfzphqidcts.supabase.co';
const SUPABASE_KEY = 'sb_publishable_KtMD6tU6yqkLFLm4EDCsng_tKEOIy1h';

async function signInAnon() {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Anon signup failed: ${JSON.stringify(data)}`);
  return { accessToken: data.access_token, userId: data.user?.id };
}

async function rpc(fnName, params, accessToken) {
  const headers = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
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
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${accessToken}` },
  });
  return { ok: res.ok, status: res.status };
}

describe('Phase 4 Live Host Identity Auth & Rate Limiting Verification', () => {
  let host;
  let guestA;
  let guestB;
  let attacker;
  const createdRoomIds = [];
  let roomId = null;
  let reqA = null;
  let reqB = null;
  const roomCode = String(Math.floor(100000 + Math.random() * 899999));

  after(async () => {
    if (host?.accessToken) {
      for (const rid of createdRoomIds) {
        await rpc('end_room', { p_room_id: rid }, host.accessToken).catch(() => {});
      }
    }
  });

  it('1. sets up room and approves Guest A & Guest B', async () => {
    host = await signInAnon();
    guestA = await signInAnon();
    guestB = await signInAnon();
    attacker = await signInAnon();

    const createRes = await rpc(
      'create_room',
      { p_room_code: roomCode, p_mode: 'classic', p_nickname: 'HostAuth', p_max_players: 4 },
      host.accessToken
    );
    assert.equal(createRes.ok, true, `create_room failed: ${JSON.stringify(createRes.data)}`);
    roomId = typeof createRes.data === 'object' ? createRes.data.room_id || createRes.data.id : createRes.data;
    createdRoomIds.push(roomId);

    const jA = await rpc('request_join', { p_room_code: roomCode, p_nickname: 'GuestA' }, guestA.accessToken);
    const jB = await rpc('request_join', { p_room_code: roomCode, p_nickname: 'GuestB' }, guestB.accessToken);
    assert.equal(jA.ok, true);
    assert.equal(jB.ok, true);
    reqA = typeof jA.data === 'object' ? jA.data.request_id || jA.data.id : jA.data;
    reqB = typeof jB.data === 'object' ? jB.data.request_id || jB.data.id : jB.data;

    const appA = await rpc('respond_to_join', { p_room_id: roomId, p_request_id: reqA, p_accept: true }, host.accessToken);
    const appB = await rpc('respond_to_join', { p_room_id: roomId, p_request_id: reqB, p_accept: true }, host.accessToken);
    assert.equal(appA.ok, true);
    assert.equal(appB.ok, true);
  });

  it('2. issues valid guest-specific host proof, verifies once, and rejects replay & cross-guest impersonation', async () => {
    const hostPeer = `ludolive-${roomCode}`;
    const guestAPeer = 'usr_guest_a_1';

    const issuedA = await rpc(
      'issue_host_proof',
      { p_room_id: roomId, p_request_id: reqA, p_host_peer_id: hostPeer, p_guest_peer_id: guestAPeer },
      host.accessToken
    );
    assert.equal(issuedA.ok, true, `issue_host_proof failed: ${JSON.stringify(issuedA.data)}`);
    assert.match(issuedA.data, /^[0-9a-f]{48}$/);

    // Guest B cannot verify using Guest A's proof (request_id is bound to auth.uid())
    const crossGuest = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: hostPeer, p_guest_peer_id: guestAPeer, p_proof: issuedA.data },
      guestB.accessToken
    );
    assert.equal(crossGuest.ok, true);
    assert.equal(crossGuest.data, false);

    // Wrong host_peer_id or wrong guest_peer_id rejected without consuming valid proof
    const wrongHostPeer = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: 'ludolive-000000', p_guest_peer_id: guestAPeer, p_proof: issuedA.data },
      guestA.accessToken
    );
    assert.equal(wrongHostPeer.ok, true);
    assert.equal(wrongHostPeer.data, false);

    const wrongGuestPeer = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: hostPeer, p_guest_peer_id: 'usr_wrong_peer', p_proof: issuedA.data },
      guestA.accessToken
    );
    assert.equal(wrongGuestPeer.ok, true);
    assert.equal(wrongGuestPeer.data, false);

    // Wrong room rejected
    const wrongRoom = await rpc(
      'verify_host_proof',
      { p_room_id: '00000000-0000-0000-0000-000000000000', p_host_peer_id: hostPeer, p_guest_peer_id: guestAPeer, p_proof: issuedA.data },
      guestA.accessToken
    );
    assert.equal(wrongRoom.ok, false);

    // Valid verification by Guest A succeeds once
    const validA = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: hostPeer, p_guest_peer_id: guestAPeer, p_proof: issuedA.data },
      guestA.accessToken
    );
    assert.equal(validA.ok, true);
    assert.equal(validA.data, true);

    // Single-use replay rejected
    const replayA = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: hostPeer, p_guest_peer_id: guestAPeer, p_proof: issuedA.data },
      guestA.accessToken
    );
    assert.equal(replayA.ok, true);
    assert.equal(replayA.data, false);
  });

  it('3. rejects unauthorized host proof issuance, unauthorized verification, and direct table access', async () => {
    const hostPeer = `ludolive-${roomCode}`;
    const guestAttemptIssue = await rpc(
      'issue_host_proof',
      { p_room_id: roomId, p_request_id: reqA, p_host_peer_id: hostPeer, p_guest_peer_id: 'usr_guest_a_1' },
      guestA.accessToken
    );
    assert.equal(guestAttemptIssue.ok, false);

    const attackerVerify = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: hostPeer, p_guest_peer_id: 'usr_guest_a_1', p_proof: '0'.repeat(48) },
      attacker.accessToken
    );
    assert.equal(attackerVerify.ok, false);

    const t1 = await directTableGet('host_identity_proofs', guestA.accessToken);
    const t2 = await directTableGet('rpc_rate_limits', guestA.accessToken);
    assert.equal(t1.ok, false);
    assert.equal(t2.ok, false);

    const cleanup1 = await rpc('cleanup_expired_host_proofs', {}, host.accessToken);
    const cleanup2 = await rpc('cleanup_expired_rate_limits', {}, host.accessToken);
    const helper = await rpc('enforce_user_rate_limit', { p_action: 'x', p_window_seconds: 10, p_max_hits: 1 }, host.accessToken);
    assert.equal(cleanup1.ok, false);
    assert.equal(cleanup2.ok, false);
    assert.equal(helper.ok, false);
  });

  it('4. supports fresh host proof on late join / guest reconnection and enforces 2-minute TTL expiration', { timeout: 145000 }, async () => {
    const hostPeer = `ludolive-${roomCode}`;
    const guestBReconnPeer = 'usr_guest_b_reconn_2';

    // Fresh proof for Guest B reconnection succeeds
    const reconnProof = await rpc(
      'issue_host_proof',
      { p_room_id: roomId, p_request_id: reqB, p_host_peer_id: hostPeer, p_guest_peer_id: guestBReconnPeer },
      host.accessToken
    );
    assert.equal(reconnProof.ok, true);

    // Issue another proof for Guest A and wait 122s to verify actual 2-minute TTL expiration
    const ttlProof = await rpc(
      'issue_host_proof',
      { p_room_id: roomId, p_request_id: reqA, p_host_peer_id: hostPeer, p_guest_peer_id: 'usr_guest_a_ttl' },
      host.accessToken
    );
    assert.equal(ttlProof.ok, true);

    // Verify Guest B immediately succeeds
    const verifyB = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: hostPeer, p_guest_peer_id: guestBReconnPeer, p_proof: reconnProof.data },
      guestB.accessToken
    );
    assert.equal(verifyB.ok, true);
    assert.equal(verifyB.data, true);

    // Wait 122s for Guest A's host proof TTL to expire
    await new Promise((r) => setTimeout(r, 122000));
    const verifyExpired = await rpc(
      'verify_host_proof',
      { p_room_id: roomId, p_host_peer_id: hostPeer, p_guest_peer_id: 'usr_guest_a_ttl', p_proof: ttlProof.data },
      guestA.accessToken
    );
    assert.equal(verifyExpired.ok, true);
    assert.equal(verifyExpired.data, false, 'Expired host proof must be rejected after 2-minute TTL');
  });

  it('5. enforces server-side rate limits and recovers after the 10-second window', { timeout: 30000 }, async () => {
    // issue_peer_proof limit: max 6 / 10s
    let hitRateLimit = false;
    for (let i = 0; i < 8; i += 1) {
      const r = await rpc('issue_peer_proof', { p_request_id: reqA, p_peer_id: `usr_rl_${i}` }, guestA.accessToken);
      if (!r.ok && /rate limit/i.test(JSON.stringify(r.data))) {
        hitRateLimit = true;
        break;
      }
    }
    assert.equal(hitRateLimit, true, 'Expected issue_peer_proof to hit server-side rate limit');

    // create_room limit: max 3 / 10s (end each room so create_room reaches INSERT and triggers trg_rate_limit_create_room)
    const rlHost = await signInAnon();
    let roomRateLimited = false;
    for (let i = 0; i < 5; i += 1) {
      const code = String(Math.floor(100000 + Math.random() * 899999));
      const r = await rpc(
        'create_room',
        { p_room_code: code, p_mode: 'classic', p_nickname: 'RLHost', p_max_players: 4 },
        rlHost.accessToken
      );
      if (r.ok && r.data) {
        const rid = typeof r.data === 'object' ? r.data.room_id || r.data.id : r.data;
        await rpc('end_room', { p_room_id: rid }, rlHost.accessToken);
      } else if (/rate limit/i.test(JSON.stringify(r.data))) {
        roomRateLimited = true;
        break;
      }
    }
    assert.equal(roomRateLimited, true, 'Expected create_room trigger to enforce server-side rate limit');

    // issue_host_proof limit: max 8 / 10s
    let hostProofRateLimited = false;
    for (let i = 0; i < 10; i += 1) {
      const r = await rpc(
        'issue_host_proof',
        { p_room_id: roomId, p_request_id: reqA, p_host_peer_id: `ludolive-${roomCode}`, p_guest_peer_id: `usr_hrl_${i}` },
        host.accessToken
      );
      if (!r.ok && /rate limit/i.test(JSON.stringify(r.data))) {
        hostProofRateLimited = true;
        break;
      }
    }
    assert.equal(hostProofRateLimited, true, 'Expected issue_host_proof to hit server-side rate limit');

    // Wait 11s for the 10s rate-limit window to reset and confirm recovery
    await new Promise((r) => setTimeout(r, 11000));
    const recovered = await rpc('issue_peer_proof', { p_request_id: reqA, p_peer_id: 'usr_rl_recovered' }, guestA.accessToken);
    assert.equal(recovered.ok, true, `Expected rate limit recovery after 10s window: ${JSON.stringify(recovered.data)}`);
  });
});
