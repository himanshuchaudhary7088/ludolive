import {
  MAIN_TRACK_COORDS,
  HOME_LANE_COORDS,
  FINAL_HOME_COORDS,
  BASE_TOKEN_COORDS,
  START_INDEX_BY_COLOR,
  SAFE_TRACK_INDICES,
  PLAYER_COUNT_COLORS,
} from './config.js';
import { cryptoRandomInt, generateId, cloneState } from './utils.js';

/**
 * Pure, UI-agnostic, host-authoritative Ludo Game Engine.
 *
 * Token progress values:
 *   -1       : In base yard
 *    0..50  : On the 52-cell main outer track (relative to player's start square)
 *   51..55  : In the player's colored 5-cell home lane
 *   56       : Reached the final home center
 */
export const TOKEN_BASE = -1;
export const TOKEN_TRACK_END = 50;
export const TOKEN_HOME = 56;

/**
 * Maps a token's (color, progress, tokenIndex) to [row, col] on the 15x15 board.
 */
export function getTokenBoardPosition(color, progress, tokenIndex) {
  if (progress === TOKEN_BASE) {
    return BASE_TOKEN_COORDS[color][tokenIndex];
  }
  if (progress >= 0 && progress <= TOKEN_TRACK_END) {
    const trackIndex = (START_INDEX_BY_COLOR[color] + progress) % 52;
    return MAIN_TRACK_COORDS[trackIndex];
  }
  if (progress >= 51 && progress <= 55) {
    return HOME_LANE_COORDS[color][progress - 51];
  }
  if (progress === TOKEN_HOME) {
    return FINAL_HOME_COORDS[color];
  }
  throw new RangeError(`Invalid token progress: ${progress}`);
}

/**
 * Returns the global track index (0..51) for a token on the outer track, or null if not on outer track.
 */
export function getGlobalTrackIndex(color, progress) {
  if (progress < 0 || progress > TOKEN_TRACK_END) return null;
  return (START_INDEX_BY_COLOR[color] + progress) % 52;
}

/**
 * Creates a fresh Ludo game state for 2 to 4 players.
 * @param {Array<{ id: string, name: string, color?: string }>} playersInput
 */
export function createGameState(playersInput) {
  if (!Array.isArray(playersInput) || playersInput.length < 2 || playersInput.length > 4) {
    throw new Error('Ludo requires 2 to 4 players');
  }

  const assignedColors = PLAYER_COUNT_COLORS[playersInput.length];
  const players = playersInput.map((p, idx) => {
    const color = p.color || assignedColors[idx];
    return {
      id: p.id,
      name: p.name,
      color,
      tokens: [TOKEN_BASE, TOKEN_BASE, TOKEN_BASE, TOKEN_BASE],
      finishedCount: 0,
    };
  });

  return {
    stateVersion: 1,
    phase: 'ROLL', // 'ROLL' | 'MOVE' | 'FINISHED'
    players,
    currentTurnIndex: 0,
    diceValue: null,
    consecutiveSixes: 0,
    winnerId: null,
    lastEvent: {
      eventId: generateId('evt'),
      type: 'GAME_START',
      playerId: players[0].id,
      timestamp: Date.now(),
    },
  };
}

/**
 * Returns the player whose turn it currently is.
 */
export function getCurrentPlayer(state) {
  return state.players[state.currentTurnIndex];
}

/**
 * Returns array of legal token indices (0..3) that the given player can move with the current diceValue.
 */
export function getLegalMoves(state, playerId) {
  if (state.phase !== 'MOVE') return [];
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) return [];
  const dice = state.diceValue;
  if (!Number.isInteger(dice) || dice < 1 || dice > 6) return [];

  const legal = [];
  for (let i = 0; i < current.tokens.length; i += 1) {
    const progress = current.tokens[i];
    if (progress === TOKEN_HOME) continue;
    if (progress === TOKEN_BASE) {
      if (dice === 6) legal.push(i);
    } else if (progress + dice <= TOKEN_HOME) {
      legal.push(i);
    }
  }
  return legal;
}

/**
 * Returns a token index to auto-move if the player has only one meaningful legal move
 * (either 1 legal token, or all legal tokens are at the exact same board progress, e.g. all in base).
 * Returns null when the player has multiple distinct choices or zero legal moves.
 */
export function getAutoMoveToken(state, playerId) {
  const legal = getLegalMoves(state, playerId);
  if (legal.length === 0) return null;
  if (legal.length === 1) return legal[0];

  const current = getCurrentPlayer(state);
  if (!current) return null;
  const distinctPositions = new Set(legal.map((idx) => current.tokens[idx]));
  return distinctPositions.size === 1 ? legal[0] : null;
}

/**
 * Advances turn to the next player and resets roll state.
 */
function advanceTurn(nextState) {
  nextState.currentTurnIndex = (nextState.currentTurnIndex + 1) % nextState.players.length;
  nextState.phase = 'ROLL';
  nextState.consecutiveSixes = 0;
}

/**
 * Executes a dice roll for playerId.
 * Returns { ok: boolean, state?: object, error?: string }.
 */
