// SPDX-License-Identifier: AGPL-3.0-only
// Real-user OffscreenCanvas (directGpu: true, zero CPU readback) 60 FPS & latency
// benchmark for Tabphone v21. Does NOT set window.labTimeline so ui.mjs uses the
// exact production OffscreenCanvas WebGPU scanout path. Measures real SwapEnd
// presentation timestamps via #screen[data-frames] across 7 workloads plus v21
// multi-memory Wasm SIMD128 shadow-diff, persistent GPU pool hit-rate, and stall telemetry.
import { chromium } from 'playwright-core';
import { serve } from './server.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stockScreen, dragScreen } from '../app/metal-home-check.mjs';
import { gridState } from './grid-check.mjs';
import { workerSampler } from './host-profile.mjs';
import assert from 'node:assert/strict';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const captures = resolve(process.env.LAB_CAPTURES || 'tmp/v24-fps');
mkdirSync(captures, { recursive: true });
const pkgDir = process.env.LAB_PACKAGE ? resolve(process.env.LAB_PACKAGE) : null;
const cdpProfile = process.env.LAB_CDP_PROFILE === '1';
const cdpRecords = [];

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
  let gapsOver50ms = 0;
  let gapsOver100ms = 0;
  let gapsOver200ms = 0;
  let prev = startMs;
  for (const t of inWin) {
    const g = t - prev;
    maxGap = Math.max(maxGap, g);
    if (g >= 50) gapsOver50ms++;
    if (g >= 100) gapsOver100ms++;
    if (g >= 200) gapsOver200ms++;
    prev = t;
  }
  const tailGap = endMs - prev;
  maxGap = Math.max(maxGap, tailGap);
  if (tailGap >= 50) gapsOver50ms++;
  if (tailGap >= 100) gapsOver100ms++;
  if (tailGap >= 200) gapsOver200ms++;
  const secs = Math.max(1, Math.floor(durS));
  const perSecond = Array(secs).fill(0);
  for (const t of inWin) {
    const idx = Math.floor((t - startMs) / 1000);
    if (idx >= 0 && idx < secs) perSecond[idx]++;
  }
  const activeSecs = perSecond.filter(c => c > 0);
  const sub20ms = dts.filter(d => d <= 20).length;
  return {
    frames: inWin.length,
    durationMs: Math.round(endMs - startMs),
    fps: +(inWin.length / durS).toFixed(2),
    perSecond,
    minSecFps: activeSecs.length ? Math.min(...perSecond) : 0,
    maxSecFps: perSecond.length ? Math.max(...perSecond) : 0,
    medianDtMs: pct(0.5),
    p95DtMs: pct(0.95),
    p99DtMs: pct(0.99),
    maxGapMs: +maxGap.toFixed(2),
    gapsOver50ms,
    gapsOver100ms,
    gapsOver200ms,
    pct60HzFrames: dts.length ? +((sub20ms * 100) / dts.length).toFixed(1) : 0,
  };
}

