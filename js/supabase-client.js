import { HEARTBEAT_INTERVAL_MS, MAX_PLAYERS, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config.js';

const SUPABASE_ESM_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/+esm';
const RPC_TIMEOUT_MS = 8000;

function withTimeout(promise, ms = RPC_TIMEOUT_MS, label = 'Request') {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

/**
 * Strips any non-authoritative or sensitive data before persisting a game snapshot.
 */
export function sanitizeSnapshotForDb(gameState) {
  if (!gameState || typeof gameState !== 'object') return null;
  return {
    stateVersion: gameState.stateVersion,
    phase: gameState.phase,
    currentTurnIndex: gameState.currentTurnIndex,
    diceValue: gameState.diceValue ?? null,
    consecutiveSixes: gameState.consecutiveSixes ?? 0,
    winnerId: gameState.winnerId ?? null,
    players: Array.isArray(gameState.players)
      ? gameState.players.map((p) => ({
          id: p.id,
          name: p.name,
          color: p.color,
          tokens: [...p.tokens],
          finishedCount: p.finishedCount ?? 0,
        }))
      : [],
    lastEvent: gameState.lastEvent
      ? {
          eventId: gameState.lastEvent.eventId,
          type: gameState.lastEvent.type,
          playerId: gameState.lastEvent.playerId,
          dice: gameState.lastEvent.dice,
          tokenIndex: gameState.lastEvent.tokenIndex,
          fromProgress: gameState.lastEvent.fromProgress,
          toProgress: gameState.lastEvent.toProgress,
          nextPlayerId: gameState.lastEvent.nextPlayerId,
        }
      : null,
  };
}

/**
 * Lazy-loaded Supabase client wrapper for temporary online room persistence & recovery.
 * Never initialized in offline modes (Computer Mode or Pass & Play).
 */
export class SupabaseRoomService {
  constructor({ createClientFn = null } = {}) {
    this._createClientFn = createClientFn;
    this.client = null;
    this.userId = null;
    this._heartbeatTimer = null;
    this._writeChain = Promise.resolve();
    this._lastAuthAttempt = 0;
    this._lastRoomActionAt = 0;
    this._authPromise = null;
  }

  async _getClient() {
    if (this.client) return this.client;
    let createClient = this._createClientFn;
    if (!createClient) {
      const mod = await withTimeout(import(SUPABASE_ESM_URL), 15000, 'Supabase SDK load');
      createClient = mod.createClient;
    }
    this.client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
    return this.client;
  }

  /**
   * Reuses valid existing anonymous session or signs in anonymously (with single-flight mutex).
   */
  async ensureSession(forceRefresh = false) {
    if (this._authPromise && !forceRefresh) {
      return this._authPromise;
    }

    const runAuth = async () => {
      const client = await this._getClient();
      if (!forceRefresh) {
        const { data, error } = await client.auth.getSession();
        if (!error && data?.session?.user?.id) {
          this.userId = data.session.user.id;
          return { ok: true, userId: this.userId, reused: true };
        }
      }

      const now = Date.now();
      if (now - this._lastAuthAttempt < 1500) {
        await new Promise((r) => setTimeout(r, 1500 - (now - this._lastAuthAttempt)));
      }
      this._lastAuthAttempt = Date.now();

      const { data, error } = await client.auth.signInAnonymously();
      if (error || !data?.user?.id) {
        return { ok: false, error: error?.message || 'Anonymous authentication failed' };
      }
      this.userId = data.user.id;
      return { ok: true, userId: this.userId, reused: false };
    };

    this._authPromise = runAuth().finally(() => {
      this._authPromise = null;
    });
    return this._authPromise;
  }

  async _rpc(fnName, params = {}, allowAuthRetry = true) {
    try {
      const sess = await withTimeout(this.ensureSession(false), RPC_TIMEOUT_MS, 'Auth session');
      if (!sess.ok) return { ok: false, error: sess.error };
      const client = await this._getClient();
      const { data, error } = await withTimeout(client.rpc(fnName, params), RPC_TIMEOUT_MS, `RPC ${fnName}`);

      if (error) {
        const msg = error.message || '';
        const isAuthErr = error.code === 'PGRST301' || /jwt|auth|session|user/i.test(msg);
        if (allowAuthRetry && isAuthErr) {
          const refreshed = await withTimeout(this.ensureSession(true), RPC_TIMEOUT_MS, 'Auth refresh');
          if (refreshed.ok) {
            return this._rpc(fnName, params, false);
          }
        }
        return { ok: false, error: msg || `RPC ${fnName} failed`, code: error.code };
      }
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || 'Network error' };
    }
  }

  _enforceRoomCooldown() {
    const now = Date.now();
    if (this._lastRoomActionAt > 0 && now - this._lastRoomActionAt < 2000) {
      return { ok: false, error: 'Please wait a moment before creating or joining another room.' };
    }
    this._lastRoomActionAt = now;
    return { ok: true };
  }

  createRoom({ roomCode, mode, nickname, maxPlayers = MAX_PLAYERS, skipCooldown = false }) {
    if (!skipCooldown) {
      const gate = this._enforceRoomCooldown();
      if (!gate.ok) return Promise.resolve(gate);
    }
    const dbMode = mode === 'normal' ? 'classic' : mode;
    return this._rpc('create_room', {
      p_room_code: roomCode,
      p_mode: dbMode,
      p_nickname: nickname,
      p_max_players: maxPlayers,
    });
  }

  getPendingRequests(roomId) {
    return this._rpc('get_pending_requests', { p_room_id: roomId });
  }

  issuePeerProof(requestId, peerId) {
    return this._rpc('issue_peer_proof', { p_request_id: requestId, p_peer_id: peerId });
  }

  verifyPeerProof({ roomId, requestId, peerId, proof }) {
    return this._rpc('verify_peer_proof', {
      p_room_id: roomId,
      p_request_id: requestId,
      p_peer_id: peerId,
      p_proof: proof,
    });
  }

  issueHostProof({ roomId, requestId, hostPeerId, guestPeerId }) {
    return this._rpc('issue_host_proof', {
      p_room_id: roomId,
      p_request_id: requestId,
      p_host_peer_id: hostPeerId,
      p_guest_peer_id: guestPeerId,
    });
  }

  verifyHostProof({ roomId, hostPeerId, guestPeerId, proof }) {
    return this._rpc('verify_host_proof', {
      p_room_id: roomId,
      p_host_peer_id: hostPeerId,
      p_guest_peer_id: guestPeerId,
      p_proof: proof,
    });
  }

  requestJoin({ roomCode, nickname }) {
    const gate = this._enforceRoomCooldown();
    if (!gate.ok) return Promise.resolve(gate);
    return this._rpc('request_join', {
      p_room_code: roomCode,
      p_nickname: nickname,
    });
  }

  getJoinStatus(requestId) {
    return this._rpc('get_join_status', { p_request_id: requestId });
  }

  respondToJoin({ roomId, requestId, accept }) {
    return this._rpc('respond_to_join', {
      p_room_id: roomId,
      p_request_id: requestId,
      p_accept: Boolean(accept),
    });
  }

  getRoom(roomId) {
    return this._rpc('get_room', { p_room_id: roomId });
  }

  reconnectRoom(roomId) {
    return this._rpc('reconnect_room', { p_room_id: roomId });
  }

  leaveRoom(roomId) {
    this.stopHeartbeat();
    return this._rpc('leave_room', { p_room_id: roomId });
  }

  endRoom(roomId) {
    this.stopHeartbeat();
    return this._rpc('end_room', { p_room_id: roomId });
  }

  /**
   * Serializes authoritative game snapshot writes and detects stale/conflicting versions.
   */
  queueStateUpdate({ roomId, gameState, expectedVersion, status = 'playing' }) {
    const cleanState = sanitizeSnapshotForDb(gameState);
    const dbStatus = status === 'waiting' ? 'waiting' : 'playing';
    const nextOp = this._writeChain.then(async () => {
      const res = await this._rpc('update_game_state', {
        p_room_id: roomId,
        p_game_state: cleanState,
        p_expected_version: expectedVersion,
        p_status: dbStatus,
      });
      if (!res.ok && /version|conflict|stale/i.test(res.error || '')) {
        const latest = await this.getRoom(roomId);
        return { ok: false, conflict: true, error: res.error, latestRoom: latest.data || null };
      }
      return res;
    });
    this._writeChain = nextOp.catch(() => {});
    return nextOp;
  }

  startHeartbeat(roomId) {
    this.stopHeartbeat();
    if (!roomId) return;
    this._heartbeatTimer = setInterval(() => {
      this._rpc('room_heartbeat', { p_room_id: roomId }).catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);
  }

  stopHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }
}
