import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSnapshotForDb, SupabaseRoomService } from '../js/supabase-client.js';

function createMockSupabaseClient(rpcHandler) {
  let session = { user: { id: 'anon-user-1' } };
  let signInCount = 0;

  return {
    get signInCount() {
      return signInCount;
    },
    setSession(next) {
      session = next;
    },
    auth: {
      async getSession() {
        return { data: { session }, error: null };
      },
      async signInAnonymously() {
        signInCount += 1;
        session = { user: { id: `anon-user-${signInCount + 1}` } };
        return { data: { user: session.user }, error: null };
      },
    },
    async rpc(fn, params) {
      return rpcHandler(fn, params, session?.user?.id);
    },
  };
}

describe('SupabaseRoomService (Mocked Contract & Security Tests)', () => {
  it('reuses valid existing anonymous session without creating duplicate accounts', async () => {
    const mockClient = createMockSupabaseClient(async () => ({ data: {}, error: null }));
    const svc = new SupabaseRoomService({ createClientFn: () => mockClient });

    const s1 = await svc.ensureSession();
    const s2 = await svc.ensureSession();
    assert.equal(s1.ok, true);
    assert.equal(s1.reused, true);
    assert.equal(s2.userId, s1.userId);
    assert.equal(mockClient.signInCount, 0);
  });

  it('re-authenticates anonymously if session is missing or expired', async () => {
    let calls = 0;
    const mockClient = createMockSupabaseClient(async (fn) => {
      calls += 1;
      if (calls === 1) {
        return { data: null, error: { code: 'PGRST301', message: 'JWT expired' } };
      }
      return { data: { room_id: 'room-uuid-1' }, error: null };
    });
    const svc = new SupabaseRoomService({ createClientFn: () => mockClient });

    const res = await svc.createRoom({ roomCode: '482719', mode: 'normal', nickname: 'Host' });
    assert.equal(res.ok, true);
    assert.equal(mockClient.signInCount, 1);
  });

  it('serializes state snapshot writes and detects stale/concurrent version conflicts', async () => {
    const order = [];
    const mockClient = createMockSupabaseClient(async (fn, params) => {
      if (fn === 'update_game_state') {
        order.push(params.p_expected_version);
        if (params.p_expected_version === 1) {
          return { data: null, error: { message: 'State version conflict' } };
        }
        return { data: { ok: true }, error: null };
      }
      if (fn === 'get_room') {
        return { data: { id: 'room-1', game_state: { stateVersion: 5 } }, error: null };
      }
      return { data: null, error: null };
    });

    const svc = new SupabaseRoomService({ createClientFn: () => mockClient });
    const p1 = svc.queueStateUpdate({
      roomId: 'room-1',
      gameState: { stateVersion: 2, phase: 'MOVE', diceValue: 6, players: [] },
      expectedVersion: 1,
    });
    const p2 = svc.queueStateUpdate({
      roomId: 'room-1',
      gameState: { stateVersion: 6, phase: 'ROLL', diceValue: 6, players: [] },
      expectedVersion: 5,
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(order, [1, 5]);
    assert.equal(r1.conflict, true);
    assert.equal(r1.latestRoom.game_state.stateVersion, 5);
    assert.equal(r2.ok, true);
  });

  it('strips sensitive/media fields from game snapshots', () => {
    const clean = sanitizeSnapshotForDb({
      stateVersion: 3,
      phase: 'MOVE',
      currentTurnIndex: 0,
      diceValue: 5,
      consecutiveSixes: 0,
      winnerId: null,
      players: [{ id: 'p1', name: 'A', color: 'red', tokens: [0, -1, -1, -1], finishedCount: 0, videoStream: 'secret' }],
      authToken: 'should-not-exist',
    });
    assert.equal(clean.authToken, undefined);
    assert.equal(clean.players[0].videoStream, undefined);
    assert.equal(clean.diceValue, 5);
  });

  it('handles network failures and failed deletion without falsely claiming success', async () => {
    const mockClient = createMockSupabaseClient(async () => {
      throw new Error('Network offline');
    });
    const svc = new SupabaseRoomService({ createClientFn: () => mockClient });

    const endRes = await svc.endRoom('room-1');
    assert.equal(endRes.ok, false);
    assert.match(endRes.error, /Network offline/);
  });

  it('stops heartbeat immediately when leaving or ending a room', async () => {
    const mockClient = createMockSupabaseClient(async () => ({ data: {}, error: null }));
    const svc = new SupabaseRoomService({ createClientFn: () => mockClient });
    svc.startHeartbeat('room-1');
    assert.notEqual(svc._heartbeatTimer, null);
    await svc.leaveRoom('room-1');
    assert.equal(svc._heartbeatTimer, null);
  });
});
