import { getColorMeta, EFFECT_DURATION_MS, MIN_PLAYERS, PLAYER_COLORS, PLAYER_COUNT_COLORS } from './config.js';
import {
  buildInviteLink,
  cryptoRandomInt,
  escapeHtml,
  generateId,
  generateRoomCode,
  getRoomFromUrl,
  isValidRoomCode,
  normalizeRoomCode,
  sanitizeNickname,
} from './utils.js';
import {
  clearMatchSnapshot,
  getOrCreateSessionClientId,
  loadMatchSnapshot,
  saveMatchSnapshot,
} from './storage.js';
import { createGameState, getAutoMoveToken, getCurrentPlayer, getLegalMoves, moveToken, rollDice } from './game-engine.js';
import { chooseBotMove } from './bot-ai.js';
import { BoardRenderer } from './board-renderer.js';
import { DiceUI } from './dice.js';
import { SoundManager } from './sound-manager.js';
import { MultiplayerClient } from './multiplayer.js';
import { RoomManager } from './room-manager.js';
import { VideoCallManager } from './video-call.js';
import { FaceEffectsManager } from './face-effects.js';

// ==================== DOM ELEMENTS ====================
const views = {
  home: document.getElementById('view-home'),
  lobby: document.getElementById('view-lobby'),
  game: document.getElementById('view-game'),
};

const el = {
  nickname: document.getElementById('input-nickname'),
  btnModeVideo: document.getElementById('btn-mode-video'),
  btnModeNormal: document.getElementById('btn-mode-normal'),
  btnCreateRoom: document.getElementById('btn-create-room'),
  roomCodeInput: document.getElementById('input-room-code'),
  btnJoinRoom: document.getElementById('btn-join-room'),
  homeStatus: document.getElementById('home-status'),

  lobbyRoomCode: document.getElementById('lobby-room-code'),
  lobbyConnStatus: document.getElementById('lobby-conn-status'),
  btnCopyCode: document.getElementById('btn-copy-code'),
  btnCopyLink: document.getElementById('btn-copy-link'),
  lobbyModeBadge: document.getElementById('lobby-mode-badge'),
  lobbyPlayerCount: document.getElementById('lobby-player-count'),
  lobbyPlayersList: document.getElementById('lobby-players-list'),
  lobbyPendingSection: document.getElementById('lobby-pending-section'),
  lobbyPendingList: document.getElementById('lobby-pending-list'),
  btnLeaveLobby: document.getElementById('btn-leave-lobby'),
  btnStartGame: document.getElementById('btn-start-game'),
  lobbyWaitMsg: document.getElementById('lobby-wait-msg'),

  gameRoomCode: document.getElementById('game-room-code'),
  gameConnStatus: document.getElementById('game-conn-status'),
  btnSoundToggle: document.getElementById('btn-sound-toggle'),
  inputVolume: document.getElementById('input-volume'),
  btnEffectsToggle: document.getElementById('btn-effects-toggle'),
  videoControls: document.getElementById('video-controls'),
  btnCamToggle: document.getElementById('btn-cam-toggle'),
  btnMicToggle: document.getElementById('btn-mic-toggle'),
  btnCamSwitch: document.getElementById('btn-cam-switch'),
  btnLeaveCall: document.getElementById('btn-leave-call'),
  btnRestartBot: document.getElementById('btn-restart-bot'),
  btnLeaveGame: document.getElementById('btn-leave-game'),

  botColorPicker: document.getElementById('bot-color-picker'),
  botCountPicker: document.getElementById('bot-count-picker'),
  botDiffPicker: document.getElementById('bot-diff-picker'),
  btnStartComputer: document.getElementById('btn-start-computer'),

  ppCountPicker: document.getElementById('pp-count-picker'),
  ppPlayersSetup: document.getElementById('pp-players-setup'),
  btnStartPassPlay: document.getElementById('btn-start-pass-play'),
  footerYear: document.getElementById('footer-year'),

  dicePanel: document.getElementById('dice-panel'),
  ppTopDiceRow: document.getElementById('pp-top-dice-row'),
  ppBottomDiceRow: document.getElementById('pp-bottom-dice-row'),

  modalReconnect: document.getElementById('modal-reconnecting'),
  reconnectTitle: document.getElementById('reconnect-title'),
  reconnectSubtitle: document.getElementById('reconnect-subtitle'),
  btnReconnectCancel: document.getElementById('btn-reconnect-cancel'),

  modalExitConfirm: document.getElementById('modal-exit-confirm'),
  btnExitContinue: document.getElementById('btn-exit-continue'),
  btnExitEnd: document.getElementById('btn-exit-end'),

  btnInstallApp: document.getElementById('btn-install-app'),
  modalIosInstall: document.getElementById('modal-ios-install'),
  btnIosClose: document.getElementById('btn-ios-close'),

  panelsGroupA: document.getElementById('panels-group-a'),
  panelsGroupB: document.getElementById('panels-group-b'),
  ludoBoard: document.getElementById('ludo-board'),
  btnRollDice: document.getElementById('btn-roll-dice'),
  diceFace: document.getElementById('dice-face'),
  turnColorDot: document.getElementById('turn-color-dot'),
  turnText: document.getElementById('turn-text'),

  modalWinner: document.getElementById('modal-winner'),
  winnerTitle: document.getElementById('winner-title'),
  winnerSubtitle: document.getElementById('winner-subtitle'),
  btnPlayAgain: document.getElementById('btn-play-again'),
  btnWinnerLeave: document.getElementById('btn-winner-leave'),
  toastContainer: document.getElementById('toast-container'),
};

// ==================== STATE & SERVICES ====================
let selectedMode = 'video';
const localClientId = getOrCreateSessionClientId(generateId);
let lastProcessedEventId = null;
let isAnimating = false;
let animationEpoch = 0;
let latestRenderedRoom = null;
let latestRenderedGame = null;
let autoMoveTimer = null;
let onlineNickname = 'Player';

// Computer Mode & Pass & Play Mode state
let isComputerMode = false;
let isPassAndPlayMode = false;
const botConfig = { color: 'red', count: 1, difficulty: 'medium' };
let computerRoomState = null;
let computerGameState = null;
const botTimers = new Set();

const ppConfig = {
  count: 2,
  players: [
    { name: 'Player 1', color: 'red' },
    { name: 'Player 2', color: 'yellow' },
    { name: 'Player 3', color: 'green' },
    { name: 'Player 4', color: 'blue' },
  ],
};
let passPlayRoomState = null;
let passPlayGameState = null;

function isOfflineLocalMode() {
  return isComputerMode || isPassAndPlayMode;
}

function getActiveLocalPlayerId(gameState) {
  if (isPassAndPlayMode && gameState) {
    return getCurrentPlayer(gameState)?.id || localClientId;
  }
  return localClientId;
}

const sound = new SoundManager();
const faceEffects = new FaceEffectsManager();
const diceUI = new DiceUI(el.btnRollDice, el.diceFace, el.turnColorDot, el.turnText);
const ppDiceControllers = new Map(); // color -> { slotEl, btnEl, labelEl, diceUI }

