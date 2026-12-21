// SPDX-License-Identifier: AGPL-3.0-only
// Real-user OffscreenCanvas (directGpu: true, zero CPU readback) FPS & latency
// benchmark for Tabphone v12. Does NOT set window.labTimeline so ui.mjs uses
// the exact production OffscreenCanvas WebGPU scanout + rAF pointer coalescing
// path. Measures real SwapEnd presentation timestamps via #screen[data-frames].
import { chromium } from 'playwright-core';
import { serve } from './server.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stockScreen } from '../app/metal-home-check.mjs';
import { gridState } from './grid-check.mjs';
import assert from 'node:assert/strict';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const captures = resolve(process.env.LAB_CAPTURES || 'tmp/v12-fps');
mkdirSync(captures, { recursive: true });
const pkgDir = process.env.LAB_PACKAGE ? resolve(process.env.LAB_PACKAGE) : null;

async function startOrigin() {
  if (pkgDir) {
    const child = spawn(process.execPath, [resolve(pkgDir, 'start.cjs')], { stdio: ['ignore', 'pipe', 'inherit'] });
    const rl = createInterface({ input: child.stdout });
    let pkgUrl;
    for await (const line of rl) {
      if (line.startsWith('http://127.0.0.1:')) { pkgUrl = line.trim(); break; }
    }
    if (!pkgUrl) { child.kill('SIGTERM'); throw Error('Package server did not print URL'); }
    return { close: () => child.kill('SIGTERM'), url: pkgUrl };
  }
  const { server, url } = await serve();
  return { close: () => server.close(), url };
}

function summarizeWindow(framesMs, startMs, endMs) {
  const inWin = framesMs.filter(t => t >= startMs && t < endMs);
  const durS = (endMs - startMs) / 1000;
  const dts = [];
  for (let i = 1; i < inWin.length; i++) dts.push(inWin[i] - inWin[i - 1]);
  dts.sort((a, b) => a - b);
  const pct = p => dts.length ? +dts[Math.min(dts.length - 1, Math.floor(p * dts.length))].toFixed(2) : null;
  let maxGap = 0;
  let prev = startMs;
  for (const t of inWin) { maxGap = Math.max(maxGap, t - prev); prev = t; }
  maxGap = Math.max(maxGap, endMs - prev);
  const secs = Math.max(1, Math.floor(durS));
  const perSecond = Array(secs).fill(0);
  for (const t of inWin) {
    const idx = Math.floor((t - startMs) / 1000);
    if (idx >= 0 && idx < secs) perSecond[idx]++;
  }
  const activeSecs = perSecond.filter(c => c > 0);
  return {
    frames: inWin.length,
    durationMs: Math.round(endMs - startMs),
    fps: +(inWin.length / durS).toFixed(2),
    perSecond,
    minSecFps: activeSecs.length ? Math.min(...perSecond) : 0,
    medianDtMs: pct(0.5),
    p95DtMs: pct(0.95),
    maxGapMs: +maxGap.toFixed(2),
  };
}

