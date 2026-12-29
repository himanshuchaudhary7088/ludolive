import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGameState,
  getAutoMoveToken,
  getCurrentPlayer,
  getGlobalTrackIndex,
  getLegalMoves,
  getTokenBoardPosition,
  moveToken,
  rollDice,
  TOKEN_BASE,
  TOKEN_HOME,
} from '../js/game-engine.js';
import { MAIN_TRACK_COORDS, SAFE_TRACK_INDICES, START_INDEX_BY_COLOR } from '../js/config.js';

describe('Ludo Game Engine', () => {
  it('initializes 2-player game with opposite corners (red & yellow) and 4 tokens in base', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    assert.equal(state.players.length, 2);
    assert.equal(state.players[0].color, 'red');
    assert.equal(state.players[1].color, 'yellow');
    assert.deepEqual(state.players[0].tokens, [-1, -1, -1, -1]);
    assert.equal(state.phase, 'ROLL');
  });

  it('automatically passes turn when no legal moves exist (all tokens in base, rolled < 6)', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    const res = rollDice(state, 'p1', () => 4);
    assert.equal(res.ok, true);
    assert.equal(res.state.phase, 'ROLL');
    assert.equal(getCurrentPlayer(res.state).id, 'p2');
    assert.equal(res.state.lastEvent.type, 'NO_MOVES');
  });

  it('rolling 6 allows releasing token from base and grants an extra roll', () => {
    let state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    let res = rollDice(state, 'p1', () => 6);
    assert.equal(res.ok, true);
    assert.equal(res.state.phase, 'MOVE');
    assert.deepEqual(getLegalMoves(res.state, 'p1'), [0, 1, 2, 3]);

    res = moveToken(res.state, 'p1', 0);
    assert.equal(res.ok, true);
    assert.equal(res.state.players[0].tokens[0], 0);
    assert.equal(res.state.phase, 'ROLL');
    assert.equal(getCurrentPlayer(res.state).id, 'p1'); // Extra roll!
  });

  it('forfeits turn on three consecutive sixes', () => {
    let state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    // 1st six
    state = rollDice(state, 'p1', () => 6).state;
    state = moveToken(state, 'p1', 0).state;
    assert.equal(state.consecutiveSixes, 1);

    // 2nd six
    state = rollDice(state, 'p1', () => 6).state;
    state = moveToken(state, 'p1', 0).state;
    assert.equal(state.consecutiveSixes, 2);

    // 3rd six -> forfeits turn
    const res3 = rollDice(state, 'p1', () => 6);
    assert.equal(res3.ok, true);
    assert.equal(res3.state.lastEvent.type, 'THREE_SIXES');
    assert.equal(res3.state.phase, 'ROLL');
    assert.equal(getCurrentPlayer(res3.state).id, 'p2');
    assert.equal(res3.state.consecutiveSixes, 0);
  });

  it('verifies all four player movement paths map to valid 15x15 coordinates', () => {
    for (const color of ['red', 'green', 'yellow', 'blue']) {
      for (let p = 0; p <= TOKEN_HOME; p += 1) {
        const [r, c] = getTokenBoardPosition(color, p, 0);
        assert.ok(r >= 0 && r <= 14 && c >= 0 && c <= 14, `Invalid coord for ${color} at ${p}`);
      }
      // Verify start square matches MAIN_TRACK_COORDS[START_INDEX_BY_COLOR[color]]
      assert.deepEqual(
        getTokenBoardPosition(color, 0, 0),
        MAIN_TRACK_COORDS[START_INDEX_BY_COLOR[color]]
      );
    }
  });

  it('captures opponent token on non-safe square, returns it to base, and grants extra roll', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    // Place p1 (red) at progress 2 (track index 2) and p2 (yellow) at progress 30 (track index (26+30)%52 = 4)
    state.players[0].tokens[0] = 2;
    state.players[1].tokens[0] = 30;
    assert.equal(SAFE_TRACK_INDICES.has(4), false);

    let res = rollDice(state, 'p1', () => 2); // p1 moves 2 -> 4 (track index 4)
    res = moveToken(res.state, 'p1', 0);
    assert.equal(res.ok, true);
    assert.equal(res.state.lastEvent.type, 'CAPTURE');
    assert.equal(res.state.players[1].tokens[0], TOKEN_BASE);
    assert.equal(getCurrentPlayer(res.state).id, 'p1'); // Extra roll on capture
    assert.equal(res.state.phase, 'ROLL');
  });

  it('does NOT capture opponent token on safe squares', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    // Star square at track index 8: red progress 8, yellow progress (8 - 26 + 52) = 34
    state.players[0].tokens[0] = 6;
    state.players[1].tokens[0] = 34;
    assert.equal(getGlobalTrackIndex('yellow', 34), 8);
    assert.equal(SAFE_TRACK_INDICES.has(8), true);

    let res = rollDice(state, 'p1', () => 2);
    res = moveToken(res.state, 'p1', 0);
    assert.equal(res.ok, true);
    assert.equal(res.state.lastEvent.type, 'TOKEN_MOVED');
    assert.equal(res.state.players[1].tokens[0], 34); // Not captured
    assert.equal(getCurrentPlayer(res.state).id, 'p2');
  });

  it('requires exact dice roll to enter final home and grants extra roll on home entry', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    state.players[0].tokens[0] = 54; // Needs exactly 2 to reach 56

    // Roll 4 -> overshoots 56 -> no legal moves -> passes turn
    const overRes = rollDice(state, 'p1', () => 4);
    assert.equal(overRes.state.lastEvent.type, 'NO_MOVES');
    assert.equal(getCurrentPlayer(overRes.state).id, 'p2');

    // Roll 2 -> exact home entry -> extra roll
    let exactRes = rollDice(state, 'p1', () => 2);
    exactRes = moveToken(exactRes.state, 'p1', 0);
    assert.equal(exactRes.ok, true);
    assert.equal(exactRes.state.players[0].tokens[0], TOKEN_HOME);
    assert.equal(exactRes.state.players[0].finishedCount, 1);
    assert.equal(exactRes.state.lastEvent.type, 'TOKEN_HOME');
    assert.equal(getCurrentPlayer(exactRes.state).id, 'p1');
  });

  it('detects winner when all 4 tokens reach home', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    state.players[0].tokens = [56, 56, 56, 55];
    state.players[0].finishedCount = 3;

    let res = rollDice(state, 'p1', () => 1);
    res = moveToken(res.state, 'p1', 3);
    assert.equal(res.ok, true);
    assert.equal(res.state.phase, 'FINISHED');
    assert.equal(res.state.winnerId, 'p1');
    assert.equal(res.state.lastEvent.type, 'VICTORY');

    // Further rolls rejected
    const afterWin = rollDice(res.state, 'p1', () => 3);
    assert.equal(afterWin.ok, false);
  });

  it('rejects out-of-turn rolls, double rolls, and illegal token moves', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);
    // Wrong player roll
    assert.equal(rollDice(state, 'p2', () => 6).ok, false);

    // Valid roll
    const rolled = rollDice(state, 'p1', () => 6).state;
    // Double roll in MOVE phase
    assert.equal(rollDice(rolled, 'p1', () => 3).ok, false);
    // Wrong player move
    assert.equal(moveToken(rolled, 'p2', 0).ok, false);
    // Invalid token index
    assert.equal(moveToken(rolled, 'p1', 5).ok, false);
  });

  it('getAutoMoveToken handles single, equivalent, distinct, and zero legal moves', () => {
    const state = createGameState([
      { id: 'p1', name: 'Alice' },
      { id: 'p2', name: 'Bob' },
    ]);

    // All 4 in base + roll 6 -> equivalent -> auto-selects token 0
    let s = rollDice(state, 'p1', () => 6).state;
    assert.equal(getAutoMoveToken(s, 'p1'), 0);

    // Move token 0 out -> roll 3 -> only 1 legal move (token 0) -> auto-selects token 0
    s = moveToken(s, 'p1', 0).state;
    s = rollDice(s, 'p1', () => 3).state;
    assert.equal(getAutoMoveToken(s, 'p1'), 0);

    // Roll 6 with token 0 at 3 and tokens 1..3 in base -> distinct choices -> returns null
    s = moveToken(s, 'p1', 0).state;
    s.players[0].tokens = [3, -1, -1, -1];
    s.currentTurnIndex = 0;
    s.phase = 'MOVE';
    s.diceValue = 6;
    assert.equal(getAutoMoveToken(s, 'p1'), null);

    // Two tokens at different board positions (3 and 10), roll 4 -> distinct -> returns null
    s.players[0].tokens = [3, 10, -1, -1];
    s.diceValue = 4;
    assert.equal(getAutoMoveToken(s, 'p1'), null);

    // Two tokens at exact same position (10 and 10), roll 4 -> equivalent -> auto-selects 0
    s.players[0].tokens = [10, 10, -1, -1];
    assert.equal(getAutoMoveToken(s, 'p1'), 0);
  });

  it('supports complete 2, 3, and 4-player local Pass & Play matches with auto-moves and victory', () => {
    for (const count of [2, 3, 4]) {
      const players = Array.from({ length: count }, (_, i) => ({
        id: `pp_${i + 1}`,
        name: `Player ${i + 1}`,
      }));
      let state = createGameState(players);
      if (count === 2) {
        // Diagonally opposite default corners: red & yellow
        assert.equal(state.players[0].color, 'red');
        assert.equal(state.players[1].color, 'yellow');
      }
      let steps = 0;
      while (state.phase !== 'FINISHED' && steps < 4000) {
        const cur = getCurrentPlayer(state);
        state = rollDice(state, cur.id).state;
        if (state.phase === 'MOVE' && getCurrentPlayer(state).id === cur.id) {
          const auto = getAutoMoveToken(state, cur.id);
          const chosen = auto !== null ? auto : getLegalMoves(state, cur.id)[0];
          state = moveToken(state, cur.id, chosen).state;
        }
        steps += 1;
      }
      assert.equal(state.phase, 'FINISHED');
      assert.ok(state.winnerId);
    }
  });

  it('records prevProgress on captured tokens across all four colors and path wraparound', () => {
    // 4-player game: red (0), green (13), yellow (26), blue (39)
    // Test 1: Red captures Yellow at global track 28 (Yellow progress 2, near Yellow start)
    // Test 2: Yellow wraps around track 51 -> 0 -> 2 (Yellow progress 28) and captures Red at global track 2 (Red progress 2)
    // Test 3: Green captures Blue at global track 42 (Blue progress 3)
    const pairs = [
      { moverIdx: 0, oppIdx: 2, moverProgBefore: 25, oppProg: 2, dice: 3 },   // Red 25+3=28 captures Yellow at 2 (global 28)
      { moverIdx: 2, oppIdx: 0, moverProgBefore: 25, oppProg: 2, dice: 3 },   // Yellow 25+3=28 wraps around -> global 2, captures Red at 2
      { moverIdx: 1, oppIdx: 3, moverProgBefore: 26, oppProg: 3, dice: 3 },   // Green 26+3=29 -> global 42, captures Blue at 3 (global 42)
      { moverIdx: 3, oppIdx: 1, moverProgBefore: 25, oppProg: 2, dice: 3 },   // Blue 25+3=28 -> global 15, captures Green at 2 (global 15)
    ];

    for (const c of pairs) {
      let s = createGameState([
        { id: 'p_red', name: 'Red' },
        { id: 'p_green', name: 'Green' },
        { id: 'p_yellow', name: 'Yellow' },
        { id: 'p_blue', name: 'Blue' },
      ]);
      s.currentTurnIndex = c.moverIdx;
      s.phase = 'MOVE';
      s.diceValue = c.dice;
      s.players[c.moverIdx].tokens[0] = c.moverProgBefore;
      s.players[c.oppIdx].tokens[1] = c.oppProg;

      const res = moveToken(s, s.players[c.moverIdx].id, 0);
      assert.equal(res.ok, true);
      assert.equal(res.state.lastEvent.type, 'CAPTURE');
      assert.equal(res.state.lastEvent.captured.length, 1);
      assert.equal(res.state.lastEvent.captured[0].color, s.players[c.oppIdx].color);
      assert.equal(res.state.lastEvent.captured[0].tokenIndex, 1);
      assert.equal(res.state.lastEvent.captured[0].prevProgress, c.oppProg);
      assert.equal(res.state.players[c.oppIdx].tokens[1], -1);
    }
  });
});