let multiplayer = null;
let roomManager = null;
let boardRenderer = null;
const playerPanelRefs = new Map(); // playerId -> { panel, mediaBox, videoEl, avatarEl, overlayEl, scoreEl }

function showToast(message, variant = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${variant}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

const videoCall = new VideoCallManager({
  onRemoteStream: (remotePeerId, stream) => {
    attachStreamByPeerId(remotePeerId, stream);
  },
  onRemoteStreamEnded: (remotePeerId) => {
    attachStreamByPeerId(remotePeerId, null);
  },
  onLocalStreamChange: (stream) => {
    attachStreamToPlayer(localClientId, stream, true);
  },
  onToast: showToast,
});

// ==================== VIEW & STATUS HELPERS ====================
function switchView(name) {
  Object.entries(views).forEach(([k, v]) => {
    v.classList.toggle('active', k === name);
  });
  if (name === 'game' && globalThis.history?.state?.view !== 'game') {
    try {
      globalThis.history.pushState({ view: 'game' }, '');
    } catch {
      // ignore
    }
  }
}

function setHomeStatus(msg, isError = false) {
  el.homeStatus.textContent = msg;
  el.homeStatus.classList.toggle('error', isError);
}

function updateConnectionStatus(status) {
  const targets = [el.lobbyConnStatus, el.gameConnStatus];
  for (const pill of targets) {
    pill.classList.remove('conn-connected', 'conn-connecting', 'conn-disconnected');
    const textEl = pill.querySelector('.conn-text');
    if (status === 'connected') {
      pill.classList.add('conn-connected');
      textEl.textContent = 'Connected';
    } else if (status === 'connecting' || status === 'reconnecting') {
      pill.classList.add('conn-connecting');
      textEl.textContent = status === 'reconnecting' ? 'Reconnecting...' : 'Connecting...';
    } else {
      pill.classList.add('conn-disconnected');
      textEl.textContent = 'Disconnected';
    }
  }
}

// ==================== INITIALIZE SESSION ====================
function createSessionManagers() {
  multiplayer = new MultiplayerClient({
    onStatusChange: updateConnectionStatus,
    onMessage: (fromPeerId, msg) => roomManager.handleIncomingMessage(fromPeerId, msg),
    onPeerDisconnected: (peerId) => roomManager.handlePeerDisconnected(peerId),
    onIncomingCall: (call) => videoCall.handleIncomingCall(call),
  });

  roomManager = new RoomManager({
    multiplayer,
    onStateUpdated: handleStateUpdated,
    onKicked: (reason) => {
      showToast(reason, 'error');
      leaveRoom();
    },
    onJoinRejected: (reason) => {
      setHomeStatus(reason, true);
      leaveRoom();
    },
    onToast: showToast,
  });

  if (!boardRenderer) {
    boardRenderer = new BoardRenderer(el.ludoBoard, (tokenIndex) => {
      if (isAnimating) return;
      sound.unlock();
      if (isComputerMode) {
        handleHumanComputerMove(tokenIndex);
      } else if (isPassAndPlayMode) {
        handlePassPlayMove(tokenIndex);
      } else {
        roomManager.processPlayerAction(localClientId, 'MOVE', tokenIndex);
      }
    });
  }
}

function clearBotTimers() {
  if (autoMoveTimer) {
    clearTimeout(autoMoveTimer);
    autoMoveTimer = null;
  }
  for (const t of botTimers) {
    clearTimeout(t);
  }
  botTimers.clear();
}

function leaveRoom(clearSaved = true) {
  animationEpoch += 1;
  isAnimating = false;
  clearBotTimers();
  if (clearSaved) clearMatchSnapshot();
  isComputerMode = false;
  isPassAndPlayMode = false;
  computerRoomState = null;
  computerGameState = null;
  passPlayRoomState = null;
  passPlayGameState = null;
  latestRenderedRoom = null;
  latestRenderedGame = null;
  faceEffects.clearAll();
  videoCall.leaveCall();
  if (multiplayer) {
    if (clearSaved && !multiplayer.isHost) {
      try {
        multiplayer.sendToHost({ type: 'LEAVE_ROOM' });
      } catch {
        // ignore
      }
    }
    multiplayer.destroy();
    multiplayer = null;
  }
  roomManager = null;
  playerPanelRefs.clear();
  el.panelsGroupA.innerHTML = '';
  el.panelsGroupB.innerHTML = '';
  el.modalWinner.classList.add('hidden');
  el.modalReconnect.classList.add('hidden');
  el.modalExitConfirm?.classList.add('hidden');
  el.gameConnStatus.classList.remove('hidden');
  el.btnRestartBot.classList.add('hidden');
  switchView('home');
}

function persistCurrentMatch() {
  if (isComputerMode && computerGameState) {
    saveMatchSnapshot({
      mode: 'computer',
      botConfig: { ...botConfig },
      roomState: computerRoomState,
      gameState: computerGameState,
      lastProcessedEventId,
    });
    return;
  }
  if (isPassAndPlayMode && passPlayGameState) {
    saveMatchSnapshot({
      mode: 'passplay',
      ppConfig: { count: ppConfig.count, players: ppConfig.players.map((p) => ({ ...p })) },
      roomState: passPlayRoomState,
      gameState: passPlayGameState,
      lastProcessedEventId,
    });
    return;
  }
  if (roomManager?.roomState) {
    saveMatchSnapshot({
      mode: 'online',
      isHost: Boolean(multiplayer?.isHost),
      roomCode: roomManager.roomState.roomCode,
      callMode: roomManager.roomState.mode,
      nickname: onlineNickname,
      roomState: roomManager.roomState,
      gameState: roomManager.gameState,
      lastProcessedEventId,
    });
  }
}

// ==================== CREATE / JOIN ROOM ====================
async function handleCreateRoom() {
  sound.unlock();
  const nickname = sanitizeNickname(el.nickname.value, 'Host');
  el.nickname.value = nickname;
  onlineNickname = nickname;
  clearMatchSnapshot();

  el.btnCreateRoom.disabled = true;
  el.btnJoinRoom.disabled = true;
  setHomeStatus('Creating private room...');

  try {
    createSessionManagers();
    if (selectedMode === 'video') {
      await videoCall.startLocalMedia();
      const multiCam = await videoCall.hasMultipleCameras();
      el.btnCamSwitch.classList.toggle('hidden', !multiCam);
    }

    let roomCode = generateRoomCode();
    let created = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await multiplayer.initHost(roomCode);
        created = true;
        break;
      } catch (err) {
        if (err?.type === 'unavailable-id' && attempt < 4) {
          multiplayer.destroy();
          createSessionManagers();
          roomCode = generateRoomCode();
          continue;
        }
        throw err;
      }
    }

    if (!created) {
      throw new Error('Could not allocate a unique room code. Please try again.');
    }

    roomManager.initHostRoom({
      roomCode,
      hostId: localClientId,
      hostNickname: nickname,
      mode: selectedMode,
    });

    setHomeStatus('');
    switchView('lobby');
  } catch (err) {
    setHomeStatus(err?.message || 'Failed to create room.', true);
    leaveRoom();
  } finally {
    el.btnCreateRoom.disabled = false;
    el.btnJoinRoom.disabled = false;
  }
}

