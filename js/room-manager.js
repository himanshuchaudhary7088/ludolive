import { MAX_PLAYERS, MIN_PLAYERS, PLAYER_COUNT_COLORS, RATE_LIMITS } from './config.js';
import { createGameState, rollDice, moveToken } from './game-engine.js';
import { cloneState, sanitizeNickname, toPeerRoomId } from './utils.js';

/**
 * Host-authoritative Room & Game State Coordinator.
 */
export class RoomManager {
  constructor({ multiplayer, onStateUpdated, onKicked, onJoinRejected, onToast, onPersistState, onVerifyReconnect, onVerifyHost }) {
    this.mp = multiplayer;
    this.onStateUpdated = onStateUpdated || (() => {});
    this.onKicked = onKicked || (() => {});
    this.onJoinRejected = onJoinRejected || (() => {});
    this.onToast = onToast || (() => {});
    this.onPersistState = onPersistState || null;
    this.onVerifyReconnect = onVerifyReconnect || null;
    this.onVerifyHost = onVerifyHost || null;

    this.roomState = null;
    this.gameState = null;
    this.pendingRequests = new Map(); // peerId -> { peerId, clientId, nickname, requestId, peerProof }
    this.lastActionAt = new Map(); // playerId -> timestamp
    this.highestStateVersion = 0;
    this.hostAuthVerified = false;
    this._hostAuthEpoch = 0;
  }

  resetHostVerification() {
    this._hostAuthEpoch += 1;
    this.hostAuthVerified = false;
  }

  initHostRoom({ roomCode, hostId, hostNickname, mode }) {
    this.roomState = {
      roomCode,
      hostId,
      mode, // 'video' | 'normal'
      status: 'LOBBY', // 'LOBBY' | 'PLAYING'
      players: [
        {
          id: hostId,
          peerId: toPeerRoomId(roomCode),
          name: sanitizeNickname(hostNickname, 'Host'),
          color: 'red',
          isHost: true,
          connected: true,
        },
      ],
    };
    this.gameState = null;
    this.pendingRequests.clear();
    this._emitUpdate();
  }

  restoreHostSession({ roomState, gameState }) {
    this.roomState = cloneState(roomState);
    this.gameState = gameState ? cloneState(gameState) : null;
    this.highestStateVersion = this.gameState?.stateVersion || 0;
    this.pendingRequests.clear();
    this._emitUpdate();
  }

  _assignColors() {
    const count = Math.max(2, this.roomState.players.length);
    const palette = PLAYER_COUNT_COLORS[count] || PLAYER_COUNT_COLORS[4];
    this.roomState.players.forEach((p, idx) => {
      p.color = palette[idx];
    });
  }

  handleIncomingMessage(fromPeerId, msg) {
    if (this.mp.isHost) {
      this._handleHostMessage(fromPeerId, msg);
    } else {
      this._handleClientMessage(msg);
    }
  }