const origin = await startOrigin();
let browser;
try {
  browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true, timeout: 140000 });
  const page = await browser.newPage({ viewport: { width: 1290, height: 908 } });
  const files = ['rootfs.img', 'data.img'].map(f => resolve('../inputs', f));

  // Observe #screen[data-frames] ONLY (never defines window.labTimeline so OffscreenCanvas stays active!)
  await page.addInitScript(() => {
    window.__framesMs = [];
    addEventListener('DOMContentLoaded', () => {
      const el = document.querySelector('#screen');
      if (el) {
        new MutationObserver(() => window.__framesMs.push(performance.now()))
          .observe(el, { attributes: true, attributeFilter: ['data-frames'] });
      }
    });
  });

  let offscreenVerified = false;
  page.on('pageerror', e => console.error('[pageerror]', e.message));
  page.on('console', m => {
    const txt = m.text();
    if (m.type() === 'error') console.error('[console.error]', txt.slice(-400));
    if (txt.startsWith('LABMETRICS ')) {
      try {
        const j = JSON.parse(txt.slice(11));
        if (j?.frames > 0) offscreenVerified = true;
      } catch {}
    }
  });

  await page.goto(origin.url);
  await page.setInputFiles('#files', files);
  if (!pkgDir) {
    await page.selectOption('#guest', '0.3.1');
    await page.selectOption('#mode', 'boot');
  }
  await page.click('#start');

  // Verify OffscreenCanvas was actually transferred (canvas.dataset.backend === 'webgpu' lowercase in ui.mjs OffscreenCanvas path!)
  const start = Date.now();
  let firstGlass = null, homeAt = null, nextSwipe = 0, nextWake = 0, swipedAt = null, lastLog = 0;
  while (Date.now() - start < 240000) {
    await page.waitForTimeout(800);
    const t = (Date.now() - start) / 1000;
    const ds = await page.evaluate(() => ({ ...document.querySelector('#screen').dataset }));
    const st = await page.innerText('#status');
    assert.notEqual(st, 'Run failed');
    if (ds.gpuError) assert.fail(ds.gpuError);
    if (ds.power === 'off' && t >= nextWake) {
      await page.click('[data-key="48"]');
      nextWake = t + 12;
    }
    if (t - lastLog >= 10) {
      lastLog = t;
      console.log(`[bench ${t.toFixed(1)}s] status=${st} backend=${ds.backend} frames=${ds.frames || 0} glass=${!!ds.liveGlass} power=${ds.power || ''}`);
    }
    if (!ds.frames) continue;
    assert.equal(ds.backend, 'webgpu', 'Expected OffscreenCanvas directGpu mode (backend==="webgpu")');
    if (ds.liveGlass) firstGlass ??= t;
    const grid = ds.liveGlass ? await gridState(page) : {};
    if (t >= nextSwipe && ds.power !== 'off' && (grid.locked || await stockScreen(page, 'lock'))) {
      swipedAt = await page.evaluate(() => performance.now());
      console.log(`[bench ${t.toFixed(1)}s] Swiping up on Lock Screen (grid=${JSON.stringify(grid)})`);
      await page.click('#swipe');
      nextSwipe = t + 30;
    }
    const full = !!ds.liveGlass && ((grid.icons && grid.wallpaper) || await stockScreen(page, 'home'));
    if (full) {
      homeAt = t;
      console.log(`[bench ${t.toFixed(1)}s] Home Screen reached! frames=${ds.frames}`);
      await page.locator('#screen').screenshot({ path: resolve(captures, 'home-offscreen.png') });
      break;
    }
  }
  if (!homeAt) {
    await page.screenshot({ path: resolve(captures, 'timeout-debug.png'), fullPage: true });
    assert.fail('Timed out waiting for Home Screen');
  }

  const box = await page.locator('#screen').boundingBox();
  await page.waitForTimeout(5000);

  // 1. Open Clock -> Stopwatch -> Start Stopwatch (live 60 Hz continuous animation!)
  const tClock0 = Date.now();
  await page.mouse.click(box.x + box.width * 0.615, box.y + box.height * 0.466);
  let clockMs = null;
  while (Date.now() - tClock0 < 60000) {
    await page.waitForTimeout(30);
    if (await stockScreen(page, 'clock')) { clockMs = Date.now() - tClock0; break; }
  }
  assert.ok(clockMs !== null, 'Clock did not open');

  await page.waitForTimeout(1500);
  const tSw0 = Date.now();
  await page.mouse.click(box.x + box.width * 0.605, box.y + box.height * 0.925);
  let stopwatchMs = null;
  while (Date.now() - tSw0 < 60000) {
    await page.waitForTimeout(30);
    if (await stockScreen(page, 'stopwatch')) { stopwatchMs = Date.now() - tSw0; break; }
  }
  assert.ok(stopwatchMs !== null, 'Stopwatch did not open');

  // Tap green Start button on Stopwatch (x=0.81, y=0.505) and measure 5s of live 60 Hz Stopwatch rendering!
  await page.waitForTimeout(800);
  await page.mouse.click(box.x + box.width * 0.81, box.y + box.height * 0.505);
  await page.waitForTimeout(500);
  const swAnimStart = await page.evaluate(() => performance.now());
  await page.waitForTimeout(5000);
  const swAnimEnd = await page.evaluate(() => performance.now());
  await page.locator('#screen').screenshot({ path: resolve(captures, 'stopwatch-running-offscreen.png') });
  // Stop stopwatch
  await page.mouse.click(box.x + box.width * 0.81, box.y + box.height * 0.505);
  await page.waitForTimeout(400);

  // Return Home
  const tRet0 = Date.now();
  await page.click('#swipe');
  let returnMs = null;
  while (Date.now() - tRet0 < 60000) {
    await page.waitForTimeout(30);
    if ((await gridState(page)).icons) { returnMs = Date.now() - tRet0; break; }
  }
  assert.ok(returnMs !== null, 'Return Home did not complete');
  await page.waitForTimeout(1500);

  // 2. Open Settings -> continuous smooth vertical UITableView scroll (6s drag, middle 5s window) -> Return Home
  const tSet0 = Date.now();
  await page.mouse.click(box.x + box.width * 0.615, box.y + box.height * 0.697);
  let settingsMs = null;
  while (Date.now() - tSet0 < 60000) {
    await page.waitForTimeout(30);
    if (await stockScreen(page, 'settings')) { settingsMs = Date.now() - tSet0; break; }
  }
  let scrollStart = null, scrollEnd = null;
  if (settingsMs !== null) {
    await page.waitForTimeout(1200);
    const sx = box.x + box.width * 0.50;
    await page.mouse.move(sx, box.y + box.height * 0.72);
    scrollStart = await page.evaluate(() => performance.now());
    await page.mouse.down();
    const sBegan = performance.now();
    try {
      while (performance.now() - sBegan < 6000) {
        const offset = (performance.now() - sBegan) % 1600;
        const progress = 1 - Math.abs(1 - offset / 800);
        const y = 0.72 - 0.40 * progress;
        await page.mouse.move(sx, box.y + box.height * y);
        await page.waitForTimeout(12);
      }
      await page.mouse.move(sx, box.y + box.height * 0.72);
    } finally {
      await page.mouse.up();
    }
    scrollEnd = await page.evaluate(() => performance.now());
    await page.waitForTimeout(400);
    await page.locator('#screen').screenshot({ path: resolve(captures, 'settings-scroll-offscreen.png') });
    await page.click('#swipe');
    const tSetRet = Date.now();
    while (Date.now() - tSetRet < 30000) {
      await page.waitForTimeout(30);
      if ((await gridState(page)).icons) break;
    }
    await page.waitForTimeout(1200);
  }

  // 3. Continuous Home Screen drag (same 9s / 5 cycles as check-ui.mjs, middle 8s window)
  const y = box.y + box.height * 0.78;
  await page.mouse.move(box.x + box.width * 0.86, y);
  const dragStart = await page.evaluate(() => performance.now());
  await page.mouse.down();
  const began = performance.now();
  try {
    while (performance.now() - began < 9000) {
      const offset = (performance.now() - began) % 1800;
      const progress = 1 - Math.abs(1 - offset / 900);
      await page.mouse.move(box.x + box.width * (0.86 - 0.61 * progress), y);
      await page.waitForTimeout(12);
    }
    await page.mouse.move(box.x + box.width * 0.86, y);
  } finally {
    await page.mouse.up();
  }
  const dragEnd = await page.evaluate(() => performance.now());
  await page.waitForTimeout(1000);
  await page.locator('#screen').screenshot({ path: resolve(captures, 'after-drag-offscreen.png') });

  // 4. Smooth continuous gentle swipe-back-and-forth within Page 1 on empty space
  // (y=0.78, x=0.80 <-> 0.56)
  const y2 = box.y + box.height * 0.78;
  await page.mouse.move(box.x + box.width * 0.80, y2);
  const panStart = await page.evaluate(() => performance.now());
  await page.mouse.down();
  const panBegan = performance.now();
  try {
    while (performance.now() - panBegan < 6000) {
      const offset = (performance.now() - panBegan) % 1200;
      const progress = 1 - Math.abs(1 - offset / 600);
      const x = 0.80 - 0.24 * progress;
      await page.mouse.move(box.x + box.width * x, y2);
      await page.waitForTimeout(12);
    }
    await page.mouse.move(box.x + box.width * 0.80, y2);
  } finally {
    await page.mouse.up();
  }
  const panEnd = await page.evaluate(() => performance.now());

  const framesMs = await page.evaluate(() => window.__framesMs);
  const result = {
    offscreenDirectGpu: true,
    package: pkgDir || 'lab-server',
    firstGlassSec: +firstGlass.toFixed(2),
    homeSec: +homeAt.toFixed(2),
    clockMs,
    stopwatchMs,
    returnMs,
    settingsMs,
    unlockAnim: swipedAt ? summarizeWindow(framesMs, swipedAt + 100, swipedAt + 1600) : null,
    stopwatchLive: summarizeWindow(framesMs, swAnimStart, swAnimEnd),
    homeDrag8s: summarizeWindow(framesMs, dragStart + 500, dragStart + 8500),
    homePan5s: summarizeWindow(framesMs, panStart + 500, panStart + 5500),
    settingsScroll5s: scrollStart ? summarizeWindow(framesMs, scrollStart + 500, scrollStart + 5500) : null,
  };
  writeFileSync(resolve(captures, 'fps-results.json'), JSON.stringify(result, null, 2));
  console.log('OFFSCREEN FPS RESULTS:\n' + JSON.stringify(result, null, 2));
} finally {
  await browser?.close();
  origin.close();
}