async function handleJoinRoom() {
  sound.unlock();
  const nickname = sanitizeNickname(el.nickname.value, 'Player');
  el.nickname.value = nickname;
  onlineNickname = nickname;
  clearMatchSnapshot();
  const roomCode = normalizeRoomCode(el.roomCodeInput.value);

  if (!isValidRoomCode(roomCode)) {
    setHomeStatus('Enter a valid 6-digit room code (e.g. 482719).', true);
    return;
  }

  el.btnCreateRoom.disabled = true;
  el.btnJoinRoom.disabled = true;
  setHomeStatus('Connecting to room...');

  try {
    createSessionManagers();
    if (selectedMode === 'video') {
      await videoCall.startLocalMedia();
      const multiCam = await videoCall.hasMultipleCameras();
      el.btnCamSwitch.classList.toggle('hidden', !multiCam);
    }

    await multiplayer.initClient(roomCode, localClientId);
    setHomeStatus('Waiting for host approval...');
    multiplayer.sendToHost({
      type: 'JOIN_REQUEST',
      clientId: localClientId,
      nickname,
    });
  } catch (err) {
    setHomeStatus(err?.message || 'Could not join room.', true);
    leaveRoom();
  } finally {
    el.btnCreateRoom.disabled = false;
    el.btnJoinRoom.disabled = false;
  }
}

// ==================== RENDERING: LOBBY & GAME ====================
function handleStateUpdated({ roomState, gameState, pendingRequests }) {
  if (!roomState) return;
  el.modalReconnect.classList.add('hidden');
  persistCurrentMatch();

  // Update approved peer list for WebRTC media security
  const approvedPeers = roomState.players
    .filter((p) => p.id !== localClientId)
    .map((p) => p.peerId);
  videoCall.setApprovedPeers(approvedPeers);

  // Initiate media calls to approved peers in Video Call Mode
  if (roomState.mode === 'video' && videoCall.inCall && multiplayer?.peer) {
    for (const peerId of approvedPeers) {
      videoCall.callPeer(multiplayer.peer, peerId);
    }
  }

  if (roomState.status === 'LOBBY') {
    switchView('lobby');
    renderLobby(roomState, pendingRequests);
  } else if (roomState.status === 'PLAYING' && gameState) {
    switchView('game');
    renderGame(roomState, gameState);
  }
}

function renderLobby(roomState, pendingRequests) {
  el.lobbyRoomCode.textContent = roomState.roomCode;
  el.lobbyModeBadge.textContent = roomState.mode === 'video' ? 'Video Call Mode' : 'Normal Mode';
  el.lobbyPlayerCount.textContent = String(roomState.players.length);

  el.lobbyPlayersList.innerHTML = '';
  for (const p of roomState.players) {
    const li = document.createElement('li');
    li.className = 'player-row';
    const colorHex = getColorMeta(p.color, roomState.mode !== 'video').hex;
    li.innerHTML = `
      <div class="player-row-left">
        <span class="color-swatch" style="background:${colorHex}"></span>
        <span>${escapeHtml(p.name)}</span>
        ${p.isHost ? '<span class="host-tag">Host</span>' : ''}
      </div>
    `;
    if (multiplayer?.isHost && !p.isHost) {
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'btn btn-xs btn-danger-outline';
      kickBtn.textContent = 'Remove';
      kickBtn.addEventListener('click', () => roomManager.kickPlayer(p.id));
      li.appendChild(kickBtn);
    }
    el.lobbyPlayersList.appendChild(li);
  }

  const isHost = Boolean(multiplayer?.isHost);
  el.btnStartGame.classList.toggle('hidden', !isHost);
  el.lobbyWaitMsg.classList.toggle('hidden', isHost);

  if (isHost) {
    const ready = roomState.players.length >= MIN_PLAYERS;
    el.btnStartGame.disabled = !ready;
    el.btnStartGame.textContent = ready
      ? `Start Game (${roomState.players.length} Players)`
      : 'Start Game (Need 2+ Players)';
  }

  if (isHost && pendingRequests.length > 0) {
    el.lobbyPendingSection.classList.remove('hidden');
    el.lobbyPendingList.innerHTML = '';
    for (const req of pendingRequests) {
      const li = document.createElement('li');
      li.className = 'pending-row';
      li.innerHTML = `<span>${escapeHtml(req.nickname)}</span>`;
      const actions = document.createElement('div');
      actions.className = 'pending-actions';

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'btn btn-xs btn-primary';
      approveBtn.textContent = 'Approve';
      approveBtn.addEventListener('click', () => roomManager.approveJoin(req.peerId));

      const rejectBtn = document.createElement('button');
      rejectBtn.type = 'button';
      rejectBtn.className = 'btn btn-xs btn-danger-outline';
      rejectBtn.textContent = 'Reject';
      rejectBtn.addEventListener('click', () => roomManager.rejectJoin(req.peerId));

      actions.append(approveBtn, rejectBtn);
      li.appendChild(actions);
      el.lobbyPendingList.appendChild(li);
    }
  } else {
    el.lobbyPendingSection.classList.add('hidden');
    el.lobbyPendingList.innerHTML = '';
  }
}

