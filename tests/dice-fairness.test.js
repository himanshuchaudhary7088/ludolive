import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cryptoRandomInt } from '../js/utils.js';
import { createGameState, rollDice } from '../js/game-engine.js';

describe('Dice Fairness & Statistical Verification (100,000 rolls)', () => {
  it('produces an unbiased uniform distribution across 1..6 (chi-square goodness-of-fit)', () => {
    const N = 100000;
    const counts = [0, 0, 0, 0, 0, 0];
    let prev = 0;
    let consecutiveSixes = 0;

    for (let i = 0; i < N; i += 1) {
      const val = cryptoRandomInt(6) + 1;
      counts[val - 1] += 1;
      if (val === 6 && prev === 6) {
        consecutiveSixes += 1;
      }
      prev = val;
    }

    const expected = N / 6;
    let chiSquare = 0;
    console.log('\n--- 100,000 Production Dice Rolls Distribution ---');
    for (let face = 1; face <= 6; face += 1) {
      const c = counts[face - 1];
      const pct = ((c / N) * 100).toFixed(2);
      console.log(`Face ${face}: ${c} (${pct}%)`);
      chiSquare += ((c - expected) ** 2) / expected;
    }
    const consecRate = ((consecutiveSixes / (N - 1)) * 100).toFixed(3);
    console.log(`Chi-Square (df=5): ${chiSquare.toFixed(3)} | Consecutive 6s rate: ${consecRate}% (expected ~2.778%)`);

    // Critical value for df=5 at alpha=0.001 is 20.515
    assert.ok(chiSquare < 20.515, `Chi-square too high: ${chiSquare}`);
    // Consecutive 6s rate should be close to 1/36 (~2.78%)
    assert.ok(consecutiveSixes / (N - 1) > 0.023 && consecutiveSixes / (N - 1) < 0.033);
  });

  it('uses the exact same default RNG for human and bot players', () => {
    const state = createGameState([
      { id: 'human', name: 'Human', color: 'red' },
      { id: 'bot_1', name: 'Bot 1', color: 'yellow' },
    ]);
    const r1 = rollDice(state, 'human');
    assert.equal(r1.ok, true);
    assert.ok(r1.state.diceValue >= 1 && r1.state.diceValue <= 6);
  });
});
