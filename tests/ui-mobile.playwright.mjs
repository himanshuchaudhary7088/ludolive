import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ROOT = process.cwd();
const SCREENSHOT_DIR =
  'C:/Users/himanshu chaudhary/.gemini/antigravity/brain/eb1ca9f9-08aa-4b24-a845-3d141b3301bc/redesign_screenshots';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let reqPath = (req.url || '/').split('?')[0];
      if (reqPath === '/') reqPath = '/index.html';
      const filePath = path.join(ROOT, reqPath);
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const VIEWPORTS = [
  { name: '320x568', width: 320, height: 568, expectAllCardsInFold: false, expectNoGameScroll: false },
  { name: '360x640', width: 360, height: 640, expectAllCardsInFold: true, expectNoGameScroll: false },
  { name: '375x667', width: 375, height: 667, expectAllCardsInFold: true, expectNoGameScroll: false },
  { name: '375x812', width: 375, height: 812, expectAllCardsInFold: true, expectNoGameScroll: false },
  { name: '390x844', width: 390, height: 844, expectAllCardsInFold: true, expectNoGameScroll: false },
  { name: '412x915', width: 412, height: 915, expectAllCardsInFold: true, expectNoGameScroll: false },
  { name: '430x932', width: 430, height: 932, expectAllCardsInFold: true, expectNoGameScroll: false },
  { name: 'landscape-844x390', width: 844, height: 390, expectAllCardsInFold: false, expectNoGameScroll: false },
  { name: 'desktop-1024x600', width: 1024, height: 600, expectAllCardsInFold: true, expectNoGameScroll: true },
  { name: 'desktop-1280x720', width: 1280, height: 720, expectAllCardsInFold: true, expectNoGameScroll: true },
  { name: 'desktop-1280x800', width: 1280, height: 800, expectAllCardsInFold: true, expectNoGameScroll: true },
  { name: 'desktop-1366x768', width: 1366, height: 768, expectAllCardsInFold: true, expectNoGameScroll: true },
  { name: 'desktop-1440x900', width: 1440, height: 900, expectAllCardsInFold: true, expectNoGameScroll: true },
  { name: 'desktop-1536x864', width: 1536, height: 864, expectAllCardsInFold: true, expectNoGameScroll: true },
  { name: 'desktop-1920x1080', width: 1920, height: 1080, expectAllCardsInFold: true, expectNoGameScroll: true },
];