function ensurePlayerPanels(roomState, gameState) {
  const playerIds = gameState.players.map((p) => p.id).join(',');
  const existingIds = Array.from(playerPanelRefs.keys()).join(',');
  if (playerIds === existingIds) return;

  playerPanelRefs.clear();
  el.panelsGroupA.innerHTML = '';
  el.panelsGroupB.innerHTML = '';

  const isRichTheme = isOfflineLocalMode() || roomState.mode !== 'video';
  gameState.players.forEach((p, idx) => {
    const colorHex = getColorMeta(p.color, isRichTheme).hex;
    const panel = document.createElement('div');
    panel.className = 'player-panel';
    panel.style.setProperty('--panel-color', colorHex);

    const mediaBox = document.createElement('div');
    mediaBox.className = 'player-media';

    const videoEl = document.createElement('video');
    videoEl.className = 'player-video hidden';
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    if (p.id === localClientId) videoEl.muted = true;

    const avatarEl = document.createElement('div');
    avatarEl.className = 'player-avatar';
    avatarEl.style.background = colorHex;
    const isBot = Boolean(roomState.players.find((rp) => rp.id === p.id)?.isBot);
    if (isBot) {
      avatarEl.classList.add('robot-avatar');
      avatarEl.innerHTML = `
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <line x1="32" y1="8" x2="32" y2="16" stroke="#FFFDF9" stroke-width="3.5" stroke-linecap="round"/>
          <circle cx="32" cy="7" r="4" fill="#EFD18B"/>
          <rect x="14" y="16" width="36" height="30" rx="10" fill="#FFFDF9" opacity="0.95"/>
          <circle cx="25" cy="30" r="4" fill="#453B46"/>
          <circle cx="39" cy="30" r="4" fill="#453B46"/>
          <rect x="24" y="38" width="16" height="3.5" rx="2" fill="#453B46"/>
        </svg>
      `;
    } else {
      avatarEl.textContent = (p.name[0] || 'P').toUpperCase();
    }

    const overlayEl = document.createElement('div');
    overlayEl.className = 'face-overlay';

    const statusBadges = document.createElement('div');
    statusBadges.className = 'panel-status-badges hidden';
    if (p.id === localClientId && roomState.mode === 'video') {
      statusBadges.classList.remove('hidden');
      statusBadges.innerHTML = '<span class="panel-badge" data-badge="cam">📹</span><span class="panel-badge" data-badge="mic">🎤</span>';
    }

    mediaBox.append(videoEl, avatarEl, statusBadges, overlayEl);

    const footer = document.createElement('div');
    footer.className = 'player-footer';
    footer.innerHTML = `
      <div class="player-name-wrap">
        <span class="color-swatch" style="background:${colorHex}"></span>
        <span class="player-name">${escapeHtml(p.name)}${!isPassAndPlayMode && p.id === localClientId ? ' (You)' : ''}</span>
      </div>
      <span class="player-score">0/4</span>
    `;

    panel.append(mediaBox, footer);

    const targetGroup = idx < Math.ceil(gameState.players.length / 2) ? el.panelsGroupA : el.panelsGroupB;
    targetGroup.appendChild(panel);

    playerPanelRefs.set(p.id, {
      panel,
      mediaBox,
      videoEl,
      avatarEl,
      overlayEl,
      scoreEl: footer.querySelector('.player-score'),
    });
  });

  // Attach any already-active streams
  if (videoCall.localStream) {
    attachStreamToPlayer(localClientId, videoCall.localStream, true);
  }
  for (const roomPlayer of roomState.players) {
    const remote = videoCall.remoteStreams.get(roomPlayer.peerId);
    if (remote) {
      attachStreamToPlayer(roomPlayer.id, remote, false);
    }
  }
}

function attachStreamByPeerId(peerId, stream) {
  const player = roomManager?.roomState?.players.find((p) => p.peerId === peerId);
  if (player) {
    attachStreamToPlayer(player.id, stream, player.id === localClientId);
  }
}

function attachStreamToPlayer(playerId, stream, isLocal) {
  const ref = playerPanelRefs.get(playerId);
  if (!ref) return;
  if (stream) {
    ref.videoEl.srcObject = stream;
    ref.videoEl.muted = isLocal;
    ref.videoEl.classList.remove('hidden');
    ref.avatarEl.classList.add('hidden');
  } else {
    ref.videoEl.srcObject = null;
    ref.videoEl.classList.add('hidden');
    ref.avatarEl.classList.remove('hidden');
  }
}

function renderGame(roomState, gameState) {
  latestRenderedRoom = roomState;
  latestRenderedGame = gameState;
  if (isComputerMode) {
    el.gameRoomCode.textContent = `VS Computer (${botConfig.difficulty})`;
  } else if (isPassAndPlayMode) {
    el.gameRoomCode.textContent = 'Pass & Play';
  } else {
    el.gameRoomCode.textContent = roomState.roomCode;
  }
  el.videoControls.classList.toggle('hidden', isOfflineLocalMode() || roomState.mode !== 'video');
  el.gameConnStatus.classList.toggle('hidden', isOfflineLocalMode());
  el.btnRestartBot.classList.toggle('hidden', !isOfflineLocalMode());

  const isVideoLayout = !isOfflineLocalMode() && roomState.mode === 'video';
  const isRichTheme = !isVideoLayout;
  views.game.classList.toggle('mode-video', isVideoLayout);
  views.game.classList.toggle('mode-compact', !isVideoLayout);
  views.game.classList.toggle('theme-rich', isRichTheme);
  views.game.classList.toggle('theme-pastel', !isRichTheme);
  views.game.classList.toggle('mode-passplay', isPassAndPlayMode);
  views.game.classList.toggle('players-4', gameState.players.length > 2);

  el.dicePanel.classList.toggle('hidden', isPassAndPlayMode);
  if (isPassAndPlayMode) {
    const activeColors = new Set(gameState.players.map((p) => p.color));
    el.ppTopDiceRow.classList.toggle('hidden', !activeColors.has('red') && !activeColors.has('green'));
    el.ppBottomDiceRow.classList.toggle('hidden', !activeColors.has('blue') && !activeColors.has('yellow'));
  } else {
    el.ppTopDiceRow.classList.add('hidden');
    el.ppBottomDiceRow.classList.add('hidden');
  }

  ensurePlayerPanels(roomState, gameState);

  const evt = gameState.lastEvent;
  const isNewEvent = Boolean(evt && evt.eventId !== lastProcessedEventId);

  // If this is a new animated move/capture/victory event, defer snapping those tokens until animation finishes
  const skipKeys = new Set();
  if (isNewEvent && (evt.type === 'TOKEN_MOVED' || evt.type === 'TOKEN_HOME' || evt.type === 'CAPTURE' || evt.type === 'VICTORY')) {
    const mover = gameState.players.find((p) => p.id === evt.playerId);
    if (mover) skipKeys.add(`${mover.color}-${evt.tokenIndex}`);
    for (const cap of evt.captured || []) {
      skipKeys.add(`${cap.color}-${cap.tokenIndex}`);
    }
  }

  _updateBoardAndControls(roomState, gameState, skipKeys);

  if (isNewEvent) {
    lastProcessedEventId = evt.eventId;
    handleSynchronizedGameEvent(evt, gameState);
  }
}