  _handleHostMessage(fromPeerId, msg) {
    if (msg.type === 'JOIN_REQUEST') {
      const { clientId, nickname } = msg;

      // Reconnection check for existing player
      const existing = this.roomState.players.find((p) => p.id === clientId);
      if (existing) {
        const completeReconnect = (hostAuth = null) => {
          existing.peerId = fromPeerId;
          existing.connected = true;
          this.mp.sendToPeer(fromPeerId, {
            type: 'JOIN_APPROVED',
            roomState: this.roomState,
            gameState: this.gameState,
            supabaseRoomId: hostAuth?.supabaseRoomId || null,
            hostProof: hostAuth?.hostProof || null,
          });
          this._broadcastRoomState();
          this.onToast(`${existing.name} reconnected.`, 'success');
          this._emitUpdate();
        };

        if (this.onVerifyReconnect) {
          Promise.resolve(
            this.onVerifyReconnect({
              peerId: fromPeerId,
              clientId,
              requestId: msg.requestId || null,
              proof: msg.peerProof || null,
              existing,
            })
          )
            .then((res) => {
              if (!res?.ok) {
                this.mp.sendToPeer(fromPeerId, {
                  type: 'JOIN_REJECTED',
                  reason: res?.reason || 'Reconnection identity verification failed.',
                });
                setTimeout(() => this.mp.closePeerConnection(fromPeerId), 200);
                return;
              }
              completeReconnect({
                supabaseRoomId: res.supabaseRoomId || null,
                hostProof: res.hostProof || null,
              });
            })
            .catch(() => {
              this.mp.sendToPeer(fromPeerId, {
                type: 'JOIN_REJECTED',
                reason: 'Reconnection identity verification failed.',
              });
              setTimeout(() => this.mp.closePeerConnection(fromPeerId), 200);
            });
          return;
        }

        completeReconnect();
        return;
      }

      if (this.roomState.status !== 'LOBBY') {
        this.mp.sendToPeer(fromPeerId, {
          type: 'JOIN_REJECTED',
          reason: 'Game is already in progress.',
        });
        setTimeout(() => this.mp.closePeerConnection(fromPeerId), 200);
        return;
      }

      if (this.roomState.players.length >= MAX_PLAYERS) {
        this.mp.sendToPeer(fromPeerId, {
          type: 'JOIN_REJECTED',
          reason: 'Room is full (max 4 players).',
        });
        setTimeout(() => this.mp.closePeerConnection(fromPeerId), 200);
        return;
      }

      this.pendingRequests.set(fromPeerId, {
        peerId: fromPeerId,
        clientId,
        nickname: sanitizeNickname(nickname, 'Player'),
        requestId: msg.requestId || null,
        peerProof: msg.peerProof || null,
      });
      this.onToast(`${sanitizeNickname(nickname)} wants to join.`);
      this._emitUpdate();
      return;
    }

    if (msg.type === 'LEAVE_ROOM') {
      const idx = this.roomState.players.findIndex((p) => p.peerId === fromPeerId && !p.isHost);
      if (idx !== -1) {
        const [removed] = this.roomState.players.splice(idx, 1);
        if (this.roomState.status === 'LOBBY') {
          this._assignColors();
        }
        this.onToast(`${removed.name} left the room.`);
        this._broadcastRoomState();
        this._emitUpdate();
      }
      this.mp.closePeerConnection(fromPeerId);
      return;
    }

    if (msg.type === 'PLAYER_ACTION') {
      const player = this.roomState.players.find((p) => p.peerId === fromPeerId);
      if (!player) return;

      const now = Date.now();
      const prev = this.lastActionAt.get(player.id) || 0;
      if (now - prev < RATE_LIMITS.MIN_ACTION_INTERVAL_MS) return;
      this.lastActionAt.set(player.id, now);

      this.processPlayerAction(player.id, msg.action, msg.tokenIndex);
    }
  }

  _handleClientMessage(msg) {
    if (msg.type === 'JOIN_REJECTED') {
      this.onJoinRejected(msg.reason || 'Join request rejected.');
      return;
    }

    if (msg.type === 'KICK_PLAYER') {
      this.onKicked(msg.reason || 'You were removed by the host.');
      return;
    }

    if (msg.type === 'JOIN_APPROVED') {
      const applyJoinApproved = () => {
        this.hostAuthVerified = true;
        this.roomState = msg.roomState;
        if (msg.gameState) {
          this.gameState = msg.gameState;
          this.highestStateVersion = msg.gameState.stateVersion || 0;
        }
        this._emitUpdate();
      };

      if (this.onVerifyHost) {
        this._hostAuthEpoch += 1;
        const authEpoch = this._hostAuthEpoch;
        const expectedConn = this.mp?.hostConn || null;
        this.hostAuthVerified = false;
        const actualHostPeerId = this.mp?.hostConn?.peer || this.mp?.hostPeerId || null;
        const actualGuestPeerId = this.mp?.localPeerId || null;
        Promise.resolve(
          this.onVerifyHost({
            hostPeerId: actualHostPeerId,
            guestPeerId: actualGuestPeerId,
            supabaseRoomId: msg.supabaseRoomId || null,
            hostProof: msg.hostProof || null,
          })
        )
          .then((res) => {
            if (authEpoch !== this._hostAuthEpoch || (expectedConn && this.mp?.hostConn !== expectedConn)) {
              return; // Stale verification cannot authorize a replacement connection
            }
            if (!res?.ok) {
              this.hostAuthVerified = false;
              this.mp?.destroy?.();
              this.onJoinRejected(res?.reason || 'Host identity verification failed.');
              return;
            }
            applyJoinApproved();
          })
          .catch(() => {
            if (authEpoch !== this._hostAuthEpoch || (expectedConn && this.mp?.hostConn !== expectedConn)) {
              return;
            }
            this.hostAuthVerified = false;
            this.mp?.destroy?.();
            this.onJoinRejected('Host identity verification failed.');
          });
        return;
      }

      applyJoinApproved();
      return;
    }

    if (msg.type === 'ROOM_STATE') {
      if (this.onVerifyHost && !this.hostAuthVerified) {
        return; // Fail closed: ignore room state before host identity is verified
      }
      this.roomState = msg.roomState;
      this._emitUpdate();
      return;
    }

    if (msg.type === 'GAME_STATE') {
      if (this.onVerifyHost && !this.hostAuthVerified) {
        return; // Fail closed: ignore game state before host identity is verified
      }
      if (msg.stateVersion <= this.highestStateVersion) {
        return; // Ignore stale or duplicate state
      }
      this.highestStateVersion = msg.stateVersion;
      this.gameState = msg.gameState;
      this._emitUpdate();
    }
  }

