import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SupabaseRoomService } from '../js/supabase-client.js';
import { validateIncomingMessage } from '../js/multiplayer.js';
import { RoomManager } from '../js/room-manager.js';
import { VideoCallManager } from '../js/video-call.js';

function createSecurityMockClient({ hasInitialSession = false } = {}) {
  let session = hasInitialSession ? { user: { id: 'existing-anon-1' } } : null;
  let signInCalls = 0;

  return {
    get signInCalls() {
      return signInCalls;
    },
    auth: {
      async getSession() {
        return { data: { session }, error: null };
      },
      async signInAnonymously(opts) {
        signInCalls += 1;
        // Ensure no captchaToken is passed (frictionless auth)
        assert.equal(opts, undefined);
        session = { user: { id: `anon-${signInCalls}` } };
        return { data: { user: session.user }, error: null };
      },
    },
    async rpc(fn, params) {
      if (fn === 'create_room') {
        return { data: { room_id: 'room-1' }, error: null };
      }
      if (fn === 'issue_peer_proof') {
        return { data: `proof_${params.p_request_id}_${params.p_peer_id}`, error: null };
      }
      if (fn === 'verify_peer_proof') {
        const expected = `proof_${params.p_request_id}_${params.p_peer_id}`;
        if (!this._consumed) this._consumed = new Set();
        if (params.p_proof !== expected || this._consumed.has(params.p_proof)) {
          return { data: false, error: null };
        }
        this._consumed.add(params.p_proof);
        return { data: true, error: null };
      }
      return { data: null, error: null };
    },
  };
}

