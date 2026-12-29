import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateIncomingMessage } from '../js/multiplayer.js';
import { RoomManager } from '../js/room-manager.js';

function createMockMultiplayer(isHost = true) {
  const sent = [];
  const broadcasts = [];
  const closed = [];
  return {
    isHost,
    sent,
    broadcasts,
    closed,
    sendToPeer(peerId, payload) {
      sent.push({ peerId, payload });
    },
    sendToHost(payload) {
      sent.push({ peerId: 'HOST', payload });
    },
    broadcast(payload) {
      broadcasts.push(payload);
    },
    closePeerConnection(peerId) {
      closed.push(peerId);
    },
  };
}

describe('Multiplayer Protocol & RoomManager', () => {
  it('validates incoming messages and rejects malformed payloads', () => {
    assert.equal(validateIncomingMessage(null).valid, false);
    assert.equal(validateIncomingMessage({ type: 'HACK', eventId: '12345' }).valid, false);
    assert.equal(
      validateIncomingMessage({ type: 'PLAYER_ACTION', eventId: 'evt_1234', action: 'MOVE', tokenIndex: 9 }).valid,
      false
    );
    assert.equal(
      validateIncomingMessage({ type: 'PLAYER_ACTION', eventId: 'evt_1234', action: 'MOVE', tokenIndex: 2 }).valid,
      true
    );
  });

  it('supports 2-4 player room joining, host approval, rejection when full, and game start', () => {
    const mp = createMockMultiplayer(true);
    const rm = new RoomManager({ multiplayer: mp });
    rm.initHostRoom({
      roomCode: '482719',
      hostId: 'host_1',
      hostNickname: 'Host',
      mode: 'normal',
    });

    // 3 players request to join
    rm.handleIncomingMessage('peer_2', { type: 'JOIN_REQUEST', eventId: 'e1', clientId: 'c2', nickname: 'Bob' });
    rm.handleIncomingMessage('peer_3', { type: 'JOIN_REQUEST', eventId: 'e2', clientId: 'c3', nickname: 'Cara' });
    rm.handleIncomingMessage('peer_4', { type: 'JOIN_REQUEST', eventId: 'e3', clientId: 'c4', nickname: 'Dan' });
    assert.equal(rm.pendingRequests.size, 3);

    rm.approveJoin('peer_2');
    rm.approveJoin('peer_3');
    rm.approveJoin('peer_4');
    assert.equal(rm.roomState.players.length, 4);

    // 5th player rejected because room is full
    rm.handleIncomingMessage('peer_5', { type: 'JOIN_REQUEST', eventId: 'e4', clientId: 'c5', nickname: 'Eve' });
    assert.equal(mp.sent.at(-1).payload.type, 'JOIN_REJECTED');

    // Start game
    rm.startGame();
    assert.equal(rm.roomState.status, 'PLAYING');
    assert.equal(rm.gameState.players.length, 4);

    // Host rolls dice
    rm.processPlayerAction('host_1', 'ROLL');
    assert.ok(rm.gameState.stateVersion >= 2);
  });

  it('ignores stale/duplicate GAME_STATE versions on client', () => {
    const mp = createMockMultiplayer(false);
    const rm = new RoomManager({ multiplayer: mp });
    rm.handleIncomingMessage('HOST', {
      type: 'GAME_STATE',
      eventId: 'e1',
      stateVersion: 5,
      gameState: { stateVersion: 5, phase: 'ROLL', players: [] },
    });
    assert.equal(rm.gameState.stateVersion, 5);

    // Older stateVersion 4 must be ignored
    rm.handleIncomingMessage('HOST', {
      type: 'GAME_STATE',
      eventId: 'e2',
      stateVersion: 4,
      gameState: { stateVersion: 4, phase: 'FINISHED', players: [] },
    });
    assert.equal(rm.gameState.stateVersion, 5);
    assert.equal(rm.gameState.phase, 'ROLL');
  });

  it('supports player reconnection with same clientId', () => {
    const mp = createMockMultiplayer(true);
    const rm = new RoomManager({ multiplayer: mp });
    rm.initHostRoom({
      roomCode: '482719',
      hostId: 'host_1',
      hostNickname: 'Host',
      mode: 'normal',
    });
    rm.handleIncomingMessage('peer_2', { type: 'JOIN_REQUEST', eventId: 'e1', clientId: 'c2', nickname: 'Bob' });
    rm.approveJoin('peer_2');
    rm.startGame();

    rm.handlePeerDisconnected('peer_2');
    assert.equal(rm.roomState.players[1].connected, false);

    // Reconnects on new peerId 'peer_2_new' with same clientId 'c2'
    rm.handleIncomingMessage('peer_2_new', { type: 'JOIN_REQUEST', eventId: 'e2', clientId: 'c2', nickname: 'Bob' });
    assert.equal(rm.roomState.players[1].connected, true);
    assert.equal(rm.roomState.players[1].peerId, 'peer_2_new');
    assert.equal(mp.sent.at(-1).payload.type, 'JOIN_APPROVED');
  });

  it('distinguishes intentional LEAVE_ROOM from temporary disconnection without deleting the room', () => {
    const mp = createMockMultiplayer(true);
    const rm = new RoomManager({ multiplayer: mp });
    rm.initHostRoom({
      roomCode: '482719',
      hostId: 'host_1',
      hostNickname: 'Host',
      mode: 'normal',
    });
    rm.handleIncomingMessage('peer_2', { type: 'JOIN_REQUEST', eventId: 'e1', clientId: 'c2', nickname: 'Bob' });
    rm.approveJoin('peer_2');
    assert.equal(rm.roomState.players.length, 2);

    // Guest sends LEAVE_ROOM -> removed cleanly, host room remains intact
    rm.handleIncomingMessage('peer_2', { type: 'LEAVE_ROOM', eventId: 'e2' });
    assert.equal(rm.roomState.players.length, 1);
    assert.equal(rm.roomState.players[0].id, 'host_1');
  });
});