function _updateBoardAndControls(roomState, gameState, skipKeys = new Set()) {
  const currentPlayer = getCurrentPlayer(gameState);
  const activeId = getActiveLocalPlayerId(gameState);
  const isMyTurn = isPassAndPlayMode ? gameState.phase !== 'FINISHED' : currentPlayer?.id === localClientId;
  const isBotTurn = isComputerMode && currentPlayer && currentPlayer.id !== localClientId && gameState.phase !== 'FINISHED';
  const legalMoves = !isAnimating && isMyTurn ? getLegalMoves(gameState, activeId) : [];

  for (const p of gameState.players) {
    const ref = playerPanelRefs.get(p.id);
    if (!ref) continue;
    ref.panel.classList.toggle('active-turn', gameState.phase !== 'FINISHED' && currentPlayer?.id === p.id);
    ref.scoreEl.textContent = `${p.finishedCount}/4`;
  }

  const isRichTheme = !(!isOfflineLocalMode() && roomState.mode === 'video');
  const activeColorHex = getColorMeta(currentPlayer?.color, isRichTheme).hex;

  boardRenderer.renderState(gameState, activeId, legalMoves, skipKeys);

  if (isPassAndPlayMode) {
    const playerByColor = new Map(gameState.players.map((p) => [p.color, p]));
    for (const [color, ctrl] of ppDiceControllers.entries()) {
      const p = playerByColor.get(color);
      ctrl.slotEl.classList.toggle('hidden', !p);
      if (!p) continue;
      const isActivePlayer = gameState.phase !== 'FINISHED' && currentPlayer?.id === p.id;
      const colorHex = getColorMeta(color, true).hex;
      ctrl.slotEl.style.setProperty('--turn-accent', colorHex);
      ctrl.slotEl.classList.toggle('active', isActivePlayer);
      ctrl.slotEl.classList.toggle('inactive', !isActivePlayer);
      ctrl.labelEl.textContent = p.name;
      if (ctrl.scoreEl) ctrl.scoreEl.textContent = `${p.finishedCount}/4`;
      ctrl.btnEl.disabled = !(!isAnimating && isActivePlayer && gameState.phase === 'ROLL');
      ctrl.diceUI.render({
        diceValue: isActivePlayer ? gameState.diceValue : null,
        canRoll: !isAnimating && isActivePlayer && gameState.phase === 'ROLL',
        currentPlayer,
        isMyTurn: isActivePlayer,
        isPassAndPlay: true,
        phase: gameState.phase,
        colorHex,
      });
    }
  } else {
    diceUI.render({
      diceValue: gameState.diceValue,
      canRoll: !isAnimating && isMyTurn && gameState.phase === 'ROLL',
      currentPlayer,
      isMyTurn,
      isBotThinking: isBotTurn,
      isPassAndPlay: false,
      phase: gameState.phase,
      colorHex: activeColorHex,
    });
  }
}

async function handleSynchronizedGameEvent(evt, gameState) {
  const epoch = animationEpoch;
  const isCancelled = () => epoch !== animationEpoch;

  if (evt.type === 'GAME_START') {
    isAnimating = false;
    faceEffects.clearAll();
    el.modalWinner.classList.add('hidden');
    return;
  }

  if (evt.type === 'DICE_ROLLED' || evt.type === 'NO_MOVES' || evt.type === 'THREE_SIXES') {
    isAnimating = true;
    _updateBoardAndControls(latestRenderedRoom, gameState);
    sound.playDiceRoll(evt.eventId);
    const roller = gameState.players.find((p) => p.id === evt.playerId);
    const activeDice =
      isPassAndPlayMode && roller && ppDiceControllers.has(roller.color)
        ? ppDiceControllers.get(roller.color).diceUI
        : diceUI;
    await activeDice.triggerRollAnimation(evt.dice);
    if (isCancelled()) return;
    isAnimating = false;
    _updateBoardAndControls(latestRenderedRoom, latestRenderedGame);

    if (evt.type === 'THREE_SIXES' || evt.type === 'NO_MOVES') {
      if (isComputerMode) scheduleBotTurnIfNeeded();
      scheduleAutoMoveIfNeeded(epoch);
      return;
    }
  }

  if (evt.type === 'TOKEN_MOVED' || evt.type === 'TOKEN_HOME' || evt.type === 'CAPTURE' || evt.type === 'VICTORY') {
    isAnimating = true;
    _updateBoardAndControls(latestRenderedRoom, gameState, new Set([`${gameState.players.find((p) => p.id === evt.playerId)?.color}-${evt.tokenIndex}`]));

    const mover = gameState.players.find((p) => p.id === evt.playerId);
    const stepMs = (globalThis.location?.hostname === 'localhost' && globalThis.__LUDO_FAST_BOTS__) ? 35 : 145;

    if (mover && evt.fromProgress !== undefined && evt.toProgress !== undefined) {
      await boardRenderer.animateTokenMove({
        color: mover.color,
        tokenIndex: evt.tokenIndex,
        fromProgress: evt.fromProgress,
        toProgress: evt.toProgress,
        stepMs,
        onStep: () => sound.playStepTick(),
        isCancelled,
      });
    }
    if (isCancelled()) return;

    if (evt.type === 'CAPTURE' && evt.captured?.length > 0) {
      await boardRenderer.animateCapturedTokens(evt.captured, isCancelled);
      if (isCancelled()) return;

      sound.playLaugh(`${evt.eventId}_laugh`);
      sound.playCry(`${evt.eventId}_cry`);

      const capturerRef = isPassAndPlayMode
        ? { videoEl: null, overlayEl: ppDiceControllers.get(gameState.players.find((p) => p.id === evt.playerId)?.color)?.overlayEl }
        : playerPanelRefs.get(evt.playerId);
      if (capturerRef?.overlayEl) {
        faceEffects.triggerEffect({
          playerId: evt.playerId,
          effectType: 'LAUGH',
          videoEl: capturerRef.videoEl,
          overlayEl: capturerRef.overlayEl,
          durationMs: EFFECT_DURATION_MS,
        });
      }

      for (const cap of evt.captured) {
        const victimRef = isPassAndPlayMode
          ? { videoEl: null, overlayEl: ppDiceControllers.get(cap.color)?.overlayEl }
          : playerPanelRefs.get(cap.playerId);
        if (victimRef?.overlayEl) {
          faceEffects.triggerEffect({
            playerId: cap.playerId,
            effectType: 'CRY',
            videoEl: victimRef.videoEl,
            overlayEl: victimRef.overlayEl,
            durationMs: EFFECT_DURATION_MS,
          });
        }
      }
    }

    if (evt.type === 'VICTORY') {
      const winner = gameState.players.find((p) => p.id === gameState.winnerId);
      if (isPassAndPlayMode || gameState.winnerId === localClientId) {
        sound.playVictory(evt.eventId);
      } else {
        sound.playLosing(evt.eventId);
      }

      for (const p of gameState.players) {
        const ref = isPassAndPlayMode
          ? { videoEl: null, overlayEl: ppDiceControllers.get(p.color)?.overlayEl }
          : playerPanelRefs.get(p.id);
        if (!ref?.overlayEl) continue;
        faceEffects.triggerEffect({
          playerId: p.id,
          effectType: p.id === gameState.winnerId ? 'WINNER' : 'LOSER',
          videoEl: ref.videoEl,
          overlayEl: ref.overlayEl,
          durationMs: 0,
        });
      }

      el.winnerTitle.textContent = `${winner?.name || 'Player'} Wins!`;
      el.winnerSubtitle.textContent = 'All 4 tokens reached Home!';
      el.btnPlayAgain.classList.toggle('hidden', !isOfflineLocalMode() && !multiplayer?.isHost);
      el.modalWinner.classList.remove('hidden');
      clearMatchSnapshot();
    }

    isAnimating = false;
    _updateBoardAndControls(latestRenderedRoom, latestRenderedGame);
    if (isComputerMode) scheduleBotTurnIfNeeded();
  }
}

