import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chooseBotMove } from '../js/bot-ai.js';
import { createGameState, getCurrentPlayer, getLegalMoves, moveToken, rollDice, TOKEN_HOME } from '../js/game-engine.js';

describe('Bot AI Engine', () => {
  it('returns only legal moves across easy, medium, and hard difficulties', () => {
    const state = createGameState([
      { id: 'human', name: 'Human', color: 'red' },
      { id: 'bot1', name: 'Bot 1', color: 'yellow' },
    ]);
    state.currentTurnIndex = 1;
    state.phase = 'MOVE';
    state.diceValue = 6;
    state.players[1].tokens = [-1, 10, 56, -1];

    const legal = getLegalMoves(state, 'bot1');
    for (const diff of ['easy', 'medium', 'hard']) {
      const choice = chooseBotMove(state, 'bot1', diff);
      assert.ok(legal.includes(choice), `Expected legal move for ${diff}, got ${choice}`);
    }
  });

  it('medium and hard bots prioritize capturing an opponent token', () => {
    const state = createGameState([
      { id: 'human', name: 'Human', color: 'red' },
      { id: 'bot1', name: 'Bot 1', color: 'yellow' },
    ]);
    // Red token 0 at progress 28 (track 28). Yellow token 1 at progress 0 (track 26); rolling 2 -> track 28 (capture!)
    state.players[0].tokens[0] = 28;
    state.players[1].tokens = [10, 0, -1, -1]; // token 0 at 10 (no capture), token 1 at 0 (captures!)
    state.currentTurnIndex = 1;
    state.phase = 'MOVE';
    state.diceValue = 2;

    assert.equal(chooseBotMove(state, 'bot1', 'medium'), 1);
    assert.equal(chooseBotMove(state, 'bot1', 'hard'), 1);
  });

  it('medium and hard bots prioritize reaching final home', () => {
    const state = createGameState([
      { id: 'human', name: 'Human', color: 'red' },
      { id: 'bot1', name: 'Bot 1', color: 'yellow' },
    ]);
    state.players[1].tokens = [15, 53, -1, -1]; // token 1 at 53 + 3 = 56 (home!)
    state.currentTurnIndex = 1;
    state.phase = 'MOVE';
    state.diceValue = 3;

    assert.equal(chooseBotMove(state, 'bot1', 'medium'), 1);
    assert.equal(chooseBotMove(state, 'bot1', 'hard'), 1);
  });

  it('hard bot avoids threatened non-safe square when a safe move exists', () => {
    const state = createGameState([
      { id: 'human', name: 'Human', color: 'red' },
      { id: 'bot1', name: 'Bot 1', color: 'yellow' },
    ]);
    // Red token at progress 28 (track 28).
    // Yellow token 0 at progress 3 (track 29) -> rolling 2 moves to track 31 (just 3 ahead of Red, threatened!).
    // Yellow token 1 at progress 6 (track 32) -> rolling 2 moves to track 34 (STAR SAFE SQUARE!).
    state.players[0].tokens[0] = 28;
    state.players[1].tokens = [3, 6, -1, -1];
    state.currentTurnIndex = 1;
    state.phase = 'MOVE';
    state.diceValue = 2;

    assert.equal(chooseBotMove(state, 'bot1', 'hard'), 1);
  });

  it('completes full fair-dice matches with 1, 2, and 3 bots without errors', () => {
    for (const totalPlayers of [2, 3, 4]) {
      const players = Array.from({ length: totalPlayers }, (_, i) => ({
        id: `p_${i}`,
        name: `Bot ${i}`,
      }));
      let state = createGameState(players);
      let steps = 0;
      while (state.phase !== 'FINISHED' && steps < 4000) {
        const cur = getCurrentPlayer(state);
        const r = rollDice(state, cur.id);
        assert.equal(r.ok, true);
        state = r.state;
        if (state.phase === 'MOVE' && getCurrentPlayer(state).id === cur.id) {
          const move = chooseBotMove(state, cur.id, totalPlayers === 2 ? 'easy' : totalPlayers === 3 ? 'medium' : 'hard');
          assert.notEqual(move, null);
          const m = moveToken(state, cur.id, move);
          assert.equal(m.ok, true);
          state = m.state;
        }
        steps += 1;
      }
      assert.equal(state.phase, 'FINISHED', `Game with ${totalPlayers} players did not finish in 4000 steps`);
      const winner = state.players.find((p) => p.id === state.winnerId);
      assert.equal(winner.finishedCount, 4);
      assert.ok(winner.tokens.every((t) => t === TOKEN_HOME));
    }
  });
});