  approveJoin(peerId, hostAuth = null) {
    if (!this.mp.isHost) return;
    const req = this.pendingRequests.get(peerId);
    if (!req) return;
    this.pendingRequests.delete(peerId);

    if (this.roomState.players.length >= MAX_PLAYERS || this.roomState.status !== 'LOBBY') {
      this.mp.sendToPeer(peerId, { type: 'JOIN_REJECTED', reason: 'Room is no longer available.' });
      this.mp.closePeerConnection(peerId);
      this._emitUpdate();
      return;
    }

    this.roomState.players.push({
      id: req.clientId,
      peerId: req.peerId,
      requestId: req.requestId || null,
      name: req.nickname,
      color: 'blue',
      isHost: false,
      connected: true,
    });
    this._assignColors();

    this.mp.sendToPeer(peerId, {
      type: 'JOIN_APPROVED',
      roomState: this.roomState,
      gameState: this.gameState,
      supabaseRoomId: hostAuth?.supabaseRoomId || null,
      hostProof: hostAuth?.hostProof || null,
    });
    this._broadcastRoomState();
    this._emitUpdate();
  }

  rejectJoin(peerId, reason = 'Host declined your join request.') {
    if (!this.mp.isHost) return;
    this.pendingRequests.delete(peerId);
    this.mp.sendToPeer(peerId, { type: 'JOIN_REJECTED', reason });
    setTimeout(() => this.mp.closePeerConnection(peerId), 200);
    this._emitUpdate();
  }

  kickPlayer(playerId) {
    if (!this.mp.isHost || !this.roomState) return;
    const idx = this.roomState.players.findIndex((p) => p.id === playerId && !p.isHost);
    if (idx === -1) return;
    const [removed] = this.roomState.players.splice(idx, 1);
    this.mp.sendToPeer(removed.peerId, { type: 'KICK_PLAYER', reason: 'Removed by host.' });
    setTimeout(() => this.mp.closePeerConnection(removed.peerId), 200);
    if (this.roomState.status === 'LOBBY') {
      this._assignColors();
    }
    this._broadcastRoomState();
    this._emitUpdate();
  }

  handlePeerDisconnected(peerId) {
    if (this.pendingRequests.has(peerId)) {
      this.pendingRequests.delete(peerId);
      this._emitUpdate();
      return;
    }
    if (!this.roomState) return;
    const player = this.roomState.players.find((p) => p.peerId === peerId);
    if (player) {
      player.connected = false;
      this.onToast(`${player.name} disconnected.`, 'error');
      if (this.mp.isHost) {
        this._broadcastRoomState();
      }
      this._emitUpdate();
    }
  }

  startGame() {
    if (!this.mp.isHost || !this.roomState) return;
    if (this.roomState.players.length < MIN_PLAYERS) return;
    this._assignColors();
    this.roomState.status = 'PLAYING';
    this.gameState = createGameState(this.roomState.players);
    this.highestStateVersion = this.gameState.stateVersion;
    this._broadcastRoomState();
    this._broadcastGameState();
    this._emitUpdate();
  }

  processPlayerAction(playerId, action, tokenIndex = null) {
    if (!this.mp.isHost) {
      this.mp.sendToHost({ type: 'PLAYER_ACTION', action, tokenIndex });
      return;
    }

    if (action === 'PLAY_AGAIN') {
      if (this.roomState.hostId !== playerId) return;
      const nextVersion = (this.highestStateVersion || 0) + 1;
      this.gameState = createGameState(this.roomState.players);
      this.gameState.stateVersion = nextVersion;
      this.highestStateVersion = nextVersion;
      this._broadcastGameState();
      this._emitUpdate();
      return;
    }

    if (!this.gameState) return;

    let result;
    if (action === 'ROLL') {
      result = rollDice(this.gameState, playerId);
    } else if (action === 'MOVE') {
      result = moveToken(this.gameState, playerId, tokenIndex);
    } else {
      return;
    }

    if (!result.ok) return;
    this.gameState = result.state;
    this.highestStateVersion = this.gameState.stateVersion;
    this._broadcastGameState();
    this._emitUpdate();
  }

  _broadcastRoomState() {
    this.mp.broadcast({ type: 'ROOM_STATE', roomState: cloneState(this.roomState) });
  }

  _broadcastGameState() {
    this.mp.broadcast({
      type: 'GAME_STATE',
      stateVersion: this.gameState.stateVersion,
      gameState: cloneState(this.gameState),
    });
    if (this.mp.isHost && this.onPersistState && this.gameState) {
      this.onPersistState(this.gameState);
    }
  }

  _emitUpdate() {
    this.onStateUpdated({
      roomState: this.roomState,
      gameState: this.gameState,
      pendingRequests: Array.from(this.pendingRequests.values()),
    });
  }
}