function scheduleAutoMoveIfNeeded(epoch) {
  if (autoMoveTimer) {
    clearTimeout(autoMoveTimer);
    autoMoveTimer = null;
  }
  const state = latestRenderedGame;
  if (!state || state.phase !== 'MOVE' || isAnimating) return;
  const activeId = getActiveLocalPlayerId(state);
  const current = getCurrentPlayer(state);
  if (!current || current.id !== activeId) return;

  const autoToken = getAutoMoveToken(state, activeId);
  if (autoToken === null) return;

  autoMoveTimer = setTimeout(() => {
    autoMoveTimer = null;
    if (epoch !== animationEpoch || isAnimating) return;
    const latest = latestRenderedGame;
    if (!latest || latest.phase !== 'MOVE') return;
    const curActive = getActiveLocalPlayerId(latest);
    if (getCurrentPlayer(latest)?.id !== curActive) return;
    if (!getLegalMoves(latest, curActive).includes(autoToken)) return;

    if (isComputerMode) {
      handleHumanComputerMove(autoToken);
    } else if (isPassAndPlayMode) {
      handlePassPlayMove(autoToken);
    } else {
      roomManager?.processPlayerAction(localClientId, 'MOVE', autoToken);
    }
  }, 220);
}

// ==================== PLAY VS COMPUTER MODE ====================
function getBotColors(humanColor, botCount) {
  if (botCount === 1) {
    const idx = PLAYER_COLORS.indexOf(humanColor);
    return [PLAYER_COLORS[(idx + 2) % 4]]; // Opposite corner for 1v1
  }
  const startIdx = PLAYER_COLORS.indexOf(humanColor);
  const res = [];
  for (let i = 1; i <= botCount; i += 1) {
    res.push(PLAYER_COLORS[(startIdx + i) % 4]);
  }
  return res;
}

function startComputerGame() {
  sound.unlock();
  animationEpoch += 1;
  isAnimating = false;
  clearBotTimers();
  isComputerMode = true;

  if (!boardRenderer) {
    boardRenderer = new BoardRenderer(el.ludoBoard, (tokenIndex) => {
      sound.unlock();
      handleHumanComputerMove(tokenIndex);
    });
  }

  const humanName = sanitizeNickname(el.nickname.value, 'You');
  const botColors = getBotColors(botConfig.color, botConfig.count);
  const players = [
    { id: localClientId, name: humanName, color: botConfig.color, isBot: false },
    ...botColors.map((color, i) => ({
      id: `bot_${i + 1}`,
      name: `Bot ${i + 1}`,
      color,
      isBot: true,
    })),
  ];

  computerRoomState = { roomCode: 'OFFLINE', mode: 'normal', status: 'PLAYING', players };
  computerGameState = createGameState(players);
  playerPanelRefs.clear();
  el.panelsGroupA.innerHTML = '';
  el.panelsGroupB.innerHTML = '';
  el.modalWinner.classList.add('hidden');
  faceEffects.clearAll();
  lastProcessedEventId = null;

  switchView('game');
  renderGame(computerRoomState, computerGameState);
  persistCurrentMatch();
}

function _getBotDelay() {
  if (
    (globalThis.location?.hostname === 'localhost' || globalThis.location?.hostname === '127.0.0.1') &&
    globalThis.__LUDO_FAST_BOTS__
  ) {
    return 50;
  }
  return 360 + cryptoRandomInt(160);
}

function handleHumanComputerRoll() {
  if (!isComputerMode || !computerGameState || isAnimating) return;
  const res = rollDice(computerGameState, localClientId);
  if (!res.ok) return;
  computerGameState = res.state;
  persistCurrentMatch();
  renderGame(computerRoomState, computerGameState);
}

function handleHumanComputerMove(tokenIndex) {
  if (!isComputerMode || !computerGameState || isAnimating) return;
  const res = moveToken(computerGameState, localClientId, tokenIndex);
  if (!res.ok) return;
  computerGameState = res.state;
  persistCurrentMatch();
  renderGame(computerRoomState, computerGameState);
}

function scheduleBotTurnIfNeeded() {
  if (!isComputerMode || !computerGameState || computerGameState.phase === 'FINISHED' || isAnimating) return;
  const current = getCurrentPlayer(computerGameState);
  if (!current || current.id === localClientId) return;
  if (botTimers.size > 0) return; // Already scheduled

  const t1 = setTimeout(() => {
    botTimers.delete(t1);
    if (!isComputerMode || !computerGameState || computerGameState.phase === 'FINISHED' || isAnimating) return;

    if (computerGameState.phase === 'ROLL') {
      const rollRes = rollDice(computerGameState, current.id);
      if (!rollRes.ok) return;
      computerGameState = rollRes.state;
      persistCurrentMatch();
      renderGame(computerRoomState, computerGameState);
      return; // Next step will be scheduled after dice animation finishes
    }

    if (computerGameState.phase === 'MOVE') {
      const tokenIdx = chooseBotMove(computerGameState, current.id, botConfig.difficulty);
      if (tokenIdx === null) return;
      const moveRes = moveToken(computerGameState, current.id, tokenIdx);
      if (!moveRes.ok) return;
      computerGameState = moveRes.state;
      persistCurrentMatch();
      renderGame(computerRoomState, computerGameState);
    }
  }, _getBotDelay());
  botTimers.add(t1);
}

// ==================== PASS & PLAY LOCAL MULTIPLAYER ====================
function renderPassPlaySetup() {
  if (!el.ppPlayersSetup) return;
  el.ppPlayersSetup.innerHTML = '';
  for (let i = 0; i < ppConfig.count; i += 1) {
    const p = ppConfig.players[i];
    const row = document.createElement('div');
    row.className = 'pp-player-row';

    const colorBtn = document.createElement('button');
    colorBtn.type = 'button';
    colorBtn.className = 'pp-color-btn';
    colorBtn.style.background = getColorMeta(p.color, true).hex;
    colorBtn.title = `Change ${p.name}'s color`;
    colorBtn.setAttribute('aria-label', `Change player ${i + 1} color`);
    colorBtn.addEventListener('click', () => {
      const nextColor = PLAYER_COLORS[(PLAYER_COLORS.indexOf(p.color) + 1) % PLAYER_COLORS.length];
      const other = ppConfig.players.find((op, idx) => idx !== i && op.color === nextColor);
      if (other) other.color = p.color;
      p.color = nextColor;
      renderPassPlaySetup();
    });

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-input';
    input.maxLength = 18;
    input.value = p.name;
    input.placeholder = `Player ${i + 1}`;
    input.setAttribute('aria-label', `Player ${i + 1} name`);
    input.addEventListener('input', (e) => {
      p.name = e.target.value;
    });

    row.append(colorBtn, input);
    el.ppPlayersSetup.appendChild(row);
  }
}

