// SPDX-License-Identifier: AGPL-3.0-only
// Tabphone v26. Timestamp SwapEnd notifications on #screen. Leave labTimeline
// unset so even traced runs use the normal OffscreenCanvas WebGPU path.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stockScreen, dragScreen } from '../app/metal-home-check.mjs';
import { gridState } from './grid-check.mjs';
import { workerSampler } from './host-profile.mjs';
import { checkGuestVm, fullVmRequired } from './host-scaling.mjs';
import assert from 'node:assert/strict';

export function benchOptions(args, env) {
  const period = args.find(arg => arg.startsWith('--intra-period-ms='));
  const intraPeriodMs = Number(period?.split('=')[1] ?? env.LAB_INTRA_PERIOD_MS ?? 1800);
  if (!Number.isFinite(intraPeriodMs) || intraPeriodMs <= 0) throw Error('Expected a positive --intra-period-ms=<ms>');
  return {
    intraPeriodMs,
    probeHomeX: args.includes('--probe-home-x') || env.LAB_PROBE_HOME_X === '1',
    frameTrace: args.includes('--frame-trace') || env.LAB_FRAME_TRACE === '1',
    enforceFullVm: fullVmRequired(env),
  };
}

async function startOrigin(pkgDir, frameTrace) {
  if (pkgDir) {
    const child = spawn(process.execPath, [resolve(pkgDir, 'start.cjs')], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, LAB_FRAME_TRACE: frameTrace ? '1' : '0' },
    });
    const rl = createInterface({ input: child.stdout });
    let pkgUrl;
    for await (const line of rl) {
      if (line.startsWith('http://127.0.0.1:')) { pkgUrl = line.trim(); break; }
    }
    if (!pkgUrl) { child.kill('SIGTERM'); throw Error('Package server did not print URL'); }
    return { close: () => child.kill('SIGTERM'), url: pkgUrl };
  }
  const { bundle, serve } = await import('./server.mjs');
  if (frameTrace) {
    const { tracedLabSite } = await import('./relay/host.mjs');
    return tracedLabSite((await bundle()).assets);
  }
  const { server, url } = await serve();
  return { close: () => server.close(), url };
}

export function summarizeWindow(framesMs, startMs, endMs) {
  assert.ok(endMs > startMs, 'Expected a positive measurement window');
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
  // Subtraction at a nonzero page timestamp can push an exact boundary
  // across the threshold (e.g. 72.4 - 52.4). Preserve raw swap precision.
  const epsilon = Number.EPSILON * Math.max(Math.abs(startMs), Math.abs(endMs));
  const within = ms => dts.length ? +(100 * dts.filter(d => d <= ms + epsilon).length / dts.length).toFixed(1) : 0;
  return {
    startMs, endMs, rawSwapsMs: inWin,
    frames: inWin.length,
    durationMs: Math.round(endMs - startMs),
    fps: +(inWin.length / durS).toFixed(2),
    perSecond,
    minSecFps: Math.min(...perSecond),
    minActiveSecFps: activeSecs.length ? Math.min(...activeSecs) : 0,
    maxSecFps: Math.max(...perSecond),
    medianDtMs: pct(0.5),
    p95DtMs: pct(0.95),
    p99DtMs: pct(0.99),
    maxGapMs: +maxGap.toFixed(2),
    gapsOver50ms,
    gapsOver100ms,
    gapsOver200ms,
    pct60HzStrict: within(17.5),
    pct60HzIdeal: within(16.9),
    pct50HzCompat: within(20),
  };
}

// The stock detector has no Today case. Require the Calendar and Weather
// widgets below the wide battery widget, plus the full-width News card.
export function todayView(rgba) {
  function patch(x0, y0, x1, y1, test) {
    let hits = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = 4 * (y * 28 + x);
      if (test(rgba[i], rgba[i + 1], rgba[i + 2])) hits++;
    }
    return hits / ((x1 - x0) * (y1 - y0));
  }
  const white = (r,g,b) => Math.min(r,g,b) > 210;
  const blue = (r,g,b) => b > 110 && b > r + 55 && b > g + 15;
  const red = (r,g,b) => r > 85 && r > g + 50 && r > b + 20;
  return patch(3, 6, 25, 16, red) > 0.6 && patch(2, 18, 13, 28, white) > 0.75 &&
    patch(15, 18, 26, 28, blue) > 0.8 && patch(3, 31, 25, 41, white) > 0.55;
}

