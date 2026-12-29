import {
  MAIN_TRACK_COORDS,
  HOME_LANE_COORDS,
  START_INDEX_BY_COLOR,
  STAR_TRACK_INDICES,
} from './config.js';
import { getTokenBoardPosition } from './game-engine.js';

/**
 * Renders the 15x15 traditional Ludo board and updates tokens smoothly.
 */
export class BoardRenderer {
  constructor(containerEl, onTokenClick) {
    this.containerEl = containerEl;
    this.onTokenClick = onTokenClick;
    this.tokenElements = new Map(); // key: `${color}-${tokenIndex}` -> HTMLElement
    this._buildBoard();
  }

  _buildBoard() {
    this.containerEl.innerHTML = '';

    const frame = document.createElement('div');
    frame.className = 'board-inner-frame';
    this.containerEl.appendChild(frame);

    // 1. 15x15 Grid Cells
    const grid = document.createElement('div');
    grid.className = 'board-grid';

    const cellMap = new Map();
    for (let r = 0; r < 15; r += 1) {
      for (let c = 0; c < 15; c += 1) {
        const cell = document.createElement('div');
        cell.className = 'board-cell';
        grid.appendChild(cell);
        cellMap.set(`${r},${c}`, cell);
      }
    }

    // Mark start squares
    for (const [color, startIdx] of Object.entries(START_INDEX_BY_COLOR)) {
      const [r, c] = MAIN_TRACK_COORDS[startIdx];
      const cell = cellMap.get(`${r},${c}`);
      if (cell) {
        cell.classList.add(`cell-${color}`);
        cell.textContent = '★';
      }
    }

    // Mark star safe squares
    for (const starIdx of STAR_TRACK_INDICES) {
      const [r, c] = MAIN_TRACK_COORDS[starIdx];
      const cell = cellMap.get(`${r},${c}`);
      if (cell) {
        cell.classList.add('cell-star');
        cell.textContent = '★';
      }
    }

    // Mark colored home lanes
    for (const [color, coords] of Object.entries(HOME_LANE_COORDS)) {
      for (const [r, c] of coords) {
        const cell = cellMap.get(`${r},${c}`);
        if (cell) {
          cell.classList.add(`cell-${color}`);
        }
      }
    }

    frame.appendChild(grid);

    // 2. 6x6 Corner Yards
    for (const color of ['red', 'green', 'yellow', 'blue']) {
      const yard = document.createElement('div');
      yard.className = `yard yard-${color}`;
      const inner = document.createElement('div');
      inner.className = 'yard-inner';
      for (let i = 0; i < 4; i += 1) {
        const slot = document.createElement('div');
        slot.className = 'yard-slot';
        inner.appendChild(slot);
      }
      yard.appendChild(inner);
      frame.appendChild(yard);
    }

    // 3. 3x3 Center Finishing Triangles (Theme-aware Medallion)
    const center = document.createElement('div');
    center.className = 'center-home';
    center.innerHTML = `
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon class="center-tri-red" points="0,0 50,50 0,100" fill="#F2A7A0" stroke="#453B46" stroke-opacity="0.22" stroke-width="1.4" />
        <polygon class="center-tri-green" points="0,0 100,0 50,50" fill="#A8C9A2" stroke="#453B46" stroke-opacity="0.22" stroke-width="1.4" />
        <polygon class="center-tri-yellow" points="100,0 100,100 50,50" fill="#EFD18B" stroke="#453B46" stroke-opacity="0.22" stroke-width="1.4" />
        <polygon class="center-tri-blue" points="0,100 50,50 100,100" fill="#A6BCE8" stroke="#453B46" stroke-opacity="0.22" stroke-width="1.4" />
        <circle cx="50" cy="50" r="14" fill="#FFFDF9" stroke="#453B46" stroke-opacity="0.22" stroke-width="1.5" />
        <text x="50" y="54" text-anchor="middle" font-size="13" fill="#856BB8">★</text>
      </svg>
    `;
    frame.appendChild(center);

    // 4. Tokens Layer
    this.tokensLayer = document.createElement('div');
    this.tokensLayer.className = 'tokens-layer';
    frame.appendChild(this.tokensLayer);
  }