function diffMetrics(a, b) {
  if (!a || !b) return null;
  const dg = (k) => +(((b.gpu?.[k] || 0) - (a.gpu?.[k] || 0))).toFixed(1);
  const dgi = (k) => ((b.gpu?.[k] || 0) - (a.gpu?.[k] || 0));
  const dj = (k) => ((b.jit?.[k] || 0) - (a.jit?.[k] || 0));
  const dd = (k) => ((b.direct?.[k] || 0) - (a.direct?.[k] || 0));
  const subs = dgi('submissions');
  const pipe = dgi('pipelinedSubmissions');
  const fused = dgi('fusedPresents');
  const bgHits = dgi('bindGroupCacheHits');
  const bgMiss = dgi('bindGroupCacheMisses');
  const selDiff = {};
  for (const k of Object.keys(b.gpu?.selectors || {})) {
    const d = (b.gpu.selectors[k] || 0) - (a.gpu?.selectors?.[k] || 0);
    if (d > 0) selDiff['0x' + Number(k).toString(16)] = d;
  }
  return {
    frames: (b.frames || 0) - (a.frames || 0),
    submissions: subs,
    pipelined: pipe,
    syncSubs: subs - pipe,
    fusedPresents: fused,
    piggybackBatches: dgi('piggybackBatches'),
    selectors: selDiff,
    lifecycle: Object.fromEntries(Object.keys(b.gpu?.lifecycle || {}).map(k => [k, (b.gpu.lifecycle[k] || 0) - (a.gpu?.lifecycle?.[k] || 0)]).filter(([, v]) => v > 0)),
    encodeMs: dg('encodeMs'),
    uploadMs: dg('uploadMs'),
    waitMs: dg('waitMs'),
    writebackMs: dg('writebackMs'),
    commandMs: dg('commandMs'),
    shadowSkippedMiB: +(dgi('shadowSkippedBytes') / 1048576).toFixed(2),
    shadowDirtyMiB: +(dgi('shadowDirtyBytes') / 1048576).toFixed(2),
    linearSyncSkipped: dgi('linearSyncSkipped'),
    bindGroupCacheHits: bgHits,
    bindGroupCacheMisses: bgMiss,
    bindGroupHitPct: (bgHits + bgMiss) > 0 ? +((bgHits * 100) / (bgHits + bgMiss)).toFixed(1) : null,
    jitAttempts: dj('attempts'),
    jitHits: dj('hits'),
    jitAsyncQueued: dj('asyncQueued'),
    jitPrewarmed: dj('prewarmed'),
    jitRemoteHits: dj('remoteHits'),
    jitSuperBatches: dj('superBatches'),
    jitSuperMerged: dj('superMerged'),
    jitCompileMs: +(dj('compileUs') / 1000).toFixed(1),
    directZc: dd('zeroCopyHits'),
    directPooled: dd('pooledHits'),
    directZeroHits: dd('zeroDirectHits'),
    directWakesHits: dd('wakesDirectHits'),
    directFallbacks: dd('fallbacks'),
    directEvictions: dd('evictions'),
    directPfnQueries: dd('pfnQueries'),
    directPfnPages: dd('pfnPages'),
    directReadMiB: +(dd('readBytes') / 1048576).toFixed(2),
    simdDiffHits: dd('simdDiffHits'),
    simdDiffMiB: +(dd('simdDiffBytes') / 1048576).toFixed(2),
    recycledUniforms: dgi('recycledUniforms'),
    recycledFbCopies: dgi('recycledFbCopies'),
    recycledSampleTex: dgi('recycledSampleTex'),
    variantCompiles: dgi('variantCompiles'),
    variantCompileMs: dg('variantCompileMs'),
    variantCacheHits: dgi('variantCacheHits'),
    residentOmittedMiB: +(dgi('residentOmittedBytes') / 1048576).toFixed(2),
  };
}