export async function homeScreen(page) {
  const grid = await gridState(page);
  if (grid.locked) return 'locked';
  if (grid.icons && (grid.wallpaper || await stockScreen(page, 'home'))) return 'page1';
  if (grid.icons || await stockScreen(page, 'home')) return 'unknown';
  const png = await page.locator('#screen').screenshot();
  const rgba = await page.evaluate(async data => {
    const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type: 'image/png' }));
    const ctx = new OffscreenCanvas(28, 60).getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, 28, 60);
    image.close();
    return Array.from(ctx.getImageData(0, 0, 28, 60).data);
  }, png.toString('base64'));
  return todayView(rgba) ? 'today' : 'unknown';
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
    livePacksBuilt: dj('livePacksBuilt'),
    livePackRegions: dj('livePackRegions'),
    livePackSwaps: dj('livePackSwaps'),
    livePackSkippedStale: dj('livePackSkippedStale'),
    livePackRepacks: dj('livePackRepacks'),
    turbofanPretiered: dj('turbofanPretiered'),
    turbofanPretierMs: +(dj('turbofanPretierMs')).toFixed(1),
    dedupHits: dj('dedupHits'),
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
    simdDiffCalls: dd('simdDiffCalls'),
    simdDiffReused: dd('simdDiffReused'),
    simdDiffMiB: +(dd('simdDiffBytes') / 1048576).toFixed(2),
    recycledUniforms: dgi('recycledUniforms'),
    recycledFbCopies: dgi('recycledFbCopies'),
    recycledSampleTex: dgi('recycledSampleTex'),
    recycledTextures: dgi('recycledTextures'),
    staleClears: dgi('staleClears'),
    displayFastWakes: dgi('displayFastWakes'),
    displayWaitTimeouts: dgi('displayWaitTimeouts'),
    unstagedPresents: dgi('unstagedPresents'),
    variantCompiles: dgi('variantCompiles'),
    variantCompileMs: dg('variantCompileMs'),
    variantCacheHits: dgi('variantCacheHits'),
    residentOmittedMiB: +(dgi('residentOmittedBytes') / 1048576).toFixed(2),
  };
}

