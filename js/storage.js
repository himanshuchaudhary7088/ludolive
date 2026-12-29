/**
 * Versioned persistence helpers for refresh recovery.
 * Stores match metadata and game state in localStorage, and stable clientId in sessionStorage.
 * Never stores video frames, audio, or biometric data.
 */

const MATCH_STORAGE_KEY = 'ludolive_match_v1';
const CLIENT_ID_KEY = 'ludolive_client_id_v1';
const SNAPSHOT_VERSION = 1;
const MAX_SNAPSHOT_AGE_MS = 1000 * 60 * 60 * 6; // 6 hours

export function getOrCreateSessionClientId(generator) {
  try {
    const existing = sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing && existing.length >= 6) return existing;
    const created = generator('usr');
    sessionStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return generator('usr');
  }
}

export function saveMatchSnapshot(snapshot) {
  try {
    const payload = {
      version: SNAPSHOT_VERSION,
      updatedAt: Date.now(),
      ...snapshot,
    };
    localStorage.setItem(MATCH_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function loadMatchSnapshot() {
  try {
    const raw = localStorage.getItem(MATCH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== SNAPSHOT_VERSION) {
      clearMatchSnapshot();
      return null;
    }
    if (!parsed.updatedAt || Date.now() - parsed.updatedAt > MAX_SNAPSHOT_AGE_MS) {
      clearMatchSnapshot();
      return null;
    }
    return parsed;
  } catch {
    clearMatchSnapshot();
    return null;
  }
}

export function clearMatchSnapshot() {
  try {
    localStorage.removeItem(MATCH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}