function startPassPlayGame() {
  sound.unlock();
  animationEpoch += 1;
  isAnimating = false;
  clearBotTimers();
  isComputerMode = false;
  isPassAndPlayMode = true;

  if (!boardRenderer) {
    boardRenderer = new BoardRenderer(el.ludoBoard, (tokenIndex) => {
      if (isAnimating) return;
      sound.unlock();
      handlePassPlayMove(tokenIndex);
    });
  }

  const players = [];
  for (let i = 0; i < ppConfig.count; i += 1) {
    const cfg = ppConfig.players[i];
    players.push({
      id: `pp_${i + 1}`,
      name: sanitizeNickname(cfg.name, `Player ${i + 1}`),
      color: cfg.color,
      isBot: false,
    });
  }

  passPlayRoomState = { roomCode: 'PASSPLAY', mode: 'normal', status: 'PLAYING', players };
  passPlayGameState = createGameState(players);
  playerPanelRefs.clear();
  el.panelsGroupA.innerHTML = '';
  el.panelsGroupB.innerHTML = '';
  el.modalWinner.classList.add('hidden');
  faceEffects.clearAll();
  lastProcessedEventId = null;

  switchView('game');
  renderGame(passPlayRoomState, passPlayGameState);
  persistCurrentMatch();
}

function handlePassPlayRoll() {
  if (!isPassAndPlayMode || !passPlayGameState || isAnimating) return;
  const activeId = getActiveLocalPlayerId(passPlayGameState);
  const res = rollDice(passPlayGameState, activeId);
  if (!res.ok) return;
  passPlayGameState = res.state;
  persistCurrentMatch();
  renderGame(passPlayRoomState, passPlayGameState);
}

function handlePassPlayMove(tokenIndex) {
  if (!isPassAndPlayMode || !passPlayGameState || isAnimating) return;
  const activeId = getActiveLocalPlayerId(passPlayGameState);
  const res = moveToken(passPlayGameState, activeId, tokenIndex);
  if (!res.ok) return;
  passPlayGameState = res.state;
  persistCurrentMatch();
  renderGame(passPlayRoomState, passPlayGameState);
}

function promptExitMatch() {
  const activePhase = latestRenderedGame?.phase;
  if (!activePhase || activePhase === 'FINISHED') {
    leaveRoom(true);
    return;
  }
  el.modalExitConfirm?.classList.remove('hidden');
}

// ==================== UI EVENT LISTENERS ====================
function initUI() {
  // Pre-fill room code if opened via invitation link
  const urlRoom = getRoomFromUrl();
  if (urlRoom) {
    el.roomCodeInput.value = urlRoom;
  }

  // Mode selection
  [el.btnModeVideo, el.btnModeNormal].forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedMode = btn.dataset.mode;
      el.btnModeVideo.classList.toggle('active', selectedMode === 'video');
      el.btnModeVideo.setAttribute('aria-pressed', String(selectedMode === 'video'));
      el.btnModeNormal.classList.toggle('active', selectedMode === 'normal');
      el.btnModeNormal.setAttribute('aria-pressed', String(selectedMode === 'normal'));
    });
  });

  el.btnCreateRoom.addEventListener('click', handleCreateRoom);
  el.btnJoinRoom.addEventListener('click', handleJoinRoom);

  el.btnCopyCode.addEventListener('click', async () => {
    const code = roomManager?.roomState?.roomCode;
    if (!code) return;
    await navigator.clipboard?.writeText(code).catch(() => {});
    showToast('Room code copied!', 'success');
  });

  el.btnCopyLink.addEventListener('click', async () => {
    const code = roomManager?.roomState?.roomCode;
    if (!code) return;
    const link = buildInviteLink(code);
    await navigator.clipboard?.writeText(link).catch(() => {});
    showToast('Invitation link copied!', 'success');
  });

  el.btnStartGame.addEventListener('click', () => {
    sound.unlock();
    roomManager?.startGame();
  });

  el.btnLeaveLobby.addEventListener('click', () => leaveRoom(true));
  el.btnLeaveGame.addEventListener('click', promptExitMatch);
  el.btnWinnerLeave.addEventListener('click', () => leaveRoom(true));

  el.btnExitContinue?.addEventListener('click', () => {
    el.modalExitConfirm?.classList.add('hidden');
    if (views.game.classList.contains('active') && globalThis.history?.state?.view !== 'game') {
      try {
        globalThis.history.pushState({ view: 'game' }, '');
      } catch {
        // ignore
      }
    }
  });
  el.btnExitEnd?.addEventListener('click', () => {
    leaveRoom(true);
  });

  window.addEventListener('popstate', () => {
    if (views.game.classList.contains('active') && latestRenderedGame?.phase !== 'FINISHED') {
      promptExitMatch();
    }
  });

  el.btnPlayAgain.addEventListener('click', () => {
    faceEffects.clearAll();
    el.modalWinner.classList.add('hidden');
    if (isComputerMode) {
      startComputerGame();
    } else if (isPassAndPlayMode) {
      startPassPlayGame();
    } else {
      roomManager?.processPlayerAction(localClientId, 'PLAY_AGAIN');
    }
  });

  el.btnRestartBot.addEventListener('click', () => {
    if (isComputerMode) startComputerGame();
    else if (isPassAndPlayMode) startPassPlayGame();
  });

  el.btnRollDice.addEventListener('click', () => {
    if (isAnimating) return;
    sound.unlock();
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(16);
    }
    if (isComputerMode) {
      handleHumanComputerRoll();
    } else if (isPassAndPlayMode) {
      handlePassPlayRoll();
    } else {
      roomManager?.processPlayerAction(localClientId, 'ROLL');
    }
  });

  // Play vs Computer pickers
  el.botColorPicker.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      botConfig.color = btn.dataset.color;
      el.botColorPicker.querySelectorAll('.pill-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  el.botCountPicker.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      botConfig.count = Number(btn.dataset.count);
      el.botCountPicker.querySelectorAll('.pill-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  el.botDiffPicker.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      botConfig.difficulty = btn.dataset.diff;
      el.botDiffPicker.querySelectorAll('.pill-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  el.btnStartComputer.addEventListener('click', startComputerGame);

  // Pass & Play setup
  if (el.footerYear) {
    el.footerYear.textContent = String(new Date().getFullYear());
  }
  el.ppCountPicker?.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ppConfig.count = Number(btn.dataset.count);
      const defaults = PLAYER_COUNT_COLORS[ppConfig.count] || PLAYER_COUNT_COLORS[4];
      defaults.forEach((c, idx) => {
        ppConfig.players[idx].color = c;
      });
      el.ppCountPicker.querySelectorAll('.pill-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      renderPassPlaySetup();
    });
  });
  el.btnStartPassPlay?.addEventListener('click', startPassPlayGame);
  renderPassPlaySetup();

  // Audio controls
  el.btnSoundToggle.addEventListener('click', () => {
    const next = !sound.enabled;
    sound.setEnabled(next);
    el.btnSoundToggle.textContent = next ? '🔊' : '🔇';
    el.btnSoundToggle.classList.toggle('off', !next);
  });

  el.inputVolume.addEventListener('input', (e) => {
    sound.setVolume(e.target.value);
  });

  // Face effects toggle
  el.btnEffectsToggle.addEventListener('click', () => {
    const next = !faceEffects.enabled;
    faceEffects.setEnabled(next);
    el.btnEffectsToggle.textContent = next ? 'Effects: ON' : 'Effects: OFF';
  });

  // Video call controls
  el.btnCamToggle.addEventListener('click', () => {
    const on = videoCall.toggleCamera();
    el.btnCamToggle.classList.toggle('off', !on);
    el.btnCamToggle.textContent = on ? '📹' : '🚫';
    const badge = playerPanelRefs.get(localClientId)?.mediaBox.querySelector('[data-badge="cam"]');
    if (badge) badge.textContent = on ? '📹' : '🚫';
  });

  el.btnMicToggle.addEventListener('click', () => {
    const on = videoCall.toggleMic();
    el.btnMicToggle.classList.toggle('off', !on);
    el.btnMicToggle.textContent = on ? '🎤' : '🔇';
    const badge = playerPanelRefs.get(localClientId)?.mediaBox.querySelector('[data-badge="mic"]');
    if (badge) badge.textContent = on ? '🎤' : '🔇';
  });

  el.btnCamSwitch.addEventListener('click', () => {
    videoCall.switchCamera();
  });

  el.btnLeaveCall.addEventListener('click', () => {
    videoCall.leaveCall();
    el.videoControls.classList.add('hidden');
    showToast('Left video call. Gameplay continues!');
  });

  // Initialize Pass & Play corner dice controllers
  for (const color of PLAYER_COLORS) {
    const slotEl = document.getElementById(`pp-dice-slot-${color}`);
    if (!slotEl) continue;
    const btnEl = slotEl.querySelector('.pp-dice-btn');
    const faceEl = slotEl.querySelector('.dice-face');
    const labelEl = slotEl.querySelector('.pp-dice-label');
    const scoreEl = slotEl.querySelector('.pp-dice-score');
    const overlayEl = slotEl.querySelector('.face-overlay');
    const controller = new DiceUI(btnEl, faceEl, el.turnColorDot, el.turnText);
    btnEl.addEventListener('click', () => {
      if (!isPassAndPlayMode || isAnimating) return;
      sound.unlock();
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(16);
      }
      handlePassPlayRoll();
    });
    ppDiceControllers.set(color, { slotEl, btnEl, labelEl, scoreEl, overlayEl, diceUI: controller });
  }

  // PWA Install Prompt & iOS Instructions
  let deferredInstallPrompt = null;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone;

  if (isIos && !isStandalone) {
    el.btnInstallApp?.classList.remove('hidden');
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    el.btnInstallApp?.classList.remove('hidden');
  });

  el.btnInstallApp?.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => {});
      deferredInstallPrompt = null;
      el.btnInstallApp.classList.add('hidden');
    } else if (isIos) {
      el.modalIosInstall?.classList.remove('hidden');
    }
  });

  el.btnIosClose?.addEventListener('click', () => {
    el.modalIosInstall?.classList.add('hidden');
  });

  el.btnReconnectCancel?.addEventListener('click', () => {
    leaveRoom(true);
  });

  attemptRestoreOnLoad();

  // Clean up on page unload
  window.addEventListener('beforeunload', () => {
    clearBotTimers();
    videoCall.leaveCall();
    multiplayer?.destroy();
  });

  // Register Service Worker for offline Computer Mode
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