async function main() {
  const { chromium } = await import('playwright-core');
  const options = benchOptions(process.argv.slice(2), process.env);
  process.chdir(fileURLToPath(new URL('.', import.meta.url)));
  const captures = resolve(process.env.LAB_CAPTURES || 'tmp/v26-fps');
  mkdirSync(captures, { recursive: true });
  const pkgDir = process.env.LAB_PACKAGE ? resolve(process.env.LAB_PACKAGE) : null;
  const cdpRecords = [];
  const origin = await startOrigin(pkgDir, options.frameTrace);
  let browser, sampler = null;
  try {
    const extraArgs = (process.env.LAB_CHROMIUM_ARGS || '').trim().split(/\s+/).filter(Boolean);
    browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true, timeout: 140000, ...(extraArgs.length ? { args: extraArgs } : {}) });
    const page = await browser.newPage({ viewport: { width: 1290, height: 908 } });
    const files = ['rootfs.img', 'data.img'].map(f => resolve('../inputs', f));

    await page.addInitScript(({frameTrace, enforceFullVm}) => {
      if (frameTrace) window.LAB_FRAME_TRACE = '1';
      if (enforceFullVm) window.LAB_ENFORCE_FULL_VM = '1';
      window.__framesMs = [];
      addEventListener('DOMContentLoaded', () => {
        const el = document.querySelector('#screen');
        if (el) {
          // A recovery boot can replace the transferred canvas.
          new MutationObserver(changes => {
            for (const change of changes) if (change.target.id === 'screen' && change.target.dataset.frames)
              window.__framesMs.push(performance.now());
          }).observe(el.parentNode, { subtree: true, attributes: true, attributeFilter: ['data-frames'] });
        }
        // Older packages only publish the actual configuration in the host log.
        const log = document.querySelector('#log');
        if (log) new MutationObserver((_, observer) => {
          if (document.querySelector('#screen')?.dataset.vm) return observer.disconnect();
          const m = /\[Host\] (\d+) vCPUs .*?, (\d+) MiB RAM/.exec(log.textContent);
          if (m) window.__legacyVm = {cpus: +m[1], ramMiB: +m[2]};
        }).observe(log, { childList: true });
      });
    }, options);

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
    if (options.frameTrace) {
      assert.ok(await page.evaluate(() => typeof window.__tabphoneFrameTrace === 'function'),
        'This package does not expose a frame trace. Use a v26 build.');
    }

    const start = Date.now();
    let firstGlass = null, homeAt = null, nextSwipe = 0, nextWake = 0, swipedAt = null, lastLog = 0, vm;
    while (Date.now() - start < Number(process.env.BOOT_MS || 360000)) {
      await page.waitForTimeout(600);
      const t = (Date.now() - start) / 1000;
      const ds = await page.evaluate(() => ({ ...document.querySelector('#screen').dataset }));
      const st = await page.innerText('#status');
      assert.notEqual(st, 'Run failed', ds.error || 'Run failed');
      // Re-read after a recovery boot, which can choose another RAM fallback.
      const current = ds.vm ? JSON.parse(ds.vm) : latestMetrics?.vm || await page.evaluate(() => window.__legacyVm);
      if (current && (!vm || vm.cpus !== current.cpus || vm.ramMiB !== current.ramMiB)) {
        vm = current;
        checkGuestVm(vm, options.enforceFullVm);
        console.log('[bench] actual VM', vm);
      }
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
      const full = !!ds.liveGlass && ((grid.icons && grid.wallpaper) || await stockScreen(page, 'home'));
      if (full) {
        homeAt = t;
        console.log(`[bench ${t.toFixed(1)}s] Home Screen reached! frames=${ds.frames}`);
        await page.locator('#screen').screenshot({ path: resolve(captures, 'home-offscreen.png') });
        break;
      }
      if (ds.liveGlass && t >= nextSwipe && ds.power !== 'off' &&
          (grid.locked || await stockScreen(page, 'lock') || t - firstGlass > 45)) {
        console.log(`[bench ${t.toFixed(1)}s] Swiping up (locked=${!!grid.locked})`);
        swipedAt = await page.evaluate(() => {
          const now = performance.now();
          document.querySelector('#swipe').click();
          return now;
        });
        nextSwipe = t + 30;
        // gridState and stockScreen also take screenshots. Keep ALL readback
        // outside [swipedAt + 100, swipedAt + 1600), even on a fast unlock.
        await page.waitForTimeout(1600);
      }
    }
    if (homeAt === null) {
      await page.locator('#screen').screenshot({ path: resolve(captures, 'timeout-boot.png') }).catch(() => {});
      const logTail = await page.textContent('#log').catch(() => '');
      console.log('[bench] Boot timeout log tail:\n' + logTail.slice(-1500));
    }
    assert.ok(homeAt !== null, 'Timed out waiting for Home Screen');
    checkGuestVm(vm, options.enforceFullVm);
    if (process.env.LAB_CDP_PROFILE === '1')
      sampler = await workerSampler(browser, origin.url, vm.cpus, rec => cdpRecords.push(rec));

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
      return;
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
    let ccDragStart = null, mCc0 = null, mCc1 = null;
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
    assert.notEqual(settingsMs, null, 'Settings cold launch timed out');
    console.log(`[bench] Settings cold launch ${settingsMs} ms`);
    await page.waitForTimeout(1000);
    await dragScreen(page, [0.50, 0.72], [0.50, 0.36]);
    await page.waitForTimeout(700);
    const mSet0 = latestMetrics;
    const sx = box.x + box.width * 0.50;
    await page.mouse.move(sx, box.y + box.height * 0.66);
    let scrollWarmStart = null;
    const scrollColdStart = await page.evaluate(() => performance.now());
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
    await page.waitForTimeout(400);
    const mSet1 = latestMetrics;
    await page.locator('#screen').screenshot({ path: resolve(captures, 'settings-scroll-offscreen.png') });
    await returnHome('Settings');
    await page.waitForTimeout(2600);

    // Verify a settled screen twice. Never relabel a failed drag based on
    // where it happened to land, or assume a missing grid means Today View.
    async function requireScreen(expected, label) {
      const deadline = performance.now() + 5000;
      let actual, consecutive = 0;
      do {
        actual = await homeScreen(page);
        consecutive = actual === expected ? consecutive + 1 : 0;
        if (consecutive === 2) return actual;
        await page.waitForTimeout(150);
      } while (performance.now() < deadline);
      await page.locator('#screen').screenshot({ path: resolve(captures, label + '-mismatch.png') });
      assert.fail(`${label} expected settled ${expected}, last screen was ${actual}`);
    }
    const yDrag = box.y + box.height * 0.78;
    const moveX = x => page.mouse.move(box.x + box.width * x, yDrag);
    async function homeDrag(label, screen, from, travel, duration, period) {
      const startScreen = await requireScreen(screen, label + '-start');
      await moveX(from);
      if (sampler) await sampler.start(label);
      const before = latestMetrics;
      const start = await page.evaluate(() => performance.now());
      await page.mouse.down();
      const began = performance.now();
      try {
        let elapsed;
        let lastX = from;
        while ((elapsed = performance.now() - began) < duration) {
          const progress = 1 - Math.abs(1 - 2 * (elapsed % period) / period);
          lastX = from - travel * progress;
          await moveX(lastX);
          await page.waitForTimeout(4);
        }
        // Ease back slowly outside the measured interval with zero release velocity
        // so Page 1 is never flung into Today View on fast or slow guests.
        for (let i = 1; i <= 12; i++) {
          await moveX(lastX + (from - lastX) * (i / 12));
          await page.waitForTimeout(25);
        }
        await page.waitForTimeout(350);
      } finally {
        await page.mouse.up();
        if (sampler) await sampler.stop();
      }
      await page.waitForTimeout(1000);
      const after = latestMetrics;
      const endScreen = await requireScreen(screen, label + '-end');
      await page.locator('#screen').screenshot({ path: resolve(captures, label + '-offscreen.png') });
      return {start, startScreen, endScreen, telemetry: diffMetrics(before, after)};
    }

    async function switchHomeScreen(target, fromX, toX) {
      for (let attempt = 1; attempt <= 4; attempt++) {
        if (await homeScreen(page) === target) return;
        const ySw = box.y + box.height * (attempt % 2 === 1 ? 0.78 : 0.50);
        await page.mouse.move(box.x + box.width * fromX, ySw);
        await page.mouse.down();
        for (let i = 1; i <= 10; i++) {
          const f = i / 10;
          await page.mouse.move(box.x + box.width * (fromX + (toX - fromX) * f), ySw);
          await page.waitForTimeout(16);
        }
        await page.mouse.up();
        await page.waitForTimeout(1600);
        if (await homeScreen(page) === target) return;
      }
    }

    const pan = await homeDrag('homeIntraPan', 'page1', 0.74, 0.30, 5400, options.intraPeriodMs);
    // Same leftwards, 9 s triangle wave as v25, discarding 500 ms at each end.
    const page1 = await homeDrag('homePage1Drag', 'page1', 0.86, 0.61, 9000, 1800);
    await switchHomeScreen('today', 0.12, 0.90);
    const today = await homeDrag('homeTodayDrag', 'today', 0.86, 0.61, 9000, 1800);

    if (options.probeHomeX) {
      // Diagnostic screenshots deliberately happen outside all FPS windows.
      await switchHomeScreen('page1', 0.88, 0.12);
      await requireScreen('page1', 'home-probe-start');
      await moveX(0.86);
      await page.mouse.down();
      try {
        for (const x of [0.7, 0.5, 0.3]) {
          await page.mouse.move(box.x + box.width * x, yDrag, { steps: 10 });
          await page.waitForTimeout(200);
          await page.locator('#screen').screenshot({ path: resolve(captures, `home-page1-x${x}.png`) });
        }
        await page.mouse.move(box.x + box.width * 0.86, yDrag, { steps: 20 });
        await page.waitForTimeout(300);
      } finally {
        await page.mouse.up();
      }
    }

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
    const homeWindow = ({start, startScreen, endScreen}, offset = 500, duration = 8000) => ({
      ...summarizeWindow(framesMs, start + offset, start + offset + duration), startScreen, endScreen,
    });
    const result = {
      offscreenDirectGpu: true,
      options, timeOrigin, vm, cpus: vm.cpus, ramMiB: vm.ramMiB,
      versionBadge,
      package: pkgDir || 'lab-server',
      firstGlassSec: +firstGlass.toFixed(2),
      homeSec: +homeAt.toFixed(2),
      clockMs,
      stopwatchMs,
      returnMs,
      controlCenterMs,
      settingsMs, settingsColdLaunchMs: settingsMs,
      unlockAnim: swipedAt ? summarizeWindow(framesMs, swipedAt + 100, swipedAt + 1600) : null,
      stopwatchDigital: summarizeWindow(framesMs, swDigStart, swDigEnd),
      stopwatchAnalog60Hz: summarizeWindow(framesMs, swAnaStart, swAnaEnd),
      controlCenterDrag5s: ccDragStart ? summarizeWindow(framesMs, ccDragStart + 400, ccDragStart + 5400) : null,
      settingsScrollCold5s: scrollColdStart ? summarizeWindow(framesMs, scrollColdStart + 400, scrollColdStart + 5400) : null,
      settingsScrollWarm5s: scrollWarmStart ? summarizeWindow(framesMs, scrollWarmStart, scrollWarmStart + 5000) : null,
      homeIntraPan5s: homeWindow(pan, 400, 5000),
      homePage1Drag8s: homeWindow(page1),
      homeTodayDrag8s: homeWindow(today),
      telemetry: {
        analogStopwatch: diffMetrics(mSw0, mSw1),
        controlCenter: diffMetrics(mCc0, mCc1),
        settingsScroll: diffMetrics(mSet0, mSet1),
        homeIntraPan: pan.telemetry,
        homePage1Drag: page1.telemetry,
        homeTodayDrag: today.telemetry,
      },
      finalMetrics: latestMetrics ? {
        jit: latestMetrics.jit || null,
        pipelines: latestMetrics.gpu?.pipelines || null,
        bgMissReasons: latestMetrics.gpu?.bindGroupMissReasons || null,
        recycledTextures: latestMetrics.gpu?.recycledTextures || 0,
        displayFastWakes: latestMetrics.gpu?.displayFastWakes || 0,
        displayWaitTimeouts: latestMetrics.gpu?.displayWaitTimeouts || 0,
        unstagedPresents: latestMetrics.gpu?.unstagedPresents || 0,
      } : null,
      ...(activityBins.length ? {
        activity: {
          controlCenterDrag5s: act(ccDragStart + 400, ccDragStart + 5400),
          settingsScrollWarm5s: act(scrollWarmStart, scrollWarmStart + 5000),
          homeIntraPan5s: act(pan.start + 400, pan.start + 5400),
          homePage1Drag8s: act(page1.start + 500, page1.start + 8500),
          homeTodayDrag8s: act(today.start + 500, today.start + 8500),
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
    if (options.frameTrace) {
      const trace = await page.evaluate(() => JSON.stringify(window.__tabphoneFrameTrace()));
      writeFileSync(resolve(captures, 'frame-trace.json'), trace);
      result.frameTrace = 'frame-trace.json';
    }
    writeFileSync(resolve(captures, 'fps-results.json'), JSON.stringify(result, null, 2));
    console.log('V26 OFFSCREEN FPS RESULTS:\n' + JSON.stringify({ ...result, rbLogs: rbLogs.length,
      gpuLogLines: gpuLogLines.length }, (key, value) => key === 'rawSwapsMs' ? undefined : value, 2));
  } finally {
    await sampler?.close().catch(() => {});
    await browser?.close();
    origin.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
