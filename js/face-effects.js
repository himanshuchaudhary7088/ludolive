import { EFFECT_DURATION_MS } from './config.js';

/**
 * Event-based Face Effects Manager.
 * Uses MediaPipe Face Landmarker (loaded dynamically only when needed) to position
 * emojis & crowns relative to facial landmarks, with a lightweight centered fallback.
 */
export class FaceEffectsManager {
  constructor() {
    this.enabled = true;
    this.landmarker = null;
    this.loadingPromise = null;
    this.activeEffects = new Map(); // playerId -> { type, timerId, rafId }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.clearAll();
    }
  }

  async ensureLoaded() {
    if (this.landmarker) return this.landmarker;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      try {
        const vision = await import(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs'
        );
        const { FaceLandmarker, FilesetResolver } = vision;
        const filesetResolver = await FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
        );
        this.landmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
        });
        return this.landmarker;
      } catch {
        // Gracefully fall back to panel-centered overlays
        return null;
      }
    })();

    return this.loadingPromise;
  }

  clearPlayerEffect(playerId, overlayEl) {
    const existing = this.activeEffects.get(playerId);
    if (existing) {
      clearTimeout(existing.timerId);
      cancelAnimationFrame(existing.rafId);
      this.activeEffects.delete(playerId);
    }
    if (overlayEl) {
      overlayEl.innerHTML = '';
    }
  }

  clearAll() {
    for (const [playerId, entry] of this.activeEffects.entries()) {
      clearTimeout(entry.timerId);
      cancelAnimationFrame(entry.rafId);
      if (entry.overlayEl) entry.overlayEl.innerHTML = '';
      this.activeEffects.delete(playerId);
    }
  }

  /**
   * Triggers a timed or persistent effect on a player's video/avatar panel.
   * effectType: 'LAUGH' | 'CRY' | 'WINNER' | 'LOSER'
   */
  async triggerEffect({ playerId, effectType, videoEl, overlayEl, durationMs = EFFECT_DURATION_MS }) {
    if (!this.enabled || !overlayEl) return;

    this.clearPlayerEffect(playerId, overlayEl);

    const elements = this._createEffectDom(effectType, overlayEl);
    let lastDetect = 0;

    const updatePosition = (facePoint) => {
      // Mirror X coordinate for local mirrored preview, or use normalized coords
      const xPct = facePoint ? facePoint.x * 100 : 50;
      const yPct = facePoint ? facePoint.y * 100 : 50;

      if (elements.main) {
        elements.main.style.left = `${xPct}%`;
        elements.main.style.top = `${yPct}%`;
      }
      if (elements.crown) {
        const crownY = facePoint ? Math.max(12, (facePoint.foreheadY * 100) - 4) : 22;
        elements.crown.style.left = `${xPct}%`;
        elements.crown.style.top = `${crownY}%`;
      }
      if (elements.tears) {
        elements.tears.forEach((tear, idx) => {
          const offset = idx === 0 ? -9 : 9;
          tear.style.left = `calc(${xPct}% + ${offset}px)`;
          tear.style.top = `calc(${yPct}% + 4px)`;
        });
      }
    };

    // Initial centered placement (instant, zero lag)
    updatePosition(null);

    const isVideoReady = videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0;
    let rafId = 0;

    if (isVideoReady) {
      const landmarker = await this.ensureLoaded();
      if (landmarker && this.enabled && !document.hidden) {
        const trackLoop = (now) => {
          if (!this.activeEffects.has(playerId)) return;
          // Throttle face tracking to ~10 FPS for mobile performance
          if (now - lastDetect >= 100 && videoEl.readyState >= 2) {
            lastDetect = now;
            try {
              const res = landmarker.detectForVideo(videoEl, now);
              const landmarks = res?.faceLandmarks?.[0];
              if (landmarks && landmarks.length > 10) {
                const nose = landmarks[1];
                const forehead = landmarks[10];
                const isMirrored = getComputedStyle(videoEl).transform !== 'none';
                const x = isMirrored ? 1 - nose.x : nose.x;
                updatePosition({ x, y: nose.y, foreheadY: forehead.y });
              }
            } catch {
              // Keep last position on transient error
            }
          }
          rafId = requestAnimationFrame(trackLoop);
          const entry = this.activeEffects.get(playerId);
          if (entry) entry.rafId = rafId;
        };
        rafId = requestAnimationFrame(trackLoop);
      }
    }

    const timerId =
      durationMs > 0
        ? setTimeout(() => {
            this.clearPlayerEffect(playerId, overlayEl);
          }, durationMs)
        : 0;

    this.activeEffects.set(playerId, { timerId, rafId, overlayEl });
  }

  _createEffectDom(effectType, overlayEl) {
    const result = { main: null, crown: null, tears: [] };

    if (effectType === 'LAUGH') {
      const el = document.createElement('div');
      el.className = 'effect-sprite';
      el.dataset.effect = 'LAUGH';
      el.setAttribute('aria-label', 'Laughing reaction');
      el.innerHTML = `
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill="#FFE082" stroke="#D99B26" stroke-width="3"/>
          <ellipse cx="22" cy="44" rx="6" ry="3.5" fill="#F2A7A0" opacity="0.8"/>
          <ellipse cx="58" cy="44" rx="6" ry="3.5" fill="#F2A7A0" opacity="0.8"/>
          <path d="M22 33 Q28 25 34 33" fill="none" stroke="#453B46" stroke-width="3.5" stroke-linecap="round"/>
          <path d="M46 33 Q52 25 58 33" fill="none" stroke="#453B46" stroke-width="3.5" stroke-linecap="round"/>
          <path d="M24 46 Q40 64 56 46 Z" fill="#E07A72" stroke="#453B46" stroke-width="2.5" stroke-linejoin="round"/>
          <path d="M31 53 Q40 59 49 53" fill="#F7C0BB"/>
        </svg>
      `;
      overlayEl.appendChild(el);
      result.main = el;
    } else if (effectType === 'CRY') {
      const el = document.createElement('div');
      el.className = 'effect-sprite';
      el.dataset.effect = 'CRY';
      el.setAttribute('aria-label', 'Crying reaction');
      el.innerHTML = `
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill="#A6BCE8" stroke="#5B7EC2" stroke-width="3"/>
          <path d="M22 36 Q28 41 34 36" fill="none" stroke="#453B46" stroke-width="3.2" stroke-linecap="round"/>
          <path d="M46 36 Q52 41 58 36" fill="none" stroke="#453B46" stroke-width="3.2" stroke-linecap="round"/>
          <path d="M28 56 Q40 46 52 56" fill="none" stroke="#453B46" stroke-width="3.2" stroke-linecap="round"/>
        </svg>
      `;
      overlayEl.appendChild(el);
      result.main = el;

      for (let i = 0; i < 2; i += 1) {
        const tear = document.createElement('div');
        tear.className = 'tear-drop';
        if (i === 1) tear.style.animationDelay = '0.35s';
        overlayEl.appendChild(tear);
        result.tears.push(tear);
      }
    } else if (effectType === 'WINNER') {
      const crown = document.createElement('div');
      crown.className = 'effect-crown';
      crown.dataset.effect = 'CROWN';
      crown.setAttribute('aria-label', 'Winner crown');
      crown.innerHTML = `
        <svg viewBox="0 0 80 56" aria-hidden="true">
          <path d="M8 46 L14 14 L30 28 L40 8 L50 28 L66 14 L72 46 Z" fill="#EFD18B" stroke="#B98E2E" stroke-width="3" stroke-linejoin="round"/>
          <rect x="10" y="42" width="60" height="8" rx="4" fill="#CFA342"/>
          <circle cx="40" cy="8" r="4" fill="#F2A7A0"/>
          <circle cx="14" cy="14" r="3.5" fill="#A6BCE8"/>
          <circle cx="66" cy="14" r="3.5" fill="#A8C9A2"/>
        </svg>
      `;
      overlayEl.appendChild(crown);
      result.crown = crown;

      const el = document.createElement('div');
      el.className = 'effect-sprite';
      el.dataset.effect = 'WINNER';
      el.setAttribute('aria-label', 'Winner celebration');
      el.innerHTML = `
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill="#FFE082" stroke="#D99B26" stroke-width="3"/>
          <ellipse cx="22" cy="44" rx="5.5" ry="3.2" fill="#F2A7A0" opacity="0.85"/>
          <ellipse cx="58" cy="44" rx="5.5" ry="3.2" fill="#F2A7A0" opacity="0.85"/>
          <path d="M23 34 Q28 27 33 34" fill="none" stroke="#453B46" stroke-width="3.2" stroke-linecap="round"/>
          <path d="M47 34 Q52 27 57 34" fill="none" stroke="#453B46" stroke-width="3.2" stroke-linecap="round"/>
          <path d="M27 48 Q40 60 53 48" fill="none" stroke="#453B46" stroke-width="3.5" stroke-linecap="round"/>
        </svg>
      `;
      overlayEl.appendChild(el);
      result.main = el;
    } else if (effectType === 'LOSER') {
      const el = document.createElement('div');
      el.className = 'effect-sprite';
      el.dataset.effect = 'LOSER';
      el.setAttribute('aria-label', 'Sad reaction');
      el.innerHTML = `
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill="#E2D9EC" stroke="#856BB8" stroke-width="3"/>
          <circle cx="29" cy="35" r="3.5" fill="#453B46"/>
          <circle cx="51" cy="35" r="3.5" fill="#453B46"/>
          <path d="M30 54 Q40 46 50 54" fill="none" stroke="#453B46" stroke-width="3.2" stroke-linecap="round"/>
        </svg>
      `;
      overlayEl.appendChild(el);
      result.main = el;
    }

    return result;
  }
}
