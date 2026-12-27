# LudoLive

A lightweight, production-ready multiplayer Ludo web application with optional live WebRTC video calling and automatic event-based face effects. Built with pure HTML5, CSS3, and Vanilla JavaScript (ES Modules) — 100% static and deployable on GitHub Pages.

## Features

- **Classic 15×15 Ludo Board & Complete Engine**:
  - 2, 3, and 4 players (opposite corners for 2-player games).
  - Cryptographically random host-generated dice (`crypto.getRandomValues`).
  - Release tokens on 6, extra roll on 6 / capture / home entry, 3 consecutive sixes forfeit turn.
  - Safe squares (4 colored start squares + 4 star squares), exact roll required for Home, auto-pass when no legal moves exist.
  - *Rule Variation*: Token blockades are not implemented in v1.
- **Private Multiplayer Rooms (PeerJS)**:
  - Cryptographically random 6-digit numeric room codes (e.g. `482719`, mapped internally to `ludolive-room-482719`) and shareable invitation links (`?room=482719`).
  - Waiting lobby with host approval for incoming join requests, player removal, and reconnection support.
  - Host-authoritative game state with `eventId` deduplication, `stateVersion` ordering, and per-peer rate limiting.
- **Two Game Modes**:
  - **Normal Mode**: No camera/mic access; player avatars with event-based emoji overlays.
  - **Video Call Mode**: Peer-to-peer WebRTC video & audio with Camera ON/OFF, Mic Mute/Unmute, Switch Camera (mobile), and Leave Call controls. Gameplay continues even if camera/mic access is denied.
- **Automatic Event-Based Face Effects (MediaPipe Face Landmarker)**:
  - **Token Capture**: Laughing emoji (`😂`) on the capturer + crying emoji with animated tears (`😭`) on the captured player + laughing/crying sounds (~3.2s).
  - **Game Victory**: Golden crown (`👑`) + celebration (`🥳`) on the winner + sad emoji (`😢`) on losing players + victory/losing sounds.
  - Runs locally in the browser (no biometric data transmitted or stored), with an individual Effects ON/OFF toggle and a panel-centered fallback when face tracking is unavailable.
- **Synthesized Sound System (Web Audio API)**:
  - Original synthesized dice, move, laugh, cry, victory, and losing sounds with autoplay unlock, mute toggle, and volume slider.

## Running Locally

```bash
# Run automated unit & protocol tests (Node.js 18+)
npm test

# Serve locally on http://localhost:4173
npm run serve
```

> **Note**: Browsers require HTTPS (or `localhost`) for `navigator.mediaDevices.getUserMedia` (camera & microphone).

## Deploying to GitHub Pages

1. Push this repository to GitHub (the `.nojekyll` file is already included so ES modules and folders load cleanly).
2. In your GitHub repository, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**, select `main` and `/ (root)`, and click **Save**.
4. Open your published `https://<username>.github.io/<repo>/` URL. All asset paths and invitation links (`?room=482719`) are relative and support repository subdirectories.

## Security, Privacy & Limitations

- **Trusted Friends Model**: The host-authoritative peer-to-peer architecture is designed for playing with trusted friends; it is not a cheat-proof competitive server.
- **Privacy**: No video, audio, or MediaPipe facial landmarks are ever recorded, uploaded, or stored. Nicknames are sanitized and escaped to prevent XSS.
- **Public PeerJS Signaling**: Uses the default public PeerJS signaling server (`0.peerjs.com`). Availability depends on the public service.
- **STUN/TURN Connectivity**: `js/config.js` includes public Google STUN servers. Players behind strict symmetric NATs or certain cellular carriers may require adding a TURN server in `ICE_SERVERS` inside `js/config.js`.