const origin = await startOrigin();
let browser, sampler = null;
try {
  browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true, timeout: 140000 });
  if (cdpProfile) {
    sampler = await workerSampler(browser, origin.url, Number(process.env.LAB_CPUS || 16), rec => cdpRecords.push(rec));
  }
  const page = await browser.newPage({ viewport: { width: 1290, height: 908 } });
  const files = ['rootfs.img', 'data.img'].map(f => resolve('../inputs', f));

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

  let latestMetrics = null;
  const activityBins = [];
  const rbLogs = [];
  const liftoffWarm = [];
  page.on('pageerror', e => console.error('[pageerror]', e.message));
  page.on('console', m => {
    const txt = m.text();
    if (txt.startsWith('LABMETRICS ')) {
      try { latestMetrics = JSON.parse(txt.slice('LABMETRICS '.length)); } catch {}
    } else if (txt.startsWith('LABACTIVITY ')) {
      try { activityBins.push(JSON.parse(txt.slice('LABACTIVITY '.length))); } catch {}
    } else if (/^(RBTRACE|RBREJECT|RBSAMPLER|RBSAMPLER_ERR|RBRANGE|RBGPUREJ) /.test(txt)) {
      if (rbLogs.length < 4096) rbLogs.push(txt);
      if (txt.startsWith('RBREJECT ') || txt.startsWith('RBSAMPLER') || txt.startsWith('RBRANGE ') || txt.startsWith('RBGPUREJ ')) {
        console.log('[rb]', txt.slice(0, 300));
        const prev = rbLogs.length >= 2 ? rbLogs[rbLogs.length - 2] : '';
        if (txt.startsWith('RBREJECT ') && prev.startsWith('RBTRACE ')) console.log('[rb-prev]', prev.slice(0, 400));
      }
    } else if (txt.includes('off-thread Liftoff prewarm')) {
      liftoffWarm.push(txt);
      console.log(txt);
    } else if (m.type() === 'error') {
      console.error('[console.error]', txt.slice(-400));
    }
  });
  function summarizeActivity(t0Epoch, t1Epoch) {
    const procs = {};
    const loc = {};
    let samples = 0, jitStart = null, jitEnd = null;
    for (const b of activityBins) {
      if (b.at < t0Epoch || b.started > t1Epoch) continue;
      if (b.jit) { jitStart ??= b.jit; jitEnd = b.jit; }
      for (const [proc, tiers] of Object.entries(b.counts || {})) {
        const dst = procs[proc] ??= {};
        for (const [tier, n] of Object.entries(tiers)) {
          dst[tier] = (dst[tier] || 0) + n;
          samples += n;
        }
      }
      if (b.locality) {
        for (const [role, m] of Object.entries(b.locality)) {
          const dst = loc[role] ??= {};
          for (const [k, v] of Object.entries(m)) dst[k] = (dst[k] || 0) + v;
        }
      }
    }
    if (!samples) return null;
    const top = Object.entries(procs)
      .map(([name, tiers]) => {
        const tot = Object.values(tiers).reduce((a, b) => a + b, 0);
        return [name, { pct: +((tot * 100) / samples).toFixed(1), ...tiers }];
      })
      .sort((a, b) => b[1].pct - a[1].pct)
      .slice(0, 8);
    return {
      samples,
      top: Object.fromEntries(top),
      ...(Object.keys(loc).length ? { locality: loc } : {}),
      jitDelta: jitStart && jitEnd ? {
        compiled: jitEnd.compiled - jitStart.compiled,
        freed: jitEnd.freed - jitStart.freed,
        compileMs: jitEnd.compileMs - jitStart.compileMs,
        gcNudges: jitEnd.gcNudges - jitStart.gcNudges,
      } : null,
    };
  }

  await page.goto(origin.url);
  const versionBadge = await page.locator('#appVersion').innerText().catch(() => '');
  await page.setInputFiles('#files', files);
  if (!pkgDir) {
    await page.selectOption('#guest', '0.3.1');
    await page.selectOption('#mode', 'boot');
  }
  await page.click('#start');

  const start = Date.now();
  let firstGlass = null, homeAt = null, nextSwipe = 0, nextWake = 0, swipedAt = null, lastLog = 0;
  while (Date.now() - start < Number(process.env.BOOT_MS || 360000)) {
    await page.waitForTimeout(600);
    const t = (Date.now() - start) / 1000;
    const ds = await page.evaluate(() => ({ ...document.querySelector('#screen').dataset }));
    const st = await page.innerText('#status');
    assert.notEqual(st, 'Run failed');
    if (ds.gpuError) assert.fail(ds.gpuError);
    if (ds.power === 'off' && t >= nextWake) {
      await page.click('[data-key="48"]');
      nextWake = t + 12;
    }
    if (t - lastLog >= 15) {
      lastLog = t;
      const jm = latestMetrics?.jit;
      const dm = latestMetrics?.direct;
      const extra = jm ? ` jit=${jm.attempts || 0}/${jm.hits || 0}/q${jm.asyncQueued || 0} simd=${dm?.simdDiffHits || 0}` : '';
      console.log(`[bench ${t.toFixed(1)}s] status=${st} backend=${ds.backend} frames=${ds.frames || 0} glass=${!!ds.liveGlass}${extra}`);
    }
    if (!ds.frames) continue;
    assert.equal(ds.backend, 'webgpu', 'Expected OffscreenCanvas directGpu mode');
    if (ds.liveGlass) firstGlass ??= t;
    const grid = ds.liveGlass ? await gridState(page) : {};
    if (t >= nextSwipe && ds.power !== 'off' && (grid.locked || (ds.liveGlass && await stockScreen(page, 'lock')))) {
      swipedAt = await page.evaluate(() => performance.now());
      console.log(`[bench ${t.toFixed(1)}s] Swiping up on Lock Screen (glass=${!!ds.liveGlass} locked=${!!grid.locked})`);
      await page.locator('#screen').screenshot({ path: resolve(captures, 'lock-before-swipe.png') }).catch(() => {});
      await page.click('#swipe');
      nextSwipe = t + 30;
    } else if (ds.liveGlass && t >= nextSwipe && firstGlass !== null && t - firstGlass > 45 && ds.power !== 'off') {
      swipedAt = await page.evaluate(() => performance.now());
      console.log(`[bench ${t.toFixed(1)}s] Fallback swipe after liveGlass (frames=${ds.frames})`);
      await page.locator('#screen').screenshot({ path: resolve(captures, 'fallback-before-swipe.png') }).catch(() => {});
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
  if (homeAt === null) {
    await page.locator('#screen').screenshot({ path: resolve(captures, 'timeout-boot.png') }).catch(() => {});
    const logTail = await page.textContent('#log').catch(() => '');
    console.log('[bench] Boot timeout log tail:\n' + logTail.slice(-1500));
  }
  assert.ok(homeAt !== null, 'Timed out waiting for Home Screen');

  const box = await page.locator('#screen').boundingBox();
  const returnHome = async (label) => {
    const t0 = Date.now();
    await page.click('#swipe');
    while (Date.now() - t0 < 45000) {
      await page.waitForTimeout(30);
      const g = await gridState(page);
      if (g.icons || await stockScreen(page, 'home')) return Date.now() - t0;
    }
    throw Error(`Return Home timed out from ${label}`);
  };

  await page.waitForTimeout(3500);
  if (process.env.LAB_RB_DIAG_ONLY === '1') {
    await page.locator('#screen').screenshot({ path: resolve(captures, 'diag-home.png') });
    await dragScreen(page, [0.15, 0.50], [0.85, 0.50]);
    await page.waitForTimeout(4500);
    await page.locator('#screen').screenshot({ path: resolve(captures, 'diag-today.png') });
    const gpuLogLines = await page.evaluate(() => (document.querySelector('#log')?.textContent || '').split('\n').filter(l => /\[GPU\]|Pipeline rejected|Rejected Metal|Rejected GPU|RenderBox/i.test(l)));
    writeFileSync(resolve(captures, 'rb-diag.json'), JSON.stringify({ firstGlassSec: firstGlass ? +firstGlass.toFixed(2) : null, homeSec: homeAt ? +homeAt.toFixed(2) : null, rbLogs, gpuLogLines }, null, 2));
    console.log('[rb-diag] saved rbLogs=' + rbLogs.length + ' gpuLogLines=' + gpuLogLines.length);
    await browser?.close().catch(() => {});
    origin.close();
    process.exit(0);
  }

  // 1. Open Clock -> Stopwatch -> Digital (30 Hz) AND Analog (60 Hz hands-off!)
  const tClock0 = Date.now();
  await page.mouse.click(box.x + box.width * 0.615, box.y + box.height * 0.466);
  let clockMs = null;
  while (Date.now() - tClock0 < 60000) {
    await page.waitForTimeout(30);
    if (await stockScreen(page, 'clock')) { clockMs = Date.now() - tClock0; break; }
  }
  assert.ok(clockMs !== null, 'Clock did not open');

  await page.waitForTimeout(1200);
  const tSw0 = Date.now();
  await page.mouse.click(box.x + box.width * 0.605, box.y + box.height * 0.925);
  let stopwatchMs = null;
  while (Date.now() - tSw0 < 60000) {
    await page.waitForTimeout(30);
    if (await stockScreen(page, 'stopwatch')) { stopwatchMs = Date.now() - tSw0; break; }
  }
  assert.ok(stopwatchMs !== null, 'Stopwatch did not open');

  await page.waitForTimeout(600);
  await page.mouse.click(box.x + box.width * 0.81, box.y + box.height * 0.505);
  await page.waitForTimeout(2200);
  const swDigStart = await page.evaluate(() => performance.now());
  await page.waitForTimeout(4000);
  const swDigEnd = await page.evaluate(() => performance.now());

  await dragScreen(page, [0.82, 0.30], [0.18, 0.30]);
  await page.waitForTimeout(2200);
  const mSw0 = latestMetrics;
  const swAnaStart = await page.evaluate(() => performance.now());
  await page.waitForTimeout(5000);
  const swAnaEnd = await page.evaluate(() => performance.now());
  const mSw1 = latestMetrics;
  await page.locator('#screen').screenshot({ path: resolve(captures, 'stopwatch-analog-offscreen.png') });
  await dragScreen(page, [0.18, 0.30], [0.82, 0.30]);
  await page.waitForTimeout(400);
  await page.mouse.click(box.x + box.width * 0.81, box.y + box.height * 0.505);
  await page.waitForTimeout(400);
  const returnMs = await returnHome('Stopwatch');
  await page.waitForTimeout(1200);

  // 2. Control Center Liquid Glass + 5s Brightness Slider Drag (~125 Hz pointer rate)
  const tCc0 = Date.now();
  await dragScreen(page, [0.85, 0.04], [0.85, 0.48]);
  let controlCenterMs = null;
  while (Date.now() - tCc0 < 25000) {
    await page.waitForTimeout(30);
    if (await stockScreen(page, 'panel')) { controlCenterMs = Date.now() - tCc0; break; }
  }
  let ccDragStart = null, ccDragEnd = null, mCc0 = null, mCc1 = null;
  if (controlCenterMs !== null) {
    await page.waitForTimeout(800);
    mCc0 = latestMetrics;
    const bx = box.x + box.width * 0.605;
    await page.mouse.move(bx, box.y + box.height * 0.48);
    if (sampler) await sampler.start('controlCenter');
    ccDragStart = await page.evaluate(() => performance.now());
    await page.mouse.down();
    const ccBegan = performance.now();
    try {
      while (performance.now() - ccBegan < 5600) {
        const off = (performance.now() - ccBegan) % 1400;
        const p = 1 - Math.abs(1 - off / 700);
        await page.mouse.move(bx, box.y + box.height * (0.50 - 0.14 * p));
        await page.waitForTimeout(4);
      }
    } finally {
      await page.mouse.up();
      if (sampler) await sampler.stop();
    }
    ccDragEnd = await page.evaluate(() => performance.now());
    await page.waitForTimeout(400);
    mCc1 = latestMetrics;
    await page.locator('#screen').screenshot({ path: resolve(captures, 'cc-glass-offscreen.png') });
    await returnHome('ControlCenter');
    await page.waitForTimeout(1200);
  }

  // 3. Settings -> Scroll into mid-list first, then 5s Cold Scroll + 5s Warm Scroll
  const tSet0 = Date.now();
  await page.mouse.click(box.x + box.width * 0.615, box.y + box.height * 0.697);
  let settingsMs = null;
  while (Date.now() - tSet0 < 60000) {
    await page.waitForTimeout(30);
    if (await stockScreen(page, 'settings')) { settingsMs = Date.now() - tSet0; break; }
  }
  let scrollColdStart = null, scrollWarmStart = null, scrollEnd = null, mSet0 = null, mSet1 = null;
  if (settingsMs !== null) {
    await page.waitForTimeout(1000);
    await dragScreen(page, [0.50, 0.72], [0.50, 0.36]);
    await page.waitForTimeout(700);
    mSet0 = latestMetrics;
    const sx = box.x + box.width * 0.50;
    await page.mouse.move(sx, box.y + box.height * 0.66);
    scrollColdStart = await page.evaluate(() => performance.now());
    await page.mouse.down();
    const sBegan = performance.now();
    try {
      while (performance.now() - sBegan < 11000) {
        if (!scrollWarmStart && performance.now() - sBegan >= 5500) {
          scrollWarmStart = await page.evaluate(() => performance.now());
          if (sampler) await sampler.start('settingsWarm');
        }
        const offset = (performance.now() - sBegan) % 1600;
        const progress = 1 - Math.abs(1 - offset / 800);
        const y = 0.66 - 0.34 * progress;
        await page.mouse.move(sx, box.y + box.height * y);
        await page.waitForTimeout(4);
      }
      await page.mouse.move(sx, box.y + box.height * 0.66);
      await page.waitForTimeout(120);
    } finally {
      await page.mouse.up();
      if (sampler) await sampler.stop();
    }
    scrollEnd = await page.evaluate(() => performance.now());
    await page.waitForTimeout(400);
    mSet1 = latestMetrics;
    await page.locator('#screen').screenshot({ path: resolve(captures, 'settings-scroll-offscreen.png') });
    await returnHome('Settings');
    await page.waitForTimeout(2600);
  }

  // 4. Home Screen Page 1 Liquid Glass Left-Pan
  const yPan = box.y + box.height * 0.78;
  await page.mouse.move(box.x + box.width * 0.74, yPan);
  const panStart = await page.evaluate(() => performance.now());
  await page.mouse.down();
  const panBegan = performance.now();
  try {
    while (performance.now() - panBegan < 5400) {
      const off = (performance.now() - panBegan) % 1200;
      const p = 1 - Math.abs(1 - off / 600);
      await page.mouse.move(box.x + box.width * (0.74 - 0.30 * p), yPan);
      await page.waitForTimeout(4);
    }
    await page.mouse.move(box.x + box.width * 0.74, yPan);
    await page.waitForTimeout(150);
  } finally {
    await page.mouse.up();
  }
  await page.waitForTimeout(1400);

  // 5. Home Screen Full Cross-Page / App Library Drag
  const mDrag0 = latestMetrics;
  const yDrag = box.y + box.height * 0.78;
  await page.mouse.move(box.x + box.width * 0.86, yDrag);
  if (sampler) await sampler.start('homeCrossDrag');
  const dragStart = await page.evaluate(() => performance.now());
  await page.mouse.down();
  const dragBegan = performance.now();
  try {
    while (performance.now() - dragBegan < 9000) {
      const offset = (performance.now() - dragBegan) % 1800;
      const progress = 1 - Math.abs(1 - offset / 900);
      await page.mouse.move(box.x + box.width * (0.86 - 0.61 * progress), yDrag);
      await page.waitForTimeout(4);
    }
    await page.mouse.move(box.x + box.width * 0.86, yDrag);
    await page.waitForTimeout(150);
  } finally {
    await page.mouse.up();
    if (sampler) await sampler.stop();
  }
  await page.waitForTimeout(800);
  const mDrag1 = latestMetrics;
  await page.locator('#screen').screenshot({ path: resolve(captures, 'after-drag-offscreen.png') });

  const { framesMs, timeOrigin } = await page.evaluate(() => ({ framesMs: window.__framesMs, timeOrigin: performance.timeOrigin }));
  const frameLog = await page.evaluate(() => {
    const t = document.querySelector('#log')?.textContent || '';
    return t.split('\n').filter(l => l.includes('frames:') || l.includes('gpu calls:')).slice(-80);
  });
  if (frameLog.length) {
    writeFileSync(resolve(captures, 'ikernel-frames.log'), frameLog.join('\n') + '\n');
    console.log('IKERNEL FRAME LOG (last 35 lines):\n' + frameLog.slice(-35).join('\n'));
  }
  const act = (s, e) => s && e ? summarizeActivity(timeOrigin + s, timeOrigin + e) : null;
  const result = {
    offscreenDirectGpu: true,
    versionBadge,
    package: pkgDir || 'lab-server',
    firstGlassSec: +firstGlass.toFixed(2),
    homeSec: +homeAt.toFixed(2),
    clockMs,
    stopwatchMs,
    returnMs,
    controlCenterMs,
    settingsMs,
    unlockAnim: swipedAt ? summarizeWindow(framesMs, swipedAt + 100, swipedAt + 1600) : null,
    stopwatchDigital: summarizeWindow(framesMs, swDigStart, swDigEnd),
    stopwatchAnalog60Hz: summarizeWindow(framesMs, swAnaStart, swAnaEnd),
    controlCenterDrag5s: ccDragStart ? summarizeWindow(framesMs, ccDragStart + 400, ccDragStart + 5400) : null,
    settingsScrollCold5s: scrollColdStart ? summarizeWindow(framesMs, scrollColdStart + 400, scrollColdStart + 5400) : null,
    settingsScrollWarm5s: scrollWarmStart ? summarizeWindow(framesMs, scrollWarmStart, scrollWarmStart + 5000) : null,
    homeIntraPan5s: summarizeWindow(framesMs, panStart + 400, panStart + 5400),
    homeCrossDrag8s: summarizeWindow(framesMs, dragStart + 500, dragStart + 8500),
    telemetry: {
      analogStopwatch: diffMetrics(mSw0, mSw1),
      controlCenter: diffMetrics(mCc0, mCc1),
      settingsScroll: diffMetrics(mSet0, mSet1),
      homeCrossDrag: diffMetrics(mDrag0, mDrag1),
    },
    ...(activityBins.length ? {
      activity: {
        controlCenterDrag5s: act(ccDragStart + 400, ccDragStart + 5400),
        settingsScrollWarm5s: act(scrollWarmStart, scrollWarmStart + 5000),
        homeIntraPan5s: act(panStart + 400, panStart + 5400),
        homeCrossDrag8s: act(dragStart + 500, dragStart + 8500),
      },
    } : {}),
    ...(cdpRecords.length ? { cdpProfile: cdpRecords } : {}),
    ...(liftoffWarm.length ? { liftoffWarm } : {}),
    ...(rbLogs.length ? { rbLogs } : {}),
  };
  const gpuLogLines = await page.evaluate(() => {
    const t = document.querySelector('#log')?.textContent || '';
    return t.split('\n').filter(l => /\[GPU\]|Pipeline rejected|Rejected Metal|Rejected GPU|RenderBox/i.test(l)).slice(-200);
  }).catch(() => []);
  if (gpuLogLines.length) result.gpuLogLines = gpuLogLines;
  writeFileSync(resolve(captures, 'fps-results.json'), JSON.stringify(result, null, 2));
  console.log('V24 OFFSCREEN FPS RESULTS:\n' + JSON.stringify({ ...result, rbLogs: rbLogs.length, gpuLogLines: gpuLogLines.length }, null, 2));
} finally {
  await sampler?.close().catch(() => {});
  await browser?.close();
  origin.close();
}
