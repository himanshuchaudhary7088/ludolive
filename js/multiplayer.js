import { PEER_CONFIG, RATE_LIMITS } from './config.js';
import { generateId, RateLimiter, sanitizeNickname, toPeerRoomId } from './utils.js';

export const ALLOWED_MSG_TYPES = new Set([
  'JOIN_REQUEST',
  'JOIN_APPROVED',
  'JOIN_REJECTED',
  'ROOM_STATE',
  'GAME_STATE',
  'PLAYER_ACTION',
  'KICK_PLAYER',
  'LEAVE_ROOM',
  'PING',
]);

/**
 * Validates structure and types of an incoming PeerJS DataConnection message.
 */
export function validateIncomingMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return { valid: false, error: 'Message must be an object' };
  }
  if (typeof msg.type !== 'string' || !ALLOWED_MSG_TYPES.has(msg.type)) {
    return { valid: false, error: 'Unknown message type' };
  }
  if (typeof msg.eventId !== 'string' || msg.eventId.length < 4 || msg.eventId.length > 80) {
    return { valid: false, error: 'Invalid eventId' };
  }
  if (msg.type === 'JOIN_REQUEST') {
    if (typeof msg.clientId !== 'string' || msg.clientId.length < 4) {
      return { valid: false, error: 'Invalid clientId' };
    }
    if (typeof msg.nickname !== 'string') {
      return { valid: false, error: 'Invalid nickname' };
    }
    if (msg.peerProof !== undefined && msg.peerProof !== null && (typeof msg.peerProof !== 'string' || msg.peerProof.length > 160)) {
      return { valid: false, error: 'Invalid peerProof' };
    }
  }
  if (msg.type === 'PLAYER_ACTION') {
    if (!['ROLL', 'MOVE', 'PLAY_AGAIN'].includes(msg.action)) {
      return { valid: false, error: 'Invalid action' };
    }
    if (msg.action === 'MOVE' && (!Number.isInteger(msg.tokenIndex) || msg.tokenIndex < 0 || msg.tokenIndex > 3)) {
      return { valid: false, error: 'Invalid tokenIndex' };
    }
  }
  if (msg.type === 'JOIN_APPROVED') {
    if (msg.hostProof !== undefined && msg.hostProof !== null && (typeof msg.hostProof !== 'string' || msg.hostProof.length > 160)) {
      return { valid: false, error: 'Invalid hostProof' };
    }
    if (msg.supabaseRoomId !== undefined && msg.supabaseRoomId !== null && (typeof msg.supabaseRoomId !== 'string' || msg.supabaseRoomId.length > 80)) {
      return { valid: false, error: 'Invalid supabaseRoomId' };
    }
  }
  if (msg.type === 'GAME_STATE') {
    if (!Number.isInteger(msg.stateVersion) || !msg.gameState || typeof msg.gameState !== 'object') {
      return { valid: false, error: 'Invalid GAME_STATE payload' };
    }
  }
  return { valid: true };
}

/**
 * PeerJS DataConnection & Peer lifecycle manager.
 */
export class MultiplayerClient {
  constructor({ onStatusChange, onMessage, onPeerDisconnected, onIncomingCall }) {
    this.peer = null;
    this.isHost = false;
    this.roomCode = null;
    this.localPeerId = null;
    this.connections = new Map(); // peerId -> DataConnection
    this.hostConn = null;
    this.seenEvents = new Set();
    this.rateLimiter = new RateLimiter(RATE_LIMITS.MAX_MESSAGES_PER_SEC);
    this.onStatusChange = onStatusChange || (() => {});
    this.onMessage = onMessage || (() => {});
    this.onPeerDisconnected = onPeerDisconnected || (() => {});
    this.onIncomingCall = onIncomingCall || (() => {});
    this._destroyed = false;
  }

  _rememberEvent(eventId) {
    if (this.seenEvents.has(eventId)) return false;
    this.seenEvents.add(eventId);
    if (this.seenEvents.size > 500) {
      const oldest = this.seenEvents.values().next().value;
      this.seenEvents.delete(oldest);
    }
    return true;
  }

