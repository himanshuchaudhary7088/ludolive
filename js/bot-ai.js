import { SAFE_TRACK_INDICES } from './config.js';
import { getGlobalTrackIndex, getLegalMoves, TOKEN_BASE, TOKEN_HOME } from './game-engine.js';
import { cryptoRandomInt } from './utils.js';

/**
 * Local Bot AI for Play vs Computer mode.
 * Never manipulates dice; evaluates only legal moves from the game engine.
 */

function isThreatenedAt(state, botId, trackIdx) {
  if (trackIdx === null || SAFE_TRACK_INDICES.has(trackIdx)) return false;
  for (const opp of state.players) {
    if (opp.id === botId) continue;
    for (const oppProg of opp.tokens) {
      const oppIdx = getGlobalTrackIndex(opp.color, oppProg);
      if (oppIdx === null) continue;
      const dist = (trackIdx - oppIdx + 52) % 52;
      if (dist >= 1 && dist <= 6) return true;
    }
  }
  return false;
}

function getCapturableOpponents(state, botId, trackIdx) {
  if (trackIdx === null || SAFE_TRACK_INDICES.has(trackIdx)) return [];
  const hits = [];
  for (const opp of state.players) {
    if (opp.id === botId) continue;
    for (const oppProg of opp.tokens) {
      if (getGlobalTrackIndex(opp.color, oppProg) === trackIdx) {
        hits.push(oppProg);
      }
    }
  }
  return hits;
}

function scoreMoveMedium(state, bot, tokenIndex) {
  const dice = state.diceValue;
  const oldProg = bot.tokens[tokenIndex];
  const newProg = oldProg === TOKEN_BASE ? 0 : oldProg + dice;
  const trackIdx = getGlobalTrackIndex(bot.color, newProg);

  let score = newProg * 0.5;
  const hits = getCapturableOpponents(state, bot.id, trackIdx);
  if (hits.length > 0) score += 120;
  if (newProg === TOKEN_HOME) score += 100;
  if (trackIdx !== null && SAFE_TRACK_INDICES.has(trackIdx)) score += 45;
  if (oldProg === TOKEN_BASE) score += 35;
  return score;
}

function scoreMoveHard(state, bot, tokenIndex) {
  const dice = state.diceValue;
  const oldProg = bot.tokens[tokenIndex];
  const newProg = oldProg === TOKEN_BASE ? 0 : oldProg + dice;
  const oldTrack = getGlobalTrackIndex(bot.color, oldProg);
  const newTrack = getGlobalTrackIndex(bot.color, newProg);

  let score = newProg * 0.8;

  // Capture opportunity (higher priority for capturing advanced opponent tokens)
  const hits = getCapturableOpponents(state, bot.id, newTrack);
  if (hits.length > 0) {
    const maxOppProg = Math.max(...hits);
    score += 160 + maxOppProg * 1.5;
  }

  // Finishing & entering safe home lane
  if (newProg === TOKEN_HOME) score += 140;
  else if (newProg >= 51 && oldProg < 51) score += 85;

  // Escaping immediate capture threat
  if (isThreatenedAt(state, bot.id, oldTrack)) {
    score += 65;
  }

  // Landing on a safe square vs risky square
  if (newTrack !== null && SAFE_TRACK_INDICES.has(newTrack)) {
    score += 55;
  } else if (isThreatenedAt(state, bot.id, newTrack)) {
    score -= 45 + Math.max(0, newProg) * 0.6;
  }

  if (oldProg === TOKEN_BASE) score += 45;
  return score;
}

/**
 * Selects a legal token index for the bot based on difficulty ('easy' | 'medium' | 'hard').
 */
export function chooseBotMove(state, botId, difficulty = 'medium') {
  const legal = getLegalMoves(state, botId);
  if (legal.length === 0) return null;
  if (legal.length === 1) return legal[0];

  if (difficulty === 'easy') {
    return legal[cryptoRandomInt(legal.length)];
  }

  const bot = state.players.find((p) => p.id === botId);
  if (!bot) return legal[0];

  const scorer = difficulty === 'hard' ? scoreMoveHard : scoreMoveMedium;
  let bestToken = legal[0];
  let bestScore = -Infinity;

  for (const idx of legal) {
    const s = scorer(state, bot, idx);
    if (s > bestScore) {
      bestScore = s;
      bestToken = idx;
    }
  }
  return bestToken;
}