export function rollDice(state, playerId, rng = () => cryptoRandomInt(6) + 1) {
  if (state.phase === 'FINISHED') {
    return { ok: false, error: 'Game is already finished' };
  }
  if (state.phase !== 'ROLL') {
    return { ok: false, error: 'Not in ROLL phase' };
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return { ok: false, error: 'Not your turn' };
  }

  const dice = rng();
  if (!Number.isInteger(dice) || dice < 1 || dice > 6) {
    return { ok: false, error: 'Invalid dice result' };
  }

  const nextState = cloneState(state);
  nextState.stateVersion += 1;
  nextState.diceValue = dice;

  if (dice === 6) {
    nextState.consecutiveSixes += 1;
    if (nextState.consecutiveSixes >= 3) {
      // Three consecutive sixes forfeit the turn
      advanceTurn(nextState);
      nextState.lastEvent = {
        eventId: generateId('evt'),
        type: 'THREE_SIXES',
        playerId,
        dice,
        nextPlayerId: getCurrentPlayer(nextState).id,
        timestamp: Date.now(),
      };
      return { ok: true, state: nextState };
    }
  } else {
    nextState.consecutiveSixes = 0;
  }

  nextState.phase = 'MOVE';
  const legalMoves = getLegalMoves(nextState, playerId);

  if (legalMoves.length === 0) {
    // Automatically pass turn when no legal moves are available
    advanceTurn(nextState);
    nextState.lastEvent = {
      eventId: generateId('evt'),
      type: 'NO_MOVES',
      playerId,
      dice,
      nextPlayerId: getCurrentPlayer(nextState).id,
      timestamp: Date.now(),
    };
    return { ok: true, state: nextState };
  }

  nextState.lastEvent = {
    eventId: generateId('evt'),
    type: 'DICE_ROLLED',
    playerId,
    dice,
    legalMoves,
    timestamp: Date.now(),
  };
  return { ok: true, state: nextState };
}

/**
 * Moves tokenIndex (0..3) for playerId using the current diceValue.
 * Returns { ok: boolean, state?: object, error?: string }.
 */
export function moveToken(state, playerId, tokenIndex) {
  if (state.phase === 'FINISHED') {
    return { ok: false, error: 'Game is already finished' };
  }
  if (state.phase !== 'MOVE') {
    return { ok: false, error: 'Not in MOVE phase' };
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return { ok: false, error: 'Not your turn' };
  }
  if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex > 3) {
    return { ok: false, error: 'Invalid token index' };
  }

  const legalMoves = getLegalMoves(state, playerId);
  if (!legalMoves.includes(tokenIndex)) {
    return { ok: false, error: 'Illegal token move' };
  }

  const nextState = cloneState(state);
  nextState.stateVersion += 1;

  const movingPlayer = nextState.players[nextState.currentTurnIndex];
  const dice = nextState.diceValue;
  const oldProgress = movingPlayer.tokens[tokenIndex];
  const newProgress = oldProgress === TOKEN_BASE ? 0 : oldProgress + dice;
  movingPlayer.tokens[tokenIndex] = newProgress;

  const reachedHome = newProgress === TOKEN_HOME;
  if (reachedHome) {
    movingPlayer.finishedCount = movingPlayer.tokens.filter((p) => p === TOKEN_HOME).length;
  }

  // Check captures on non-safe outer track squares
  const captured = [];
  const landedTrackIdx = getGlobalTrackIndex(movingPlayer.color, newProgress);
  if (landedTrackIdx !== null && !SAFE_TRACK_INDICES.has(landedTrackIdx)) {
    for (const opponent of nextState.players) {
      if (opponent.id === movingPlayer.id) continue;
      for (let t = 0; t < opponent.tokens.length; t += 1) {
        const oppTrackIdx = getGlobalTrackIndex(opponent.color, opponent.tokens[t]);
        if (oppTrackIdx === landedTrackIdx) {
          const prevProgress = opponent.tokens[t];
          opponent.tokens[t] = TOKEN_BASE;
          captured.push({ playerId: opponent.id, color: opponent.color, tokenIndex: t, prevProgress });
        }
      }
    }
  }

  // Check victory
  if (movingPlayer.finishedCount === 4) {
    nextState.phase = 'FINISHED';
    nextState.winnerId = movingPlayer.id;
    nextState.lastEvent = {
      eventId: generateId('evt'),
      type: 'VICTORY',
      playerId: movingPlayer.id,
      tokenIndex,
      fromProgress: oldProgress,
      toProgress: newProgress,
      captured,
      timestamp: Date.now(),
    };
    return { ok: true, state: nextState };
  }

  // Extra roll on: rolling 6, capturing an opponent, or reaching final home
  const extraRoll = dice === 6 || captured.length > 0 || reachedHome;
  if (extraRoll) {
    nextState.phase = 'ROLL';
  } else {
    advanceTurn(nextState);
  }

  const eventType = captured.length > 0 ? 'CAPTURE' : reachedHome ? 'TOKEN_HOME' : 'TOKEN_MOVED';
  nextState.lastEvent = {
    eventId: generateId('evt'),
    type: eventType,
    playerId: movingPlayer.id,
    tokenIndex,
    fromProgress: oldProgress,
    toProgress: newProgress,
    dice,
    captured,
    extraRoll,
    nextPlayerId: getCurrentPlayer(nextState).id,
    timestamp: Date.now(),
  };

  return { ok: true, state: nextState };
}
