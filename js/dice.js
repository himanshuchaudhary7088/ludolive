/**
 * Realistic 3D 6-Face Ivory Dice UI controller.
 */
const PIP_MAP = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

// Target [rotateX, rotateY] in degrees to bring each face to the front
const FACE_ROTATIONS = {
  1: [0, 0],
  2: [0, -90],
  3: [-90, 0],
  4: [90, 0],
  5: [0, 90],
  6: [0, 180],
};

export class DiceUI {
  constructor(btnEl, faceEl, turnDotEl, turnTextEl) {
    this.btnEl = btnEl;
    this.faceEl = faceEl;
    this.turnDotEl = turnDotEl;
    this.turnTextEl = turnTextEl;
    this.spinX = 0;
    this.spinY = 0;
    this.spinZ = 0;
    this._buildCube();
  }

  _buildCube() {
    this.faceEl.innerHTML = '';
    for (let v = 1; v <= 6; v += 1) {
      const face = document.createElement('span');
      face.className = `dice-3d-face face-${v}`;
      const active = new Set(PIP_MAP[v]);
      for (let i = 0; i < 9; i += 1) {
        const pip = document.createElement('span');
        pip.className = active.has(i) ? 'pip on' : 'pip';
        face.appendChild(pip);
      }
      this.faceEl.appendChild(face);
    }
    this._snapToFace(6);
  }

  _snapToFace(value) {
    const [rx, ry] = FACE_ROTATIONS[value] || FACE_ROTATIONS[6];
    this.faceEl.style.transform = `rotateX(${rx}deg) rotateY(${ry}deg)`;
    this.faceEl.dataset.value = String(value || 6);
  }

  render({ diceValue, canRoll, currentPlayer, isMyTurn, phase, colorHex, isBotThinking = false, isPassAndPlay = false, skipFaceSnap = false }) {
    if (!skipFaceSnap && diceValue) {
      this.faceEl.dataset.value = String(diceValue);
    }
    this.btnEl.disabled = !canRoll;

    if (currentPlayer) {
      this.turnDotEl.style.background = colorHex;
      const panel = this.btnEl.closest('.dice-panel');
      if (panel) panel.style.setProperty('--turn-accent', colorHex);
      if (phase === 'FINISHED') {
        this.turnTextEl.textContent = `${currentPlayer.name} Wins!`;
      } else if (isBotThinking) {
        this.turnTextEl.textContent = `${currentPlayer.name} rolling...`;
      } else if (isPassAndPlay) {
        this.turnTextEl.textContent = phase === 'ROLL' ? `${currentPlayer.name}'s Turn — Tap Dice!` : `${currentPlayer.name} — Pick a Pawn`;
      } else if (isMyTurn) {
        this.turnTextEl.textContent = phase === 'ROLL' ? 'Your Turn — Tap Dice!' : 'Pick a Pawn';
      } else {
        this.turnTextEl.textContent = `${currentPlayer.name}'s Turn`;
      }
    }
  }

  /**
   * Plays a 640ms leaping multi-axis 3D tumble animation ending on the exact authoritative diceValue.
   */
  triggerRollAnimation(diceValue) {
    const target = diceValue >= 1 && diceValue <= 6 ? diceValue : 6;
    const stepX = this.spinX % 2 === 0 ? 720 : 1080;
    const stepY = this.spinY % 2 === 0 ? 1080 : 720;
    this.spinX += stepX;
    this.spinY += stepY;
    this.spinZ += 360;
    const [rx, ry] = FACE_ROTATIONS[target];

    this.btnEl.classList.remove('rolling', 'landed');
    void this.btnEl.offsetWidth;
    this.btnEl.classList.add('rolling');

    this.faceEl.style.transform = `rotateX(${this.spinX + rx}deg) rotateY(${this.spinY + ry}deg) rotateZ(${this.spinZ}deg)`;
    this.faceEl.dataset.value = String(target);

    return new Promise((resolve) => {
      setTimeout(() => {
        this.btnEl.classList.remove('rolling');
        this.btnEl.classList.add('landed');
        setTimeout(() => this.btnEl.classList.remove('landed'), 240);
        resolve();
      }, 640);
    });
  }
}
