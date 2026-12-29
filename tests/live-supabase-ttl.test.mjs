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
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params),
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, data: text ? JSON.parse(text) : null };
}

describe('Live Supabase 2-Minute TTL Proof Expiration', () => {
  let host;
  let guest;
  let roomId = null;

  after(async () => {
    if (host?.accessToken && roomId) {
      await rpc('end_room', { p_room_id: roomId }, host.accessToken).catch(() => {});
    }
  });

  it('rejects a live peer proof after the 2-minute TTL expires', { timeout: 145000 }, async () => {
    host = await signInAnon();
    guest = await signInAnon();
    const roomCode = String(Math.floor(100000 + Math.random() * 899999));

    const createRes = await rpc(
      'create_room',
      { p_room_code: roomCode, p_mode: 'classic', p_nickname: 'TTLHost', p_max_players: 4 },
      host.accessToken
    );
    assert.equal(createRes.ok, true);
    roomId = typeof createRes.data === 'object' ? createRes.data.room_id || createRes.data.id : createRes.data;

    const joinRes = await rpc(
      'request_join',
      { p_room_code: roomCode, p_nickname: 'TTLGuest' },
      guest.accessToken
    );
    assert.equal(joinRes.ok, true);
    const requestId = typeof joinRes.data === 'object' ? joinRes.data.request_id || joinRes.data.id : joinRes.data;

    const issueRes = await rpc(
      'issue_peer_proof',
      { p_request_id: requestId, p_peer_id: 'usr_ttl_guest_1' },
      guest.accessToken
    );
    assert.equal(issueRes.ok, true);

    // Wait 122 seconds for the 2-minute TTL to expire in live PostgreSQL
    await new Promise((r) => setTimeout(r, 122000));

    const verifyExpired = await rpc(
      'verify_peer_proof',
      {
        p_room_id: roomId,
        p_request_id: requestId,
        p_peer_id: 'usr_ttl_guest_1',
        p_proof: issueRes.data,
      },
      host.accessToken
    );
    assert.equal(verifyExpired.ok, true);
    assert.equal(verifyExpired.data, false, 'Expired proof must be rejected after 2-minute TTL');
  });
});