  /**
   * Updates token positions and legal-move highlights.
   */
  renderState(state, localPlayerId, legalMoves = [], skipKeys = new Set()) {
    if (!state) return;

    const activeKeys = new Set();
    const cellGroups = new Map(); // group tokens sharing the exact same cell for slight visual offset

    for (const player of state.players) {
      for (let i = 0; i < player.tokens.length; i += 1) {
        const progress = player.tokens[i];
        const [r, c] = getTokenBoardPosition(player.color, progress, i);
        const posKey = `${r.toFixed(1)},${c.toFixed(1)}`;
        if (!cellGroups.has(posKey)) cellGroups.set(posKey, []);
        cellGroups.get(posKey).push({ player, tokenIndex: i, r, c });
      }
    }

    const currentPlayer = state.players[state.currentTurnIndex];
    const isMyMovePhase =
      state.phase === 'MOVE' && currentPlayer && currentPlayer.id === localPlayerId;

    for (const group of cellGroups.values()) {
      const count = group.length;
      group.forEach((item, idx) => {
        const { player, tokenIndex, r, c } = item;
        const key = `${player.color}-${tokenIndex}`;
        activeKeys.add(key);

        let el = this.tokenElements.get(key);
        if (!el) {
          el = document.createElement('button');
          el.type = 'button';
          el.className = `ludo-token token-${player.color}`;
          el.setAttribute('aria-label', `${player.color} token ${tokenIndex + 1}`);
          el.addEventListener('click', () => {
            if (el.classList.contains('legal') && this.onTokenClick) {
              this.onTokenClick(tokenIndex);
            }
          });
          this.tokensLayer.appendChild(el);
          this.tokenElements.set(key, el);
        }

        if (!skipKeys.has(key)) {
          // Offset stacked tokens slightly so all remain visible & clickable
          let offsetX = 0;
          let offsetY = 0;
          if (count > 1) {
            const angle = (idx / count) * Math.PI * 2;
            offsetX = Math.cos(angle) * 1.15;
            offsetY = Math.sin(angle) * 1.15;
          }

          const leftPct = ((c + 0.5) / 15) * 100 + offsetX;
          const topPct = ((r + 0.5) / 15) * 100 + offsetY;
          el.style.left = `${leftPct}%`;
          el.style.top = `${topPct}%`;
        }

        const isLegal = isMyMovePhase && player.id === localPlayerId && legalMoves.includes(tokenIndex);
        el.classList.toggle('legal', isLegal);
        el.disabled = !isLegal;
      });
    }

    // Remove tokens for players no longer in state
    for (const [key, el] of this.tokenElements.entries()) {
      if (!activeKeys.has(key)) {
        el.remove();
        this.tokenElements.delete(key);
      }
    }
  }

  /**
   * Animates a token cell-by-cell from fromProgress to toProgress with hopping motion.
   */
  async animateTokenMove({ color, tokenIndex, fromProgress, toProgress, stepMs = 200, onStep, isCancelled }) {
    const key = `${color}-${tokenIndex}`;
    const el = this.tokenElements.get(key);
    if (!el) return;

    const steps =
      fromProgress === -1
        ? [0]
        : Array.from({ length: Math.max(0, toProgress - fromProgress) }, (_, i) => fromProgress + i + 1);

    for (const prog of steps) {
      if (isCancelled?.()) break;
      const [r, c] = getTokenBoardPosition(color, prog, tokenIndex);
      el.classList.remove('hopping');
      void el.offsetWidth;
      el.classList.add('hopping');
      el.style.left = `${((c + 0.5) / 15) * 100}%`;
      el.style.top = `${((r + 0.5) / 15) * 100}%`;
      if (onStep) onStep(prog);
      await new Promise((res) => setTimeout(res, stepMs));
    }
    el.classList.remove('hopping');
  }

  /**
   * Animates captured tokens backward along their own color-specific travelled path
   * through their starting square and back into their home-yard slot.
   */
  async animateCapturedTokens(captured, { stepMs = 48, onStep, isCancelled } = {}) {
    if (!captured || captured.length === 0) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    if (prefersReducedMotion) {
      for (const cap of captured) {
        const el = this.tokenElements.get(`${cap.color}-${cap.tokenIndex}`);
        if (!el) continue;
        const [r, c] = getTokenBoardPosition(cap.color, -1, cap.tokenIndex);
        el.style.left = `${((c + 0.5) / 15) * 100}%`;
        el.style.top = `${((r + 0.5) / 15) * 100}%`;
      }
      return;
    }

    await Promise.all(
      captured.map(async (cap) => {
        const el = this.tokenElements.get(`${cap.color}-${cap.tokenIndex}`);
        if (!el) return;

        const startProg =
          Number.isInteger(cap.prevProgress) && cap.prevProgress >= 0 ? cap.prevProgress : 0;

        for (let prog = startProg - 1; prog >= 0; prog -= 1) {
          if (isCancelled?.()) break;
          const [r, c] = getTokenBoardPosition(cap.color, prog, cap.tokenIndex);
          el.classList.remove('hopping-reverse');
          void el.offsetWidth;
          el.classList.add('hopping-reverse');
          el.style.left = `${((c + 0.5) / 15) * 100}%`;
          el.style.top = `${((r + 0.5) / 15) * 100}%`;
          if (onStep) onStep(prog, cap);
          await new Promise((res) => setTimeout(res, stepMs));
        }
        el.classList.remove('hopping-reverse');
        if (isCancelled?.()) return;

        // Final transition from starting square (0) into home-yard slot (-1)
        el.classList.add('returning');
        const [baseR, baseC] = getTokenBoardPosition(cap.color, -1, cap.tokenIndex);
        el.style.left = `${((baseC + 0.5) / 15) * 100}%`;
        el.style.top = `${((baseR + 0.5) / 15) * 100}%`;
        await new Promise((res) => setTimeout(res, Math.min(240, stepMs * 4 + 80)));
        el.classList.remove('returning');
      })
    );
  }
}