describe('Phase 4 Security Hardening (Frictionless Auth, Rate Limits & Peer Binding)', () => {
  it('reuses existing valid anonymous session and uses frictionless auth without CAPTCHA', async () => {
    const client = createSecurityMockClient({ hasInitialSession: false });
    const svc = new SupabaseRoomService({ createClientFn: () => client });

    const res1 = await svc.ensureSession();
    assert.equal(res1.ok, true);
    assert.equal(res1.reused, false);
    assert.equal(client.signInCalls, 1);

    const res2 = await svc.ensureSession();
    assert.equal(res2.ok, true);
    assert.equal(res2.reused, true);
    assert.equal(client.signInCalls, 1);
  });

  it('prevents duplicate concurrent anonymous auth requests via single-flight mutex', async () => {
    const client = createSecurityMockClient({ hasInitialSession: false });
    const svc = new SupabaseRoomService({ createClientFn: () => client });

    const [a, b, c] = await Promise.all([svc.ensureSession(), svc.ensureSession(), svc.ensureSession()]);
    assert.equal(a.userId, b.userId);
    assert.equal(b.userId, c.userId);
    assert.equal(client.signInCalls, 1);
  });

  it('rate-limits rapid room creation / join spam without CAPTCHA', async () => {
    const client = createSecurityMockClient({ hasInitialSession: true });
    const svc = new SupabaseRoomService({ createClientFn: () => client });

    const first = await svc.createRoom({ roomCode: '123456', mode: 'normal', nickname: 'Host' });
    assert.equal(first.ok, true);

    const rapidSecond = await svc.createRoom({ roomCode: '654321', mode: 'normal', nickname: 'Host' });
    assert.equal(rapidSecond.ok, false);
    assert.match(rapidSecond.error, /Please wait/);
  });

  it('prevents peer impersonation and replay of single-use peer binding proofs', async () => {
    const client = createSecurityMockClient({ hasInitialSession: true });
    const svc = new SupabaseRoomService({ createClientFn: () => client });

    const issued = await svc.issuePeerProof('req-123', 'usr_real_peer');
    assert.equal(issued.ok, true);

    const imp = await svc.verifyPeerProof({
      roomId: 'room-1',
      requestId: 'req-123',
      peerId: 'usr_attacker',
      proof: issued.data,
    });
    assert.equal(imp.data, false);

    const legit = await svc.verifyPeerProof({
      roomId: 'room-1',
      requestId: 'req-123',
      peerId: 'usr_real_peer',
      proof: issued.data,
    });
    assert.equal(legit.data, true);

    const replay = await svc.verifyPeerProof({
      roomId: 'room-1',
      requestId: 'req-123',
      peerId: 'usr_real_peer',
      proof: issued.data,
    });
    assert.equal(replay.data, false);
  });

  it('rejects oversized peerProof payloads in PeerJS JOIN_REQUEST validation', () => {
    const bad = validateIncomingMessage({
      type: 'JOIN_REQUEST',
      eventId: 'evt_1234',
      clientId: 'usr_1234',
      nickname: 'Bob',
      peerProof: 'x'.repeat(200),
    });
    assert.equal(bad.valid, false);
  });

  it('requires cryptographic peerProof verification on approved guest reconnection using actual conn.peer', async () => {
    const sent = [];
    const closed = [];
    const mockMp = {
      isHost: true,
      sendToPeer(peerId, msg) {
        sent.push({ peerId, msg });
      },
      broadcast() {},
      closePeerConnection(peerId) {
        closed.push(peerId);
      },
    };

    const verifiedCalls = [];
    const rm = new RoomManager({
      multiplayer: mockMp,
      onVerifyReconnect: async ({ peerId, requestId, proof, existing }) => {
        verifiedCalls.push({ peerId, requestId, proof });
        if (!requestId || !proof || existing.requestId !== requestId) {
          return { ok: false, reason: 'Missing or mismatched proof' };
        }
        if (peerId === 'usr_guest_new_peer' && proof === 'valid-proof-token') {
          return { ok: true };
        }
        return { ok: false, reason: 'Invalid proof' };
      },
    });

    rm.initHostRoom({ roomCode: '123456', hostId: 'host_1', hostNickname: 'Host', mode: 'normal' });
    rm.pendingRequests.set('usr_guest_old_peer', {
      peerId: 'usr_guest_old_peer',
      clientId: 'usr_guest_1',
      nickname: 'Guest',
      requestId: 'req-guest-1',
      peerProof: 'initial-proof',
    });
    rm.approveJoin('usr_guest_old_peer');
    sent.length = 0;

    // 1. Spoofed reconnect without proof must be rejected
    rm._handleHostMessage('usr_attacker_peer', {
      type: 'JOIN_REQUEST',
      eventId: 'evt_r1',
      clientId: 'usr_guest_1',
      nickname: 'Guest',
      requestId: 'req-guest-1',
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.at(-1)?.msg.type, 'JOIN_REJECTED');

    // 2. Spoofed reconnect with valid proof for a DIFFERENT conn.peer must be rejected
    rm._handleHostMessage('usr_attacker_peer', {
      type: 'JOIN_REQUEST',
      eventId: 'evt_r2',
      clientId: 'usr_guest_1',
      nickname: 'Guest',
      requestId: 'req-guest-1',
      peerProof: 'valid-proof-token',
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.at(-1)?.msg.type, 'JOIN_REJECTED');

    // 3. Legitimate reconnect from actual conn.peer with valid proof succeeds
    rm._handleHostMessage('usr_guest_new_peer', {
      type: 'JOIN_REQUEST',
      eventId: 'evt_r3',
      clientId: 'usr_guest_1',
      nickname: 'Guest',
      requestId: 'req-guest-1',
      peerProof: 'valid-proof-token',
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.at(-1)?.msg.type, 'JOIN_APPROVED');
    assert.equal(rm.roomState.players.find((p) => p.id === 'usr_guest_1')?.peerId, 'usr_guest_new_peer');
  });

  it('002_phase4_peer_binding.sql enforces hashed proofs, locking, search_path="", revocations, reconnects, and cleanup', () => {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/002_phase4_peer_binding.sql'),
      'utf8'
    );
    assert.match(sql, /proof_hash text NOT NULL/);
    assert.match(sql, /CONSTRAINT uq_peer_join_proofs_request UNIQUE \(request_id\)/);
    assert.match(sql, /extensions\.digest\(/);
    assert.match(sql, /pg_catalog\.pg_advisory_xact_lock/);
    assert.match(sql, /SET search_path = ''/);
    assert.match(sql, /rp\.approval_status IN \('pending', 'approved'\)/);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.issue_peer_proof\(uuid, text\) FROM PUBLIC, anon, authenticated/);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.verify_peer_proof\(uuid, uuid, text, text\) FROM PUBLIC, anon, authenticated/);
    assert.match(sql, /cleanup_expired_peer_proofs/);
    assert.match(sql, /cron\.schedule/);
  });

  it('main.js never bypasses missing verify_peer_proof RPC (PGRST202) and binds proofs to multiplayer.localPeerId', () => {
    const mainJs = fs.readFileSync(path.resolve(process.cwd(), 'js/main.js'), 'utf8');
    assert.equal(mainJs.includes("proofCheck.code !== 'PGRST202'"), false);
    assert.match(mainJs, /multiplayer\.localPeerId \|\| localClientId/);
    assert.match(mainJs, /onVerifyReconnect:/);
    assert.match(mainJs, /onVerifyHost:/);
  });

  it('rejects host impersonation, ignores unverified ROOM_STATE/GAME_STATE, and blocks unauthorized media calls (mocked)', async () => {
    let destroyed = false;
    const rejectedReasons = [];
    let stateUpdates = 0;

    const mockClientMp = {
      isHost: false,
      hostPeerId: 'ludolive-654321',
      localPeerId: 'usr_guest_real_1',
      hostConn: { peer: 'ludolive-654321' },
      destroy() {
        destroyed = true;
      },
    };

    const usedHostProofs = new Set();
    const rm = new RoomManager({
      multiplayer: mockClientMp,
      onStateUpdated: () => {
        stateUpdates += 1;
      },
      onJoinRejected: (reason) => rejectedReasons.push(reason),
      // Simulate approved membership in DB, but guest-specific, connection-bound, single-use host proof required
      onVerifyHost: async ({ hostPeerId, guestPeerId, hostProof }) => {
        if (
          hostPeerId === 'ludolive-654321' &&
          guestPeerId === 'usr_guest_real_1' &&
          hostProof === 'valid-host-proof-for-guest-1' &&
          !usedHostProofs.has(hostProof)
        ) {
          usedHostProofs.add(hostProof);
          return { ok: true };
        }
        return { ok: false, reason: 'Host identity verification failed.' };
      },
    });

    // Unverified ROOM_STATE and GAME_STATE before host verification must be ignored
    rm._handleClientMessage({ type: 'ROOM_STATE', roomState: { status: 'LOBBY', players: [] } });
    rm._handleClientMessage({ type: 'GAME_STATE', stateVersion: 1, gameState: { phase: 'ROLL' } });
    assert.equal(stateUpdates, 0);
    assert.equal(rm.hostAuthVerified, false);

    // Unauthorized media call before host verification must be closed immediately
    const vc = new VideoCallManager({});
    let mediaClosed = false;
    vc.handleIncomingCall({
      peer: 'ludolive-654321',
      close() {
        mediaClosed = true;
      },
      answer() {
        throw new Error('Must not answer unauthorized call');
      },
    });
    assert.equal(mediaClosed, true);

    // Rogue host sends JOIN_APPROVED with forged proof -> rejected & connection destroyed
    rm._handleClientMessage({
      type: 'JOIN_APPROVED',
      roomState: { status: 'LOBBY', players: [{ id: 'host', peerId: 'ludolive-654321' }] },
      supabaseRoomId: 'room-uuid-1',
      hostProof: 'forged-host-proof',
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(destroyed, true);
    assert.equal(stateUpdates, 0);
    assert.equal(rejectedReasons.length, 1);

    // Valid guest-specific, connection-bound proof succeeds once, and resets on disconnect
    destroyed = false;
    rm._handleClientMessage({
      type: 'JOIN_APPROVED',
      roomState: { status: 'LOBBY', players: [{ id: 'host', peerId: 'ludolive-654321' }] },
      supabaseRoomId: 'room-uuid-1',
      hostProof: 'valid-host-proof-for-guest-1',
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(rm.hostAuthVerified, true);
    assert.equal(stateUpdates, 1);

    // Reset on reconnection & reject replay of the already-consumed host proof
    rm.resetHostVerification();
    assert.equal(rm.hostAuthVerified, false);
    rm._handleClientMessage({
      type: 'JOIN_APPROVED',
      roomState: { status: 'LOBBY', players: [{ id: 'host', peerId: 'ludolive-654321' }] },
      supabaseRoomId: 'room-uuid-1',
      hostProof: 'valid-host-proof-for-guest-1',
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(destroyed, true);
    assert.equal(rm.hostAuthVerified, false);
  });

  it('prevents stale async host verification from authorizing a replacement connection (mocked)', async () => {
    let resolveFirst;
    let callNum = 0;
    const conn1 = { peer: 'ludolive-654321' };
    const conn2 = { peer: 'ludolive-654321' };
    const mp = {
      isHost: false,
      hostPeerId: 'ludolive-654321',
      localPeerId: 'usr_guest_real_1',
      hostConn: conn1,
      destroy() {},
    };
    const rm = new RoomManager({
      multiplayer: mp,
      onVerifyHost: () => {
        callNum += 1;
        if (callNum === 1) {
          return new Promise((r) => {
            resolveFirst = r;
          });
        }
        return Promise.resolve({ ok: false, reason: 'New connection unverified' });
      },
    });

    // Start verification for conn1
    rm._handleClientMessage({
      type: 'JOIN_APPROVED',
      roomState: { status: 'LOBBY', players: [] },
      supabaseRoomId: 'room-1',
      hostProof: 'p1',
    });

    // Replace connection before conn1 verification finishes
    mp.hostConn = conn2;
    rm.resetHostVerification();

    // Resolve stale conn1 verification as ok -> must NOT authorize conn2
    resolveFirst({ ok: true });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(rm.hostAuthVerified, false);
  });

  it('003_phase4_rate_limits.sql, 004_phase4_host_binding.sql, and sw.js enforce all final invariants', () => {
    const rlSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/003_phase4_rate_limits.sql'),
      'utf8'
    );
    assert.match(rlSql, /trg_rate_limit_create_room/);
    assert.match(rlSql, /trg_rate_limit_request_join/);
    assert.match(rlSql, /enforce_user_rate_limit\('issue_peer_proof'/);
    assert.match(rlSql, /cleanup_expired_rate_limits/);
    assert.match(rlSql, /Transactional Rate Limits/i);

    const hostSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/004_phase4_host_binding.sql'),
      'utf8'
    );
    assert.match(hostSql, /uq_host_identity_proofs_room_req UNIQUE \(room_id, request_id\)/);
    assert.match(hostSql, /consumed boolean NOT NULL DEFAULT false/);
    assert.match(hostSql, /enforce_user_rate_limit\('issue_host_proof'/);
    assert.match(hostSql, /SET search_path = ''/);
    assert.match(hostSql, /REVOKE ALL ON FUNCTION public\.issue_host_proof\(uuid, uuid, text, text\) FROM PUBLIC, anon, authenticated/);
    assert.match(hostSql, /REVOKE ALL ON FUNCTION public\.verify_host_proof\(uuid, text, text, text\) FROM PUBLIC, anon, authenticated/);
    assert.match(hostSql, /cleanup_expired_host_proofs/);

    const sw = fs.readFileSync(path.resolve(process.cwd(), 'sw.js'), 'utf8');
    assert.match(sw, /ludolive-offline-v13/);
  });
});
