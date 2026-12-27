import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInviteLink,
  escapeHtml,
  generateRoomCode,
  getRoomFromUrl,
  isValidRoomCode,
  RateLimiter,
  sanitizeNickname,
  toPeerRoomId,
} from '../js/utils.js';

describe('Utils & Security Helpers', () => {
  it('generates valid 6-digit numeric room codes and maps to prefixed PeerJS IDs', () => {
    const c1 = generateRoomCode();
    const c2 = generateRoomCode();
    assert.equal(isValidRoomCode(c1), true);
    assert.equal(isValidRoomCode(c2), true);
    assert.match(c1, /^\d{6}$/);
    assert.notEqual(c1, c2);
    assert.equal(isValidRoomCode('INVALID'), false);
    assert.equal(isValidRoomCode('12345'), false);
    assert.equal(toPeerRoomId('482719'), 'ludolive-room-482719');
  });

  it('sanitizes nicknames and escapes HTML to prevent XSS', () => {
    assert.equal(sanitizeNickname('<script>alert(1)</script>Alex'), 'alert(1)Alex');
    assert.equal(sanitizeNickname('   '), 'Player');
    assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  });

  it('builds and parses invite links compatible with GitHub Pages subdirectories', () => {
    const mockLoc = { href: 'https://username.github.io/ludolive/index.html?old=1#hash' };
    const link = buildInviteLink('482719', mockLoc);
    assert.equal(link, 'https://username.github.io/ludolive/index.html?room=482719');
    assert.equal(getRoomFromUrl({ href: link }), '482719');
  });

  it('enforces per-peer rate limits', () => {
    const rl = new RateLimiter(3);
    assert.equal(rl.allow('peer1', 1000), true);
    assert.equal(rl.allow('peer1', 1100), true);
    assert.equal(rl.allow('peer1', 1200), true);
    assert.equal(rl.allow('peer1', 1300), false);
    assert.equal(rl.allow('peer1', 2100), true); // Window expired
  });
});