async function run() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const { server, url } = await startStaticServer();
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });

  try {
    // 1. Verify branded splash screen on startup + offline capability + drawer + setup views at 390x844
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();

    // Hold JS module & block Google Fonts to simulate slow network startup and detect any white flash
    await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
    await page.route('**/js/main.js', async (route) => {
      await new Promise((r) => setTimeout(r, 450));
      await route.continue();
    });
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForSelector('#app-splash');
    const startupFilmstrip = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const splash = document.querySelector('#app-splash');
      const splashVisible = Boolean(splash && !splash.classList.contains('is-hidden'));
      return { bodyBg, splashVisible };
    });
    assert.equal(startupFilmstrip.splashVisible, true, 'Splash screen should be visible on initial startup');
    assert.notEqual(startupFilmstrip.bodyBg, 'rgb(255, 255, 255)', 'Body background must never be plain white on startup');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'after-splash-390x844.png') });

    // Wait for splash to auto-dismiss once app is ready (and confirm no white flash after dismissal)
    await page.waitForFunction(() => document.querySelector('#app-splash')?.classList.contains('is-hidden'), {
      timeout: 5000,
    });
    const postSplashBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.notEqual(postSplashBg, 'rgb(255, 255, 255)', 'Body background must not flash white after splash dismissal');
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'after-home-390x844.png') });

    // Verify offline cached launch (warm/offline PWA startup)
    await page.waitForTimeout(500);
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#app-splash')?.classList.contains('is-hidden'), {
      timeout: 5000,
    });
    const offlineBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.notEqual(offlineBg, 'rgb(255, 255, 255)', 'Offline reload must not show white screen');
    await ctx.setOffline(false);

    // Side navigation drawer: open, navigate to How to Play, Back, Settings, Privacy, About
    await page.click('#btn-drawer-open');
    await page.waitForSelector('#nav-drawer.open');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'after-drawer-390x844.png') });

    await page.click('.drawer-item[data-nav="howtoplay"]');
    await page.waitForSelector('#view-howtoplay.active');
    await page.click('#view-howtoplay [data-back-home]');
    await page.waitForSelector('#view-home.active');

    await page.click('#btn-home-settings');
    await page.waitForSelector('#view-settings.active');
    await page.click('#view-settings [data-back-home]');
    await page.waitForSelector('#view-home.active');

    await page.click('#btn-drawer-open');
    await page.click('.drawer-item[data-nav="privacy"]');
    await page.waitForSelector('#view-privacy.active');
    await page.click('#view-privacy [data-back-home]');
    await page.waitForSelector('#view-home.active');

    await page.click('#btn-drawer-open');
    await page.click('.drawer-item[data-nav="about"]');
    await page.waitForSelector('#view-about.active');
    await page.click('#view-about [data-back-home]');
    await page.waitForSelector('#view-home.active');

    // Dedicated setup views + back button
    await page.click('#btn-open-friends');
    await page.waitForSelector('#view-setup-friends.active');
    await page.click('#btn-back-friends');
    await page.waitForSelector('#view-home.active');

    // Start Computer Mode and capture gameplay screenshot
    await page.click('#btn-open-computer');
    await page.waitForSelector('#view-setup-computer.active');
    await page.click('#btn-start-computer');
    await page.waitForSelector('#view-game.active');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'after-game-390x844.png') });
    await page.click('#btn-leave-game');
    await page.click('#btn-exit-end');
    await page.waitForSelector('#view-home.active');

    // Start Pass & Play 4-player and verify corner dice geometry, spacing, readability & rolling
    await page.click('#btn-open-passplay');
    await page.waitForSelector('#view-setup-passplay.active');
    await page.click('#pp-count-picker [data-count="4"]');
    await page.click('#btn-start-pass-play');
    await page.waitForSelector('#view-game.active');
    await page.waitForTimeout(250);

    const ppCheck = await page.evaluate(() => {
      const board = document.querySelector('#ludo-board').getBoundingClientRect();
      const topRow = document.querySelector('#pp-top-dice-row').getBoundingClientRect();
      const botRow = document.querySelector('#pp-bottom-dice-row').getBoundingClientRect();
      const topGap = board.top - topRow.bottom;
      const botGap = botRow.top - board.bottom;

      const slots = ['red', 'green', 'blue', 'yellow'].map((c) => {
        const el = document.getElementById(`pp-dice-slot-${c}`);
        const diceEl = el.querySelector('.ivory-dice');
        const btn = el.querySelector('.pp-dice-btn');
        return {
          color: c,
          active: el.classList.contains('active'),
          disabled: btn.disabled,
          opacity: Number(getComputedStyle(el).opacity),
          diceW: diceEl.offsetWidth,
          diceH: diceEl.offsetHeight,
        };
      });
      return { topGap, botGap, slots };
    });
    assert.ok(ppCheck.topGap >= 0 && ppCheck.topGap <= 16, `Top dice gap too large: ${ppCheck.topGap}`);
    assert.ok(ppCheck.botGap >= 0 && ppCheck.botGap <= 16, `Bottom dice gap too large: ${ppCheck.botGap}`);
    for (const s of ppCheck.slots) {
      assert.ok(s.opacity >= 0.85, `${s.color} card too faded (opacity=${s.opacity})`);
      assert.equal(s.diceW, ppCheck.slots[0].diceW, `${s.color} dice width mismatch`);
      assert.equal(s.diceH, ppCheck.slots[0].diceH, `${s.color} dice height mismatch`);
      assert.equal(s.disabled, !s.active, `${s.color} dice disabled state mismatch`);
    }
    // Roll active dice and verify animation completes
    await page.click('#pp-dice-slot-red .pp-dice-btn');
    await page.waitForTimeout(750);
    const rolledVal = await page.evaluate(() => Number(document.querySelector('#pp-dice-slot-red .dice-face')?.dataset.value));
    assert.ok(rolledVal >= 1 && rolledVal <= 6, `Invalid rolled dice value: ${rolledVal}`);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'after-passplay-390x844.png') });

    await ctx.close();
    console.log('PASS: Splash, Drawer, Setup Views, and AFTER Screenshots verified');

    // 2. Verify all 9 viewports (mobile portrait, landscape, desktop)
    for (const vp of VIEWPORTS) {
      const vCtx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const p = await vCtx.newPage();
      await p.goto(url, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => document.querySelector('#app-splash')?.classList.contains('is-hidden'), {
        timeout: 5000,
      });

      const homeCheck = await p.evaluate((expectFold) => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth;
        const cards = ['#btn-open-friends', '#btn-open-computer', '#btn-open-passplay'].map((sel) => {
          const r = document.querySelector(sel).getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, height: r.height };
        });
        const allInFold = cards.every((c) => c.bottom <= window.innerHeight + 2);
        return { overflow, allInFold: !expectFold || allInFold, cards };
      }, vp.expectAllCardsInFold);

      assert.equal(homeCheck.overflow, false, `${vp.name}: home has horizontal overflow`);
      assert.equal(homeCheck.allInFold, true, `${vp.name}: 3 mode cards not all visible without scrolling: ${JSON.stringify(homeCheck.cards)}`);

      // Enter Computer Mode and verify square board + no horizontal overflow
      await p.click('#btn-open-computer');
      await p.click('#btn-start-computer');
      await p.waitForSelector('#view-game.active');

      const gameCheck = await p.evaluate(() => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth;
        const vertScroll = document.documentElement.scrollHeight > window.innerHeight + 2;
        const board = document.querySelector('#ludo-board').getBoundingClientRect();
        const diceBtn = document.querySelector('#btn-roll-dice').getBoundingClientRect();
        const exitBtn = document.querySelector('#btn-leave-game').getBoundingClientRect();
        const controlsVisible =
          diceBtn.bottom <= window.innerHeight + 2 &&
          exitBtn.top >= 0 &&
          exitBtn.bottom <= window.innerHeight + 2;
        const squareDiff = Math.abs(board.width - board.height);
        return { overflow, vertScroll, controlsVisible, width: board.width, height: board.height, squareDiff };
      });

      assert.equal(gameCheck.overflow, false, `${vp.name}: game has horizontal overflow`);
      if (vp.expectNoGameScroll) {
        assert.equal(gameCheck.vertScroll, false, `${vp.name}: desktop gameplay requires vertical scrolling`);
        assert.equal(gameCheck.controlsVisible, true, `${vp.name}: gameplay controls clipped outside viewport`);
      }
      assert.ok(gameCheck.squareDiff <= 2, `${vp.name}: board not square (${gameCheck.width}x${gameCheck.height})`);
      assert.ok(gameCheck.width >= 200, `${vp.name}: board too small (${gameCheck.width})`);

      if (vp.name === 'desktop-1366x768' || vp.name === 'desktop-1920x1080') {
        await p.screenshot({ path: path.join(SCREENSHOT_DIR, `${vp.name}.png`) });
      }

      await vCtx.close();
      console.log(`PASS: Viewport ${vp.name} (Board ${Math.round(gameCheck.width)}x${Math.round(gameCheck.height)})`);
    }

    // 3. Verify PWA manifest & non-blank 512x512 icons
    const icon512Size = fs.statSync(path.join(ROOT, 'assets/icons/icon-512.png')).size;
    const iconMaskSize = fs.statSync(path.join(ROOT, 'assets/icons/icon-maskable-512.png')).size;
    assert.ok(icon512Size > 5000, `icon-512.png too small (${icon512Size} bytes)`);
    assert.ok(iconMaskSize > 5000, `icon-maskable-512.png too small (${iconMaskSize} bytes)`);

    // 4. Verify Captured Token Reverse-Path Animation & Lock (Pass & Play, non-fast mode for filmstrip)
    const capCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const cp = await capCtx.newPage();
    await cp.route('**/js/game-engine.js', async (route) => {
      const src = fs.readFileSync(path.join(ROOT, 'js/game-engine.js'), 'utf8');
      const patched = src.replace(
        'export function rollDice(state, playerId, rng = () => cryptoRandomInt(6) + 1) {',
        'export function rollDice(state, playerId, rng = () => (globalThis.__DICE_QUEUE__?.length ? globalThis.__DICE_QUEUE__.shift() : cryptoRandomInt(6) + 1)) {'
      );
      await route.fulfill({ contentType: 'application/javascript', body: patched });
    });
    await cp.addInitScript(() => {
      window.__DICE_QUEUE__ = [6, 5, 1, 5, 1, 5, 1, 5, 1, 5, 1, 4, 6, 3];
    });
    await cp.goto(url, { waitUntil: 'domcontentloaded' });
    await cp.waitForFunction(() => document.querySelector('#app-splash')?.classList.contains('is-hidden'), { timeout: 5000 });
    await cp.click('#btn-open-passplay');
    await cp.click('#btn-start-pass-play');
    await cp.waitForSelector('#view-game.active');

    // Play 13 rolls to reach Red prog 29 and Yellow prog 0; roll 14 (3) triggers capture!
    for (let step = 0; step < 13; step += 1) {
      await cp.waitForFunction(() => {
        const btns = Array.from(document.querySelectorAll('.pp-corner-dice:not(.hidden) .pp-dice-btn'));
        return btns.some((b) => !b.disabled);
      }, { timeout: 6000 });
      const activeBtn = cp.locator('.pp-corner-dice:not(.hidden) .pp-dice-btn:not([disabled])').first();
      await activeBtn.click();
      await cp.waitForTimeout(300);
    }

    // Final capture roll (Yellow rolls 3 -> moves 0..3 -> captures Red token 0 at prog 29 -> reverses 29..0 -> base!)
    await cp.waitForFunction(() => !document.querySelector('#pp-dice-slot-yellow .pp-dice-btn').disabled, { timeout: 6000 });
    await cp.click('#pp-dice-slot-yellow .pp-dice-btn');

    // Sample positions during reverse capture animation
    await cp.waitForTimeout(1400);
    const midPos1 = await cp.evaluate(() => {
      const t = document.querySelectorAll('.token-red')[0];
      return { left: t?.style.left || '', top: t?.style.top || '', cls: t?.className || '' };
    });
    await cp.screenshot({ path: path.join(SCREENSHOT_DIR, 'capture-filmstrip-1.png') });
    await cp.waitForTimeout(450);
    const midPos2 = await cp.evaluate(() => {
      const t = document.querySelectorAll('.token-red')[0];
      return { left: t?.style.left || '', top: t?.style.top || '', cls: t?.className || '' };
    });
    await cp.screenshot({ path: path.join(SCREENSHOT_DIR, 'capture-filmstrip-2.png') });

    // Wait for capture animation to complete and Yellow's extra roll button to unlock
    await cp.waitForFunction(() => !document.querySelector('#pp-dice-slot-yellow .pp-dice-btn').disabled, null, { timeout: 10000 });
    await cp.screenshot({ path: path.join(SCREENSHOT_DIR, 'capture-filmstrip-done.png') });
    assert.notEqual(`${midPos1.left},${midPos1.top}`, `${midPos2.left},${midPos2.top}`, 'Captured token should move step-by-step along reverse path');
    await capCtx.close();

    console.log('SUMMARY: Targeted UI, All 15 Viewports, Icons & Reverse Capture Passed');
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('UI TEST FAILED:', err);
  process.exit(1);
});
