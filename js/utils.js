import { PEER_ROOM_PREFIX } from './config.js';

/**
 * Utility helpers: sanitization, cryptographic IDs, URL handling, rate limiting.
 */

/**
 * Returns cryptographically random integer in [0, max).
 */
export function cryptoRandomInt(max) {
  if (!Number.isInteger(max) || max <= 0) {
    throw new RangeError('max must be a positive integer');
  }
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Web Crypto API is required for secure randomness');
  }
  const range = 0x100000000;
  const limit = range - (range % max);
  const buf = new Uint32Array(1);
  let val;
  do {
    cryptoObj.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return val % max;
}

/**
 * Generates a cryptographically random 6-digit numeric room code (e.g. 482719).
 */
export function generateRoomCode() {
  return String(cryptoRandomInt(900000) + 100000);
}

/**
 * Validates 6-digit numeric room code format.
 */
export function isValidRoomCode(code) {
  if (typeof code !== 'string') return false;
  const cleaned = normalizeRoomCode(code);
  return /^\d{6}$/.test(cleaned);
}

/**
 * Normalizes a room code input.
 */
export function normalizeRoomCode(code) {
  if (typeof code !== 'string') return '';
  return code.replace(/\s+/g, '').trim();
}

/**
 * Maps a 6-digit room code to the internal PeerJS room identifier.
 */
export function toPeerRoomId(roomCode) {
  return `${PEER_ROOM_PREFIX}${normalizeRoomCode(roomCode)}`;
}

/**
 * Generates a unique event/client ID.
 */
export function generateId(prefix = 'id') {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += cryptoRandomInt(16).toString(16);
  }
  return `${prefix}_${hex}`;
}

/**
 * Sanitizes player nickname: strips control chars, HTML tags, collapses whitespace, limits length.
 */
export function sanitizeNickname(raw, fallback = 'Player') {
  if (typeof raw !== 'string') return fallback;
  const stripped = raw
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 18);
  return stripped.length > 0 ? stripped : fallback;
}

/**
 * Escapes HTML special characters to prevent XSS.
 */
export function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds a shareable invitation link compatible with GitHub Pages subdirectories.
 */
export function buildInviteLink(roomCode, locationObj = globalThis.location) {
  if (!locationObj) return `?room=${encodeURIComponent(roomCode)}`;
  const url = new URL(locationObj.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', roomCode);
  return url.toString();
}

/**
 * Extracts room code from URL query parameters.
 */
export function getRoomFromUrl(locationObj = globalThis.location) {
  if (!locationObj) return '';
  const url = new URL(locationObj.href);
  const room = url.searchParams.get('room');
  return room ? normalizeRoomCode(room) : '';
}

/**
 * Simple per-peer sliding-window rate limiter.
 */
export class RateLimiter {
  constructor(maxPerSecond = 15) {
    this.maxPerSecond = maxPerSecond;
    this.buckets = new Map();
  }

  allow(key, now = Date.now()) {
    const timestamps = this.buckets.get(key) || [];
    const cutoff = now - 1000;
    const recent = timestamps.filter((t) => t > cutoff);
    if (recent.length >= this.maxPerSecond) {
      this.buckets.set(key, recent);
      return false;
    }
    recent.push(now);
    this.buckets.set(key, recent);
    return true;
  }

  remove(key) {
    this.buckets.delete(key);
  }
}

/**
 * Deep clones plain JSON-serializable state objects.
 */
export function cloneState(obj) {
  return structuredClone(obj);
}
