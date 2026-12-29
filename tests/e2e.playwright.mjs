import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ARTIFACTS_DIR =
  'C:\\Users\\himanshu chaudhary\\.gemini\\antigravity\\brain\\eb1ca9f9-08aa-4b24-a845-3d141b3301bc\\e2e_screenshots';

fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

function startStaticServer(rootDir, port = 4173) {
  const mime = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
  };
  const server = http.createServer((req, res) => {
    let reqPath = req.url.split('?')[0];
    if (reqPath === '/') reqPath = '/index.html';
    const filePath = path.join(rootDir, reqPath);
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function rollAndMove(page, tokenIndex = 0) {
  try {
    await page.waitForSelector('#btn-roll-dice:not([disabled])', { timeout: 10000 });
  } catch (err) {
    const turn = await page.textContent('#turn-text').catch(() => '');
    const dice = await page.getAttribute('#dice-face', 'data-value').catch(() => '');
    throw new Error(`rollAndMove timeout (turn="${turn}", dice="${dice}"): ${err.message}`);
  }
  await page.click('#btn-roll-dice');
  await page.waitForSelector('.ludo-token.legal', { timeout: 3000 }).catch(() => null);
  const legalTokens = await page.$$('.ludo-token.legal');
  if (legalTokens.length > 0) {
    const target = legalTokens[Math.min(tokenIndex, legalTokens.length - 1)];
    await target.evaluate((el) => el.click());
    await page.waitForFunction(
      () => document.querySelectorAll('.ludo-token.legal').length === 0,
      { timeout: 3000 }
    ).catch(async () => {
      const retry = await page.$$('.ludo-token.legal');
      if (retry.length > 0) await retry[0].evaluate((el) => el.click());
    });
    await page.waitForTimeout(150);
  }
}

async function runTests() {
  const results = [];
  const server = await startStaticServer(process.cwd());
  const { port } = server.address();
  const baseUrl = `http://localhost:${port}`;

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--no-sandbox',
    ],
  });

  const record = (name, passed, detail = '') => {
    results.push({ name, passed, detail });
    console.log(`${passed ? 'PASS' : 'FAIL'}: ${name}${detail ? ` — ${detail}` : ''}`);
  };

  try {
    // ==================== TEST SUITE 1: VIDEO CALL MODE + LIVE P2P + CAPTURE + VICTORY ====================
    const ctx1 = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ['camera', 'microphone'],
    });
    const ctx2 = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ['camera', 'microphone'],
    });

    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();

    const p1Errors = [];
    const p2Errors = [];
    const turnstileRequests = [];
    p1.on('pageerror', (e) => p1Errors.push(e.message));
    p2.on('pageerror', (e) => p2Errors.push(e.message));
    p1.on('request', (req) => { if (req.url().includes('turnstile')) turnstileRequests.push(req.url()); });
    p2.on('request', (req) => { if (req.url().includes('turnstile')) turnstileRequests.push(req.url()); });

    // Intercept js/utils.js ONLY in this isolated Playwright test context to supply deterministic dice when __DICE_QUEUE__ has items
    await p1.route('**/js/utils.js', async (route) => {
      const orig = fs.readFileSync(path.join(process.cwd(), 'js', 'utils.js'), 'utf8');
      const patched = orig.replace(
        'export function cryptoRandomInt(max) {',
        'export function cryptoRandomInt(max) {\n  if (max === 6 && globalThis.__DICE_QUEUE__?.length > 0) return globalThis.__DICE_QUEUE__.shift() - 1;'
      );
      await route.fulfill({ contentType: 'application/javascript', body: patched });
    });
    await p1.addInitScript(() => {
      window.__DICE_QUEUE__ = [];
      window.__LUDO_FAST_BOTS__ = true;
    });
    await p2.addInitScript(() => {
      window.__LUDO_FAST_BOTS__ = true;
    });

    await p1.goto(baseUrl, { timeout: 60000 });
    await p2.goto(baseUrl, { timeout: 60000 });

    // 1. Create room with Player 1 in Video Call Mode
    await p1.click('#btn-open-friends');
    await p1.fill('#input-nickname', 'Test Player 1');
    await p1.click('#btn-mode-video');
    await p1.click('#btn-create-room');

    try {
      await p1.waitForSelector('#view-lobby.active', { timeout: 45000 });
    } catch (e) {
      const status = await p1.textContent('#home-status').catch(() => '');
      throw new Error(`Lobby wait failed (homeStatus="${status}", p1Errors=${JSON.stringify(p1Errors)}): ${e.message}`);
    }
    const roomCode = (await p1.textContent('#lobby-room-code')).trim();
    assert.match(roomCode, /^\d{6}$/, `Expected 6-digit room code, got ${roomCode}`);
    record('Create Private Room (6-digit numeric code)', true, `Code: ${roomCode}`);

    // 2. Join room with Player 2 using 6-digit code
    await p2.click('#btn-open-friends');
    await p2.fill('#input-nickname', 'Test Player 2');
    await p2.click('#btn-mode-video');
    await p2.fill('#input-room-code', roomCode);
    await p2.click('#btn-join-room');

    // Host approves Player 2
    await p1.waitForSelector('#lobby-pending-list .btn-primary', { timeout: 15000 });
    await p1.click('#lobby-pending-list .btn-primary');

    await p2.waitForSelector('#view-lobby.active', { timeout: 15000 });
    await p1.waitForFunction(() => document.querySelector('#lobby-player-count')?.textContent === '2');
    record('Real PeerJS Join & Host Approval (2 Players)', true);

    // 3. Start Game
    await p1.click('#btn-start-game');
    await p1.waitForSelector('#view-game.active', { timeout: 10000 });
    await p2.waitForSelector('#view-game.active', { timeout: 10000 });
    assert.equal(await p1.evaluate(() => document.querySelector('#view-game').classList.contains('theme-pastel')), true);
    record('Start Multiplayer Game, Pastel Theme in Video Mode & Sync Board', true);

    // 4. Verify WebRTC Video Streams on both players
    await p1.waitForFunction(
      () => Array.from(document.querySelectorAll('.player-video')).filter((v) => v.srcObject && v.videoWidth > 0).length === 2,
      { timeout: 15000 }
    );
    await p2.waitForFunction(
      () => Array.from(document.querySelectorAll('.player-video')).filter((v) => v.srcObject && v.videoWidth > 0).length === 2,
      { timeout: 15000 }
    );
    await p1.screenshot({ path: path.join(ARTIFACTS_DIR, '01-video-call-p1.png') });
    await p2.screenshot({ path: path.join(ARTIFACTS_DIR, '01-video-call-p2.png') });
    record('WebRTC Bidirectional Video & Audio Streams', true);

    // 5. Camera, Mic & Sound toggles
    await p1.click('#btn-cam-toggle');
    assert.equal(await p1.evaluate(() => document.querySelector('#btn-cam-toggle').classList.contains('off')), true);
    await p1.click('#btn-cam-toggle');

    await p1.click('#btn-mic-toggle');
    assert.equal(await p1.evaluate(() => document.querySelector('#btn-mic-toggle').classList.contains('off')), true);
    await p1.click('#btn-mic-toggle');

    await p1.click('#btn-sound-toggle');
    assert.equal(await p1.evaluate(() => document.querySelector('#btn-sound-toggle').classList.contains('off')), true);
    await p1.click('#btn-sound-toggle');
    record('Camera, Microphone & Sound Toggles', true);

    // 6. Controlled sequence for Token Capture:
    // Red: 6 (base->0), 6 (0->6), 5 (6->11) [turn passes]
    // Yellow: 6 (base->0), 5 (0->5, track 31) [turn passes]
    // Red: 6 (11->17), 6 (17->23), 5 (23->28) [turn passes]
    // Yellow: 2 (5->7, track 33) [turn passes]
    // Red: 5 (28->33, track 33 -> CAPTURES Yellow!)
    await p1.evaluate(() => {
      window.__DICE_QUEUE__.push(6, 6, 5, 6, 5, 6, 6, 5, 2, 5);
    });

    await rollAndMove(p1, 0); // 6
    await rollAndMove(p1, 0); // 6
    await rollAndMove(p1, 0); // 5 -> turn passes to p2

    await rollAndMove(p2, 0); // 6
    await rollAndMove(p2, 0); // 5 -> turn passes to p1

    await rollAndMove(p1, 0); // 6
    await rollAndMove(p1, 0); // 6
    await rollAndMove(p1, 0); // 5 -> turn passes to p2

    await rollAndMove(p2, 0); // 2 -> turn passes to p1

    await rollAndMove(p1, 0); // 5 -> CAPTURES p2!

    // Verify Laughing & Crying emojis + tears appear on BOTH players
    await p1.waitForSelector('.effect-sprite', { timeout: 5000 });
    await p2.waitForSelector('.effect-sprite', { timeout: 5000 });
    const p1Effects = await p1.evaluate(() => Array.from(document.querySelectorAll('.effect-sprite')).map((e) => e.dataset.effect));
    const p2Effects = await p2.evaluate(() => Array.from(document.querySelectorAll('.effect-sprite')).map((e) => e.dataset.effect));
    assert.ok(p1Effects.includes('LAUGH') && p1Effects.includes('CRY'), `P1 effects: ${p1Effects}`);
    assert.ok(p2Effects.includes('LAUGH') && p2Effects.includes('CRY'), `P2 effects: ${p2Effects}`);
    await p1.screenshot({ path: path.join(ARTIFACTS_DIR, '02-capture-effects-p1.png') });
    await p2.screenshot({ path: path.join(ARTIFACTS_DIR, '02-capture-effects-p2.png') });
    record('Token Capture & Laughing/Crying Face Effects Sync', true);

    // 7. Guest Refresh Recovery during active match (uses live Supabase issue_peer_proof + verify_peer_proof)
    await p2.reload();
    try {
      await p2.waitForSelector('#view-game.active', { timeout: 30000 });
    } catch (err) {
      const homeStatus = await p2.textContent('#home-status').catch(() => '');
      const recSub = await p2.textContent('#reconnect-subtitle').catch(() => '');
      throw new Error(`Guest refresh recovery failed (homeStatus="${homeStatus}", recSub="${recSub}"): ${err.message}`);
    }
    record('Online Guest Refresh Recovery (Automatic Reconnection)', true);

    // 8. Winning Condition + Golden Crown + Play Again
    // Red has extra roll (from capture), token 0 at 33, tokens 1..3 at -1. Yellow has all tokens at -1.
    // Finish token 0 (33 -> 56 = 23): 5, 5, 5, 5, 3 (Yellow auto-passes on 1)
    // Finish token 1 (-1 -> 56): 6, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 1
    // Finish token 2 (-1 -> 56): 6, 5...5, 1
    // Finish token 3 (-1 -> 56): 6, 5...5, 1
    const finishTokenFromBase = [
      6, 6, 5, 1, // -> 11, Yellow 1
      6, 6, 5, 1, // -> 28, Yellow 1
      6, 6, 5, 1, // -> 45, Yellow 1
      6, 5,       // -> 56 (home, grants extra roll)
    ];
    const winQueue = [
      5, 1, 5, 1, 5, 1, 5, 1, 3, // token 0: 33 -> 56 (home, grants extra roll)
      ...finishTokenFromBase, // token 1 -> 56
      ...finishTokenFromBase, // token 2 -> 56
      ...finishTokenFromBase, // token 3 -> 56 (VICTORY!)
    ];
    await p1.evaluate((q) => window.__DICE_QUEUE__.push(...q), winQueue);

    // Play until #modal-winner becomes visible
    for (let rollCount = 0; rollCount < 70; rollCount += 1) {
      const won = await p1.evaluate(() => !document.querySelector('#modal-winner').classList.contains('hidden'));
      if (won) break;
      // Wait until either modal opens or one of the players can roll
      await Promise.race([
        p1.waitForSelector('#modal-winner:not(.hidden)', { timeout: 10000 }),
        p1.waitForSelector('#btn-roll-dice:not([disabled])', { timeout: 10000 }),
        p2.waitForSelector('#btn-roll-dice:not([disabled])', { timeout: 10000 }),
      ]).catch(() => null);

      const wonNow = await p1.evaluate(() => !document.querySelector('#modal-winner').classList.contains('hidden'));
      if (wonNow) break;

      const p1Turn = await p1.evaluate(() => !document.querySelector('#btn-roll-dice').disabled);
      const active = p1Turn ? p1 : p2;
      const canRoll = await active.evaluate(() => !document.querySelector('#btn-roll-dice').disabled);
      if (canRoll) {
        await active.click('#btn-roll-dice');
        await active.waitForSelector('.ludo-token.legal', { timeout: 2500 }).catch(() => null);
        const legals = await active.$$('.ludo-token.legal');
        if (legals.length > 0) {
          await legals[0].evaluate((el) => el.click());
        }
      } else {
        const diag = await p1.evaluate(() => ({
          turn: document.querySelector('#turn-text')?.textContent,
          legals: Array.from(document.querySelectorAll('.ludo-token.legal')).map((e) => e.getAttribute('aria-label')),
          dice: document.querySelector('#dice-face')?.dataset.value,
          btnDisabled: document.querySelector('#btn-roll-dice')?.disabled,
        }));
        console.log('STUCK:', rollCount, diag, 'p1Errors:', p1Errors);
        break;
      }
    }

    await p1.waitForSelector('#modal-winner:not(.hidden)', { timeout: 10000 });
    await p2.waitForSelector('#modal-winner:not(.hidden)', { timeout: 10000 });
    const crowns = await p1.$$('.effect-crown');
    assert.ok(crowns.length >= 1, 'Expected golden crown on winner');
    await p1.screenshot({ path: path.join(ARTIFACTS_DIR, '03-victory-p1.png') });
    await p2.screenshot({ path: path.join(ARTIFACTS_DIR, '03-victory-p2.png') });
    record('Winning Condition, Golden Crown & Winner Modal Sync', true);

    // Click Play Again
    await p1.click('#btn-play-again');
    await p1.waitForFunction(() => document.querySelector('#modal-winner').classList.contains('hidden'), { timeout: 5000 });
    await p2.waitForFunction(() => document.querySelector('#modal-winner').classList.contains('hidden'), { timeout: 5000 });
    record('Play Again Resets Match Across Both Players', true);

    // 9. Disconnection handling
    await p2.close({ runBeforeUnload: true });
    await p1.waitForFunction(
      () => document.body.innerText.includes('disconnected'),
      { timeout: 10000 }
    );
    record('Disconnection Detection', true);

    assert.equal(p1Errors.length, 0, `P1 page errors: ${p1Errors.join('; ')}`);
    assert.equal(p2Errors.length, 0, `P2 page errors: ${p2Errors.join('; ')}`);
    assert.equal(turnstileRequests.length, 0, 'Zero Turnstile requests expected in online modes');
    record('Zero Uncaught Page Errors & Zero Turnstile Requests in Online Mode', true);

    await ctx1.close();
    await ctx2.close();

    // ==================== TEST SUITE 2: NORMAL MODE + MOBILE RESPONSIVE + INVITE LINK ====================
    const mCtx1 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const mCtx2 = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const mp1 = await mCtx1.newPage();
    const mp2 = await mCtx2.newPage();

    await mp1.goto(baseUrl, { timeout: 60000 });
    await mp1.click('#btn-open-friends');
    await mp1.fill('#input-nickname', 'Normal Host');
    await mp1.click('#btn-mode-normal');
    await mp1.click('#btn-create-room');
    try {
      await mp1.waitForSelector('#view-lobby.active', { timeout: 45000 });
    } catch (err) {
      const homeStatus = await mp1.textContent('#home-status').catch(() => '');
      throw new Error(`Normal mode lobby wait failed (homeStatus="${homeStatus}"): ${err.message}`);
    }

    const normalCode = (await mp1.textContent('#lobby-room-code')).trim();
    // Join via invitation link (?room=XXXXXX) on mobile viewport
    await mp2.goto(`${baseUrl}/?room=${normalCode}`, { timeout: 60000 });
    assert.equal(await mp2.inputValue('#input-room-code'), normalCode);
    await mp2.fill('#input-nickname', 'Mobile Guest');
    await mp2.click('#btn-mode-normal');
    await mp2.click('#btn-join-room');

    await mp1.waitForSelector('#lobby-pending-list .btn-primary', { timeout: 25000 });
    await mp1.click('#lobby-pending-list .btn-primary');
    await mp2.waitForSelector('#view-lobby.active', { timeout: 25000 });

    await mp1.click('#btn-start-game');
    await mp2.waitForSelector('#view-game.active', { timeout: 10000 });

    const noOverflow = await mp2.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    );
    assert.equal(noOverflow, true, 'Mobile game view has horizontal overflow');
    await mp2.screenshot({ path: path.join(ARTIFACTS_DIR, '04-mobile-normal-mode.png') });
    record('Normal Mode + Invite Link + Mobile Layout (375px, No Overflow)', true);

    await mCtx1.close();
    await mCtx2.close();

    // ==================== TEST SUITE 3: PLAY VS COMPUTER MODE (OFFLINE, NO PEERJS/CAM/SUPABASE) ====================
    const botCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const bp = await botCtx.newPage();
    const botSupabaseRequests = [];
    bp.on('request', (req) => {
      if (req.url().includes('supabase') || req.url().includes('turnstile')) botSupabaseRequests.push(req.url());
    });
    await bp.addInitScript(() => {
      window.__LUDO_FAST_BOTS__ = true;
    });
    await bp.goto(baseUrl);

    await bp.click('#btn-open-computer');
    await bp.click('#bot-color-picker [data-color="blue"]');
    await bp.click('#bot-count-picker [data-count="2"]');
    await bp.click('#bot-diff-picker [data-diff="hard"]');
    await bp.click('#btn-start-computer');

    await bp.waitForSelector('#view-game.active', { timeout: 5000 });
    assert.equal(await bp.evaluate(() => document.querySelector('#view-game').classList.contains('theme-rich')), true);
    assert.equal(await bp.evaluate(() => document.querySelector('#video-controls').classList.contains('hidden')), true);
    assert.equal(await bp.evaluate(() => document.querySelector('#game-conn-status').classList.contains('hidden')), true);
    assert.equal(await bp.evaluate(() => document.querySelectorAll('.robot-avatar').length), 2);

    // Human rolls dice, then bots take turns cleanly
    await bp.click('#btn-roll-dice');
    await bp.waitForTimeout(300);
    const botLegals = await bp.$$('.ludo-token.legal');
    if (botLegals.length > 0) {
      await botLegals[0].evaluate((el) => el.click());
    }
    await bp.waitForTimeout(400);

    // Restart button works and resets cleanly
    await bp.click('#btn-restart-bot');
    await bp.waitForSelector('#btn-roll-dice:not([disabled])', { timeout: 5000 });
    assert.equal(botSupabaseRequests.length, 0, 'Offline Computer Mode must make zero Supabase requests');
    await bp.screenshot({ path: path.join(ARTIFACTS_DIR, '05-vs-computer-mode.png') });
    record('Play vs Computer Mode (2 Hard Bots, Zero Supabase Requests, Restart)', true);

    await botCtx.close();

    // ==================== TEST SUITE 4: PASS & PLAY LOCAL MULTIPLAYER + FOOTER + OFFLINE ====================
    const ppCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pp = await ppCtx.newPage();
    const ppSupabaseRequests = [];
    pp.on('request', (req) => {
      if (req.url().includes('supabase') || req.url().includes('turnstile')) ppSupabaseRequests.push(req.url());
    });
    await pp.goto(baseUrl);

    // Verify dynamic footer credit & year
    const footerText = await pp.textContent('.site-footer');
    const currentYear = String(new Date().getFullYear());
    assert.ok(footerText.includes('Designed & Developed by Himanshu Chaudhary'), 'Missing developer credit');
    assert.ok(footerText.includes(`© ${currentYear} LudoLive`), 'Missing copyright year');

    // Wait briefly for Service Worker registration & go offline
    await pp.waitForTimeout(800);
    await ppCtx.setOffline(true);

    // Configure 3-player Pass & Play with custom names
    await pp.click('#btn-open-passplay');
    await pp.click('#pp-count-picker [data-count="3"]');
    const nameInputs = await pp.$$('#pp-players-setup input');
    assert.equal(nameInputs.length, 3);
    await nameInputs[0].fill('Aarav');
    await nameInputs[1].fill('Meera');
    await nameInputs[2].fill('Kabir');
    await pp.click('#btn-start-pass-play');

    await pp.waitForSelector('#view-game.active', { timeout: 5000 });
    assert.equal(await pp.textContent('#game-room-code'), 'Pass & Play');
    assert.equal(await pp.evaluate(() => document.querySelector('#view-game').classList.contains('theme-rich')), true);
    assert.equal(await pp.evaluate(() => document.querySelector('#dice-panel').classList.contains('hidden')), true);
    // Duplicate player cards must be hidden in Pass & Play
    assert.equal(await pp.evaluate(() => getComputedStyle(document.querySelector('#panels-group-a')).display), 'none');
    assert.equal(await pp.textContent('#pp-dice-slot-red .pp-dice-score'), '0/4');
    assert.equal(await pp.evaluate(() => !document.querySelector('#pp-dice-slot-red').classList.contains('hidden')), true);
    assert.equal(await pp.evaluate(() => !document.querySelector('#pp-dice-slot-green').classList.contains('hidden')), true);
    assert.equal(await pp.evaluate(() => !document.querySelector('#pp-dice-slot-yellow').classList.contains('hidden')), true);
    assert.equal(await pp.evaluate(() => document.querySelector('#pp-dice-slot-blue').classList.contains('hidden')), true);
    assert.equal(await pp.evaluate(() => document.querySelector('#video-controls').classList.contains('hidden')), true);
    assert.equal(await pp.evaluate(() => document.querySelector('#game-conn-status').classList.contains('hidden')), true);

    // Roll dice offline in Pass & Play using Red's corner dice
    await pp.click('#pp-dice-slot-red .pp-dice-btn');
    await pp.waitForTimeout(950);

    // Refresh recovery in Pass & Play (stay offline, reload, must restore match without returning to homepage)
    await pp.reload();
    await pp.waitForSelector('#view-game.active', { timeout: 5000 });
    assert.equal(await pp.textContent('#game-room-code'), 'Pass & Play');

    // Browser Back button triggers Exit Match modal -> Continue Playing -> stays in match
    await pp.goBack();
    await pp.waitForSelector('#modal-exit-confirm:not(.hidden)', { timeout: 5000 });
    assert.equal(await pp.evaluate(() => document.querySelector('#btn-exit-save')), null);
    await pp.click('#btn-exit-continue');
    await pp.waitForFunction(() => document.querySelector('#modal-exit-confirm').classList.contains('hidden'), { timeout: 5000 });
    await pp.waitForSelector('#view-game.active', { timeout: 5000 });

    // Restart match
    await pp.click('#btn-restart-bot');
    await pp.waitForSelector('#pp-dice-slot-red .pp-dice-btn:not([disabled])', { timeout: 5000 });

    // Exit via Exit Game -> clears temporary local snapshot immediately
    await pp.click('#btn-leave-game');
    await pp.waitForSelector('#modal-exit-confirm:not(.hidden)', { timeout: 5000 });
    await pp.click('#btn-exit-end');
    await pp.waitForSelector('#view-home.active', { timeout: 5000 });
    assert.equal(await pp.evaluate(() => localStorage.getItem('ludolive_match_v1')), null);
    assert.equal(ppSupabaseRequests.length, 0, 'Pass & Play must make zero Supabase requests');
    await pp.screenshot({ path: path.join(ARTIFACTS_DIR, '06-pass-and-play-home.png') });
    record('Pass & Play (No Duplicate Cards, Corner Scores, Back Button, Exit Clears Snapshot)', true);

    // Verify PWA manifest & icons
    await ppCtx.setOffline(false);
    const pwaCheck = await pp.evaluate(async () => {
      const res = await fetch('./manifest.webmanifest');
      const manifest = await res.json();
      const iconStatuses = await Promise.all(manifest.icons.map(async (ic) => (await fetch(ic.src)).status));
      return { display: manifest.display, icons: iconStatuses };
    });
    assert.equal(pwaCheck.display, 'standalone');
    assert.deepEqual(pwaCheck.icons, [200, 200, 200]);
    record('PWA Manifest (Standalone) & 192/512/Maskable Icons Verified', true);

    await ppCtx.close();

    // ==================== TEST SUITE 5: MOBILE VIDEO CALL 2-COLUMN LAYOUT ====================
    const mvCtx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['camera', 'microphone'] });
    const mvCtx2 = await browser.newContext({ viewport: { width: 375, height: 667 }, permissions: ['camera', 'microphone'] });
    const mvp1 = await mvCtx1.newPage();
    const mvp2 = await mvCtx2.newPage();
    await mvp1.goto(baseUrl);
    await mvp1.click('#btn-open-friends');
    await mvp1.fill('#input-nickname', 'MobHost');
    await mvp1.click('#btn-mode-video');
    await mvp1.click('#btn-create-room');
    await mvp1.waitForSelector('#view-lobby.active', { timeout: 25000 });
    const mvCode = (await mvp1.textContent('#lobby-room-code')).trim();

    await mvp2.goto(`${baseUrl}/?room=${mvCode}`);
    await mvp2.fill('#input-nickname', 'MobGuest');
    await mvp2.click('#btn-mode-video');
    await mvp2.click('#btn-join-room');
    await mvp1.waitForSelector('#lobby-pending-list .btn-primary', { timeout: 25000 });
    await mvp1.click('#lobby-pending-list .btn-primary');
    await mvp1.waitForFunction(() => document.querySelector('#lobby-player-count')?.textContent === '2');
    await mvp2.waitForSelector('#view-lobby.active', { timeout: 25000 });
    await mvp1.click('#btn-start-game');
    await mvp2.waitForSelector('#view-game.active', { timeout: 10000 });
    await mvp2.waitForFunction(
      () => Array.from(document.querySelectorAll('.player-video')).filter((v) => v.srcObject && v.videoWidth > 0).length === 2,
      { timeout: 15000 }
    );
    const sideBySide = await mvp2.evaluate(() => {
      const panels = Array.from(document.querySelectorAll('.player-panel')).map((p) => p.getBoundingClientRect());
      return panels.length === 2 && Math.abs(panels[0].top - panels[1].top) < 4 && Math.abs(panels[0].width - panels[1].width) < 4;
    });
    assert.equal(sideBySide, true, 'Mobile video panels are not side by side with equal width');
    await mvp2.screenshot({ path: path.join(ARTIFACTS_DIR, '07-mobile-video-2col.png') });
    record('Mobile Video Call 2-Column Side-by-Side Layout (375x667)', true);
    await mvCtx1.close();
    await mvCtx2.close();
  } finally {
    await browser.close();
    server.close();
  }

  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nSUMMARY: ${results.length} E2E tests executed, ${results.length - failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
