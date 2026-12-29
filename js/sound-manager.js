/**
 * Lightweight Web Audio API Sound Manager.
 * Synthesizes original sound effects with zero external audio assets.
 * Deduplicates synchronized events by eventId and respects browser autoplay policies.
 */
export class SoundManager {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.volume = 0.7;
    this.seenEvents = new Set();
  }

  unlock() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  setVolume(vol) {
    const num = Number(vol);
    if (!Number.isNaN(num)) {
      this.volume = Math.max(0, Math.min(1, num));
    }
  }

  _canPlay(eventId) {
    if (!this.enabled || this.volume <= 0) return false;
    if (eventId) {
      if (this.seenEvents.has(eventId)) return false;
      this.seenEvents.add(eventId);
      if (this.seenEvents.size > 200) {
        const first = this.seenEvents.values().next().value;
        this.seenEvents.delete(first);
      }
    }
    this.unlock();
    return Boolean(this.ctx);
  }

  _tone(freq, duration, type = 'sine', delay = 0, gainScale = 0.25, slideTo = null) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    }
    const peak = Math.max(0.001, this.volume * gainScale);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playDiceRoll(eventId) {
    if (!this._canPlay(eventId)) return;
    // Layered wooden rattle clicks + crisp ivory-on-wood landing tap at ~560ms
    const pattern = [
      [260, 0.0],
      [340, 0.07],
      [290, 0.14],
      [370, 0.22],
      [310, 0.32],
      [270, 0.43],
    ];
    pattern.forEach(([freq, delay]) => this._tone(freq, 0.036, 'triangle', delay, 0.15));
    this._tone(170, 0.08, 'sine', 0.56, 0.25, 115);
  }

  playStepTick() {
    if (!this.enabled || this.volume <= 0) return;
    this.unlock();
    if (!this.ctx) return;
    this._tone(520, 0.045, 'sine', 0, 0.12, 620);
  }

  playReverseStepTick() {
    if (!this.enabled || this.volume <= 0) return;
    this.unlock();
    if (!this.ctx) return;
    this._tone(420, 0.038, 'sine', 0, 0.09, 310);
  }

  playTokenMove(eventId) {
    if (!this._canPlay(eventId)) return;
    this._tone(440, 0.08, 'sine', 0, 0.2, 580);
  }

  playLaugh(eventId) {
    if (!this._canPlay(eventId)) return;
    // Playful bouncy chuckle ("ha-ha-ha-ha!")
    [0, 0.12, 0.24, 0.36].forEach((delay, i) => {
      this._tone(520 + i * 35, 0.09, 'triangle', delay, 0.24, 640 + i * 35);
    });
  }

  playCry(eventId) {
    if (!this._canPlay(eventId)) return;
    // Comical descending wah-wah-wah
    this._tone(440, 0.18, 'sawtooth', 0.05, 0.14, 370);
    this._tone(370, 0.22, 'sawtooth', 0.26, 0.14, 290);
    this._tone(290, 0.3, 'sawtooth', 0.5, 0.14, 210);
  }

  playVictory(eventId) {
    if (!this._canPlay(eventId)) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => this._tone(n, 0.22, 'triangle', idx * 0.11, 0.26));
  }

  playLosing(eventId) {
    if (!this._canPlay(eventId)) return;
    const notes = [392, 349.23, 311.13, 261.63];
    notes.forEach((n, idx) => this._tone(n, 0.24, 'sawtooth', idx * 0.16, 0.14));
  }
}