  async initHost(roomCode) {
    this._destroyed = false;
    this.isHost = true;
    this.roomCode = roomCode;
    this.hostPeerId = toPeerRoomId(roomCode);
    return this._createPeer(this.hostPeerId);
  }

  async initClient(roomCode, clientId) {
    this._destroyed = false;
    this.isHost = false;
    this.roomCode = roomCode;
    this.hostPeerId = toPeerRoomId(roomCode);
    await this._createPeer(clientId);
    return this._connectToHost(this.hostPeerId);
  }

  _createPeer(peerId) {
    return new Promise((resolve, reject) => {
      if (typeof globalThis.Peer !== 'function') {
        reject(new Error('PeerJS library failed to load. Check internet connection.'));
        return;
      }

      this.onStatusChange('connecting');
      const peer = new globalThis.Peer(peerId, PEER_CONFIG);
      this.peer = peer;

      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Connection to PeerJS signaling server timed out.'));
        }
      }, 20000);

      peer.on('open', (id) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.localPeerId = id;
        this.onStatusChange('connected');
        resolve(id);
      });

      peer.on('connection', (conn) => {
        if (!this.isHost) {
          conn.close();
          return;
        }
        this._attachConnection(conn);
      });

      peer.on('call', (mediaCall) => {
        this.onIncomingCall(mediaCall);
      });

      peer.on('disconnected', () => {
        if (this._destroyed) return;
        this.onStatusChange('reconnecting');
        try {
          peer.reconnect();
        } catch {
          this.onStatusChange('disconnected');
        }
      });

      peer.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(err);
        } else {
          this.onStatusChange('disconnected');
        }
      });
    });
  }

  _connectToHost(roomCode) {
    return new Promise((resolve, reject) => {
      const conn = this.peer.connect(roomCode, { reliable: true });
      this.hostConn = conn;
      let settled = false;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Room not found or host is unreachable.'));
        }
      }, 10000);

      conn.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this._attachConnection(conn);
        resolve(conn);
      });

      conn.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(err);
        }
      });
    });
  }

  _attachConnection(conn) {
    const remoteId = conn.peer;
    this.connections.set(remoteId, conn);

    conn.on('data', (raw) => {
      if (!this.rateLimiter.allow(remoteId)) {
        return; // Drop excessive messages
      }
      const check = validateIncomingMessage(raw);
      if (!check.valid) return;
      if (!this._rememberEvent(raw.eventId)) return;

      // Sanitize nickname if present
      if (raw.type === 'JOIN_REQUEST') {
        raw.nickname = sanitizeNickname(raw.nickname);
      }

      this.onMessage(remoteId, raw, conn);
    });

    conn.on('close', () => {
      if (this.connections.get(remoteId) !== conn) return;
      this.connections.delete(remoteId);
      this.rateLimiter.remove(remoteId);
      if (!this.isHost && remoteId === this.hostPeerId) {
        this.onStatusChange('disconnected');
      }
      this.onPeerDisconnected(remoteId);
    });

    conn.on('error', () => {
      if (this.connections.get(remoteId) === conn) {
        this.connections.delete(remoteId);
      }
    });
  }

  sendToPeer(peerId, payload) {
    const conn = this.connections.get(peerId);
    if (conn && conn.open) {
      conn.send({ eventId: generateId('msg'), ...payload });
    }
  }

  sendToHost(payload) {
    if (this.hostConn && this.hostConn.open) {
      this.hostConn.send({ eventId: generateId('msg'), ...payload });
    }
  }

  broadcast(payload, excludePeerId = null) {
    const msg = { eventId: generateId('msg'), ...payload };
    for (const [peerId, conn] of this.connections.entries()) {
      if (peerId !== excludePeerId && conn.open) {
        conn.send(msg);
      }
    }
  }

  closePeerConnection(peerId) {
    const conn = this.connections.get(peerId);
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore
      }
      this.connections.delete(peerId);
    }
  }

  destroy() {
    this._destroyed = true;
    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.connections.clear();
    this.hostConn = null;
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
  }
}
