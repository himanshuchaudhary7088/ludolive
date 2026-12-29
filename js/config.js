/**
 * LudoLive Configuration & Board Geometry Constants
 */

export const PLAYER_COLORS = ['red', 'green', 'yellow', 'blue'];

export const PLAYER_COUNT_COLORS = {
  2: ['red', 'yellow'], // Opposite corners for balanced 2-player gameplay
  3: ['red', 'green', 'yellow'],
  4: ['red', 'green', 'yellow', 'blue'],
};

export const COLOR_META = {
  red: { label: 'Peach', hex: '#E8837B', dark: '#C85E56', light: '#F2A7A0' },
  green: { label: 'Sage', hex: '#7FB378', dark: '#5B8E55', light: '#A8C9A2' },
  yellow: { label: 'Honey', hex: '#DFB656', dark: '#B98E2E', light: '#EFD18B' },
  blue: { label: 'Powder', hex: '#7A99D6', dark: '#5473B3', light: '#A6BCE8' },
};

export const COLOR_META_RICH = {
  red: { label: 'Red', hex: '#CE514E', dark: '#9E302D', light: '#EE8582' },
  green: { label: 'Green', hex: '#4A9862', dark: '#2F6E43', light: '#78C28E' },
  yellow: { label: 'Yellow', hex: '#D6A128', dark: '#9E7312', light: '#F0C45C' },
  blue: { label: 'Blue', hex: '#487CC5', dark: '#2E5896', light: '#7EA9E3' },
};

export function getColorMeta(color, isRich = false) {
  const map = isRich ? COLOR_META_RICH : COLOR_META;
  return map[color] || COLOR_META.red;
}

/**
 * 52-cell clockwise outer track on a 15x15 grid (0-indexed [row, col]).
 * Index 0 is Red's start square at (6, 1).
 */
export const MAIN_TRACK_COORDS = [
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5], // 0..4 (Red arm top)
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6], // 5..10 (Top arm left)
  [0, 7], [0, 8], // 11..12 (Top turn)
  [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], // 13..17 (Top arm right, 13 = Green start)
  [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14], // 18..23 (Right arm top)
  [7, 14], [8, 14], // 24..25 (Right turn)
  [8, 13], [8, 12], [8, 11], [8, 10], [8, 9], // 26..30 (Right arm bottom, 26 = Yellow start)
  [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8], // 31..36 (Bottom arm right)
  [14, 7], [14, 6], // 37..38 (Bottom turn)
  [13, 6], [12, 6], [11, 6], [10, 6], [9, 6], // 39..43 (Bottom arm left, 39 = Blue start)
  [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0], // 44..49 (Left arm bottom)
  [7, 0], [6, 0], // 50..51 (Left turn)
];

export const START_INDEX_BY_COLOR = {
  red: 0,
  green: 13,
  yellow: 26,
  blue: 39,
};

/**
 * Safe squares on the 52-cell outer track:
 * 4 colored start squares (0, 13, 26, 39) + 4 star squares (8, 21, 34, 47).
 */
export const SAFE_TRACK_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
export const STAR_TRACK_INDICES = new Set([8, 21, 34, 47]);

/**
 * 5 colored home-lane squares per color (progress 51..55).
 */
export const HOME_LANE_COORDS = {
  red: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  green: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  yellow: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
  blue: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
};

/**
 * Final home coordinates inside the 3x3 center (progress === 56).
 */
export const FINAL_HOME_COORDS = {
  red: [7, 6],
  green: [6, 7],
  yellow: [7, 8],
  blue: [8, 7],
};

/**
 * Token base positions inside each 6x6 corner yard (fractional 0-indexed [row, col] center).
 */
export const BASE_TOKEN_COORDS = {
  red: [
    [1.8, 1.8],
    [1.8, 3.2],
    [3.2, 1.8],
    [3.2, 3.2],
  ],
  green: [
    [1.8, 10.8],
    [1.8, 12.2],
    [3.2, 10.8],
    [3.2, 12.2],
  ],
  yellow: [
    [10.8, 10.8],
    [10.8, 12.2],
    [12.2, 10.8],
    [12.2, 12.2],
  ],
  blue: [
    [10.8, 1.8],
    [10.8, 3.2],
    [12.2, 1.8],
    [12.2, 3.2],
  ],
};

/**
 * Modular ICE servers configuration.
 * Add TURN servers here if deploying for strict symmetric NAT / cellular networks.
 */
export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  // Example TURN configuration:
  // {
  //   urls: 'turn:your-turn-server.example.com:3478',
  //   username: 'user',
  //   credential: 'password',
  // },
];

export const PEER_ROOM_PREFIX = 'ludolive-room-';

export const PEER_CONFIG = {
  debug: 1,
  config: {
    iceServers: ICE_SERVERS,
  },
};

export const VIDEO_CONSTRAINTS = {
  width: { ideal: 320, max: 480 },
  height: { ideal: 240, max: 360 },
  frameRate: { ideal: 15, max: 20 },
};

export const AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export const EFFECT_DURATION_MS = 3200;

export const RATE_LIMITS = {
  MAX_MESSAGES_PER_SEC: 20,
  MIN_ACTION_INTERVAL_MS: 50,
};

export const MAX_PLAYERS = 4;
export const MIN_PLAYERS = 2;

export const SUPABASE_URL = 'https://gwppgvbhgyfzphqidcts.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_KtMD6tU6yqkLFLm4EDCsng_tKEOIy1h';
export const HEARTBEAT_INTERVAL_MS = 60_000;