async function attemptRestoreOnLoad() {
  const snap = loadMatchSnapshot();
  if (!snap) return;

  if (snap.mode === 'computer' && snap.gameState && snap.gameState.phase !== 'FINISHED') {
    isComputerMode = true;
    Object.assign(botConfig, snap.botConfig || {});
    computerRoomState = snap.roomState;
    computerGameState = snap.gameState;
    lastProcessedEventId = snap.gameState.lastEvent?.eventId || snap.lastProcessedEventId || null;

    if (!boardRenderer) {
      boardRenderer = new BoardRenderer(el.ludoBoard, (tokenIndex) => {
        if (isAnimating) return;
        sound.unlock();
        handleHumanComputerMove(tokenIndex);
      });
    }
    switchView('game');
    renderGame(computerRoomState, computerGameState);
    if (computerGameState.diceValue) diceUI._snapToFace(computerGameState.diceValue);
    showToast('Match restored!', 'success');
    scheduleBotTurnIfNeeded();
    scheduleAutoMoveIfNeeded(animationEpoch);
    return;
  }

  if (snap.mode === 'passplay' && snap.gameState && snap.gameState.phase !== 'FINISHED') {
    isPassAndPlayMode = true;
    if (snap.ppConfig) {
      ppConfig.count = snap.ppConfig.count;
      ppConfig.players = snap.ppConfig.players;
    }
    passPlayRoomState = snap.roomState;
    passPlayGameState = snap.gameState;
    lastProcessedEventId = snap.gameState.lastEvent?.eventId || snap.lastProcessedEventId || null;

    if (!boardRenderer) {
      boardRenderer = new BoardRenderer(el.ludoBoard, (tokenIndex) => {
        if (isAnimating) return;
        sound.unlock();
        handlePassPlayMove(tokenIndex);
      });
    }
    switchView('game');
    renderGame(passPlayRoomState, passPlayGameState);
    const activeP = getCurrentPlayer(passPlayGameState);
    if (passPlayGameState.diceValue && activeP && ppDiceControllers.has(activeP.color)) {
      ppDiceControllers.get(activeP.color).diceUI._snapToFace(passPlayGameState.diceValue);
    }
    showToast('Local match restored!', 'success');
    scheduleAutoMoveIfNeeded(animationEpoch);
    return;
  }

  if (snap.mode === 'online' && snap.roomCode && snap.roomState) {
    onlineNickname = snap.nickname || 'Player';
    el.reconnectTitle.textContent = 'Reconnecting...';
    el.reconnectSubtitle.textContent = `Restoring room ${snap.roomCode}`;
    el.modalReconnect.classList.remove('hidden');

    try {
      createSessionManagers();
      if (snap.isHost) {
        let hosted = false;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            await multiplayer.initHost(snap.roomCode);
            hosted = true;
            break;
          } catch (err) {
            if (err?.type === 'unavailable-id' && attempt < 3) {
              multiplayer.destroy();
              createSessionManagers();
              await new Promise((r) => setTimeout(r, 1200));
              continue;
            }
            throw err;
          }
        }
        if (!hosted) throw new Error('Unable to reclaim host room.');
        roomManager.restoreHostSession({ roomState: snap.roomState, gameState: snap.gameState });
        if (snap.callMode === 'video') {
          await videoCall.startLocalMedia();
        }
        showToast('Host session restored!', 'success');
      } else {
        await multiplayer.initClient(snap.roomCode, localClientId);
        if (snap.callMode === 'video') {
          await videoCall.startLocalMedia();
        }
        multiplayer.sendToHost({
          type: 'JOIN_REQUEST',
          clientId: localClientId,
          nickname: onlineNickname,
        });
      }
    } catch {
      el.modalReconnect.classList.add('hidden');
      showToast('Could not reconnect to the previous room.', 'error');
      leaveRoom(true);
    }
  }
}

initUI();
