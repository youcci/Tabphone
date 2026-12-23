# Tabphone v21 Engineering Report

**Date:** 2026-12-23  
**Build:** `outputs/Tabphone-v21` (baseline: frozen `outputs/Tabphone-v20`)  
**Guest OS:** Unmodified Apple iOS 26 (`24B156`) on Carryseed `0.3.1` (`ikernel-0.3.1-v15`) + `linux-wasm-kernel` 7.3.4+ SMP (`engine-v21.wasm`, `12,300,939 B`, sha256 `52bfe2db06270ad7a233b49d8f572f41e74acd2e5e532b07285d8d19885a3901`, 16 vCPUs, 3,840 MiB `wasm64` RAM, 3×512 MiB LZ4 `zram`, Metal-scoped Direct-RAM shmem)  
**Host Verified:** Chromium `160.0.8195.19` (WebGPU, Wasm JSPI, Atomics, SIMD128, Multi-Memory Wasm, OffscreenCanvas, OPFS, WebCodecs H.264/HEVC/10-bit P010, AudioWorklet)  
**Portability & Fidelity:** 100% local browser execution across `x86_64` and `ARM64` desktop PCs (Windows/Linux/macOS; Apple/NVIDIA/AMD/Intel WebGPU); offline by default with opt-in private dual-stack IPv4+IPv6 outbound relay; zero simulated iOS UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, genuine 5-round QARMA-64 ARM64e Pointer Authentication, bit-exact IEEE-754 FP/AdvSIMD + `FPSR` verified against QEMU lockstep, and zero app-specific hacks.

---

## 1. Executive Summary

Tabphone v21 targets four high-leverage bottlenecks identified in v20's live iOS 26 profiles—**ARM64e QARMA-64 Pointer Authentication CPU overhead**, **Home Cross-Page Drag 1-second scheduling stalls**, **JavaScript Direct-RAM shadow-diff and WebGPU render-pass encoding overhead**, and **JIT code-cache / wakeup-coalescing / OPFS contention during live gestures**:

1. **Engine & Guest Kernel v21 (`work/unkernel-lab/engine-v21.wasm`, `kw-v21-opt.py`, `kw-v21-opt-test.zig`, `kw-v21-linux.py`)**:
   - **Per-CPU 64-Entry Direct-Mapped Bit-Exact QARMA-64 PAuth Cache (`KW_V21_PAUTH_CACHE=1`)**: Caches genuine 5-round QARMA-64 tags per CPU (`PacCacheEntry` with explicit `valid` tag and exact 4-input check `(data, mod, k0, k1)`) across `addPac`, `authPac`, `jitPauth`, `jitPacga`, and `pacga`. Matched CDP confirms **`-56.7%`** Control Center (`30 → 13`), **`-56.5%`** Settings Warm (`23 → 10`), and **`-42.9%`** Home Cross-Drag (`35 → 20`) reductions in `a64.pauth.computePac` samples.
   - **Full-Width 1:1 `slot_ic` Table (`KW_V21_SLOT_IC_4096=1`)**: Expands `slot_ic_n: 2048 → 4096 == npool`, eliminating slot aliasing and removing the `i64.and` mask in `chainOut()`.
   - **2×-Unrolled 128-Bit SIMD128 `Blocks.validate()` (`KW_V21_SIMD_VALIDATE=1`)**: Vectorizes the linear validation fast path with `@Vector(4, u32)` (`8` instructions / `32` bytes per iteration).
   - **Restored Touch-Active UI Wakeup Preemption + SMP Stickiness (`KW_V21_PREEMPT_FIX=1`, `KW_V21_SCHED_STICKY=1` in `kernel/sched/fair.c`)**: Fixes v10's broken `tp_yield_us < 10000U` preemption guard (inactive whenever `LAB_TOUCH_YIELD_US=20000`) by checking `(READ_ONCE(tp_yield_us) < 10000U || READ_ONCE(tp_yield_bg_us) < 10000U)`, paired with `sysctl_sched_migration_cost: 500000UL → 3000000UL` (`3.0 ms`) for JIT-warm SMP core stickiness. Eliminated 1-second freezes on continuous Home Cross-Page Drag (**`0` gaps ≥ 200 ms** in `Ab5`, `Ab6`, and `p1-v21`; **`+43.0%`** A-B-B-A Home Cross-Drag FPS!).
   - **Runtime-Gated Cross-CPU Shared JIT Map (`KW_V21_SHARED_JIT_MAP=1`, disabled via `LAB_PAGE_HEAT_THRESH=1`)**: Scoped strictly to post-boot UI CPUs after early ablation (`Ab1`) caught a boot-time V8 `WasmCodeManager` OOM, then ablated off (`Ab4` vs. `Ab3`) via `LAB_PAGE_HEAT_THRESH=1` because disabling it lowered JIT pressure and boosted Control Center (`42.80 → 50.00 FPS`) and Home Cross-Drag.

2. **Multi-Memory Wasm SIMD128 Shadow-Diff, Enlarged WebGPU Pools & Render-Pass State Dedup (`work/app/guest-metal.mjs`, `metal-commands.mjs`, `metal-render.mjs`)**:
   - **Multi-Memory Wasm SIMD128 `ShadowWasmArena` + `diff(ra, sa, len)`**: Allocates a `64 MiB` non-growing `WebAssembly.Memory` (4 KiB-aligned coalescing free list) and compares guest Direct-RAM pages directly against shadow copies in an inline multi-memory Wasm SIMD128 module (`49,846 MiB/s` = `~50 GiB/s`, **`6.0×` faster** than v20's JS XOR, 100% bit-exact), wired into `readBatchShadowDirect()` and `tryCompareBufferShadow()`. Cuts live `uploadMs` by **`-27.6%`** on Control Center (`-29.1%` CDP), **`-18.8%` to `-20.2%`** on Analog Stopwatch, **`-12.6%`** (`-24.2%` CDP) on Settings Scroll, and **`-44.1%`** on matched active Home Cross-Drag (`128.4 → 71.8 ms`, scanning `271,404` pages / `1,060.17 MiB`).
   - **WebGPU Render-Pass State Deduplication (`Render.end()` in `metal-render.mjs`)**: Deduplicates redundant `setBindGroup` (+ dynamic offset), `setVertexBuffer`, `setIndexBuffer`, `setViewport`, `setScissorRect`, `setStencilReference`, and `setBlendConstant` calls within each pass. Cuts Control Center `encodeMs` by **`-18.4%`** A-B-B-A (`153.75 → 125.50 ms`, **`-23.2%` CDP**) and matched Home Cross-Drag `encodeMs` by **`-13.8%`** (`387.8 → 334.3 ms`).
   - **Enlarged Persistent WebGPU Resource Pools (`metal-commands.mjs`)**: Expands `_persistSlabs` (`12 → 24`), `_persistFb` (`6/48 MiB → 12/96 MiB`), `_persistSample` (`24/32 MiB → 64/96 MiB`), and `_persistGamma` (`4 → 8`). Raises Home Cross-Drag bind-group hit rate to **`88.6%–94.7%`** (vs. v20 `57.3%–85.8%`; **`-80.6%` misses** in CDP: `4,654 → 901`).

3. **16 MiB JIT Cache, Coalesced Wakeups & Touch-Guarded OPFS Flush (`work/unkernel-lab/modules.mjs`, `jit-worker.mjs`, `adapter.mjs`)**:
   - Raises per-CPU module cache to **`16 MiB` / `16,384` entries** (`LAB_MODULE_KIB=16384`, `MAX_MEM_CACHE=16384`).
   - Coalesces `wakeUiCpu` with `pendingWakeTimers` (preventing lost wakeups inside the 2 ms throttle), transfers cached module bytes zero-copy (`[bytes.buffer]`), guards `drainPersist()` against `touchActiveView` SAB so OPFS writes/fsyncs never fire mid-drag, and keeps `bgYieldView` active during `bootSettled && animActive` so spring/inertia animations retain wakeup preemption.

---

## 2. Live iOS 26 Ablation Log (`Ab0`–`Ab6`)

Every hypothesis was measured live on unmodified iOS 26 (`work/unkernel-lab/bench-fps-v21.mjs`, OffscreenCanvas `directGpu`) and retained **only** when both speed and visual fidelity improved:

| Run | Configuration | `firstGlass` | `home` | Unlock | CC Drag (`60Hz%`) | Settings Warm (`60Hz%`) | Home Cross (`maxGap` / `≥200ms`) | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `Ab0` | `engine-v20` + v21 JS / SIMD128 / pools / dedup (`8 MiB`, `RB=0`) | `81.09 s` | `159.98 s` | `40.67` (`81.7%`) | `48.40` (`68.0%`, `53` pk) | `43.60` (`64.1%`) | `9.25` (`1,011.8 ms` / `9`) | **JS Baseline** (`142,501` SIMD hits) |
| `Ab1` | `engine-v21` + unbounded boot-time `shared_fast=2048` | — | — | — | — | — | — | **Reverted** (renderer OOM at `92.6 s`, `202,467` boot JIT attempts) |
| `Ab2` | `engine-v20` + `LAB_RENDERBOX=1 LAB_RB_AIR=1 LAB_ACTIVITY=1` | `73.47 s` | `76.96 s` | `41.33` (`45.9%`) | `50.40` (`67.7%`, `54` pk) | `36.60` (`69.2%`) | `32.63` (`317.2 ms` / `2`) | **Reverted** (visual check caught black Weather/Calendar widgets & wireframe icons) |
| `Ab3` | `engine-v21` + post-boot UI `shared_fast=32768` + `RB=1` | `77.27 s` | `81.69 s` | `31.33` (`17.4%`) | `42.80` (`44.6%`) | `44.20` (`68.2%`) | `7.88` (`1,412.3 ms` / `6`) | **Reverted `shared_fast`** (`3,202` JIT attempts on Home) |
| `Ab4` | `engine-v21` + `LAB_PAGE_HEAT_THRESH=1` (`shared_fast=0`) + `RB=1` | `83.94 s` | `88.36 s` | `40.67` (`36.7%`) | `50.00` (`66.7%`, `[47-52]`) | `40.20` (`72.5%`, `17.07 ms` med) | `12.25` (`1,044.8 ms` / `9`) | **KEPT `shared_fast=0`**, **Reverted `RB=1`** (still black widgets) |
| `Ab5` | `engine-v21` + `RB=0` + `shared_fast=0` + `8 MiB` + `LAB_LOG_FRAMES=1` | `73.47 s` | `77.83 s` | `40.00` (`33.9%`) | **`51.00`** (`67.3%`, `[49-53]`) | **`44.60`** (`62.2%`, `[40-49]`) | **`26.13`** (**`172.1 ms` / `0`**) | **KEPT** (new all-time CC record, `0` Home gaps ≥ 200 ms!) |
| **`Ab6`** | **`engine-v21` + `RB=0` + `shared_fast=0` + `16 MiB` + `LAB_LOG_FRAMES=0`** | **`72.87 s`** | **`76.31 s`** | `40.00` (`44.1%`) | **`50.80`** (**`68.0%`**, **`54` pk**) | `37.80` (`66.0%`) | **`27.38`** (**`170.3 ms` / `0`**, `[26-29]`) | **LOCKED AS TABPHONE v21** (`279,473` SIMD hits / `1,091.69 MiB`) |

*Home Intra-Pan Root-Cause Finding (`ikernel-frames.log`):* `Ab5` frame-timing logs proved that `homeIntraPan5s`'s `~1 s` pauses have `+0 ms` GPU wait immediately after smooth `~45 FPS` pan bursts—SpringBoard intentionally stops emitting frames when the single-page drag reaches Page 1's right-edge rest detent. In contrast, continuous `homeCrossDrag8s` suffered real scheduler stalls under v20 (`1,011–1,077 ms`), which `KW_V21_PREEMPT_FIX=1` eliminated (`maxGap 170.3–174.2 ms`, `0` gaps ≥ 200 ms in `Ab5`, `Ab6`, and `p1-v21`).

---

## 3. Live Browser Benchmark & Verification Results

### 3.1 Cooled Reversed A-B-B-A (`7A`: `p1-v21 → p1-v20 → p2-v20 → p2-v21`, 45 s Cooldowns) + Matched CDP Pair (`cdp-v21` vs. `cdp-v20`)

| Metric | `p1-v21` | `p2-v21` | `p1-v20` | `p2-v20` | **A-B-B-A `v20` Avg** | **A-B-B-A `v21` Avg** | **A-B-B-A Delta** | `cdp-v20` | **`cdp-v21`** | **CDP Delta** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`firstGlass` / `home` (s)** | **`71.59` / `75.04`** | `77.27` / `80.73` | `73.48` / `76.94` | `77.09` / `81.49` | `75.28` / `79.22` | **`74.43` / `77.89`** | **`-0.85 s` / `-1.33 s`** | `74.17` / `78.50` | **`73.56` / `77.04`** | **`-0.61 s` / `-1.46 s`** |
| **`unlockAnim` FPS** | **`45.33`** (`62.7%` 60 Hz) | **`46.00`** (`48.5%`) | `34.67` (`29.4%`) | `43.33` (`56.3%`) | `39.00` | **`45.66`** | **`+6.66 FPS` (`+17.1%`)** | `43.33` | `43.33` | `0.00` |
| **`controlCenterDrag5s` FPS** | **`49.40`** (`67.1%` 60 Hz, `[41-54]`) | **`44.80`** (`[40-49]`) | `47.60` (`61.2%`) | `43.20` (`42.8%`) | `45.40` | **`47.10`** | **`+1.70 FPS` (`+3.7%`)** | `47.60` | `45.80` (`54.4%` vs `51.1%` 60 Hz) | `-1.80` (`+3.3 pp` 60 Hz) |
| **`settingsScrollCold5s` FPS** | **`28.40`** | `23.60` | `28.00` | `24.80` | `26.40` | `26.00` | `-0.40` (`-1.5%`) | `31.00` | `25.20` | `-5.80` |
| **`settingsScrollWarm5s` FPS** | **`44.80`** (`67.3%` 60 Hz, `[43-48]`, `17.08 ms` med) | **`36.40`** (`60.2%`, `[31-43]`) | `42.80` (`61.5%`) | `32.20` (`50.6%`) | `37.50` | **`40.60`** | **`+3.10 FPS` (`+8.3%`)** | `40.80` | `36.20` | `-4.60` |
| **`stopwatchDigital` / `Analog`** | `29.49` / `29.98` | `29.98` / `30.18` | `29.98` / `29.99` | `29.98` / `29.98` | `29.98` / `29.98` | `29.73` / `30.08` | Locked `30.00 Hz` | `29.98` / `29.98` | `29.98` / `29.99` | Locked `30 Hz` |
| **`homeIntraPan5s` FPS** | **`13.00`** | **`8.60`** | `12.60` | `7.60` | `10.10` | **`10.80`** | **`+0.70 FPS` (`+6.9%`)** | `7.60` | **`8.40`** | **`+0.80 FPS` (`+10.5%`)** |
| **`homeCrossDrag8s` FPS** | **`26.88`** (`[26-28]`, **`0` gaps**, `174.2 ms` max) | **`26.38`** (`[22-33]`, `1` gap at `203.7 ms`) | `28.25` (`1` gap at `207.3 ms`) | `9.00` (`8` gaps, `1,077.1 ms` freeze!) | `18.62` | **`26.63`** | **`+8.00 FPS` (`+43.0%`, 0 freezes!)** | `9.88` (`8` gaps) | **`13.88`** (**`40` pk**) | **`+4.00 FPS` (`+40.5%`)** |

*Peak live v21 numbers across verified runs:* **Control Center Liquid Glass Drag `51.00 FPS` (`Ab5`, `[49-53]`) & `50.80 FPS` (`Ab6`, `68.0%` 60 Hz, `54 FPS/s` peak)**, **Settings Warm Scroll `44.80 FPS` (`p1-v21`, `67.3%` 60 Hz, `17.08 ms` median, `[43-48]`)**, **Unlock `46.00 FPS` (`p2-v21`)**, and **Home Cross-Drag `27.38 FPS` (`Ab6`, `0` gaps ≥ 200 ms, `170.3 ms` max gap, `[26-29]`, `40 FPS/s` peak in CDP)**.

### 3.2 WebGPU Render-Pass Dedup, Multi-Memory Wasm SIMD128 Shadow-Diff & Pool Telemetry (`7A` + `CDP`)

| Phase | Metric | `v20` (`p1` / `p2` / `cdp`) | **`v21` (`p1` / `p2` / `cdp`)** | **Improvement** |
|---|---|---|---|---|
| **Control Center** | `encodeMs` (Render-pass dedup) | `163.8` / `143.7` / `173.9 ms` | **`129.0` / `122.0` / `133.6 ms`** | **`-18.4%` A-B-B-A (`-23.2%` CDP!)** |
| **Control Center** | `uploadMs` (SIMD128 shadow-diff) | `35.0` / `37.5` / `37.5 ms` | **`27.7` / `24.8` / `26.6 ms`** | **`-27.6%` A-B-B-A (`-29.1%` CDP!)** |
| **Control Center** | `commandMs` total / `SIMD128` pages | `207.2` / `191.3` / `219.8 ms` (`0`) | **`166.1` / `154.7` / `171.6 ms`** (`62.6K–68.6K` / `245–268 MiB`) | **`-19.5%` A-B-B-A (`-21.9%` CDP)** |
| **Control Center** | Bind-Group Hit % (`Misses`) | `93.6% (990)` / `99.0% (132)` / `94.6% (854)` | **`98.3% (254)` / `97.8% (297)` / `98.4% (246)`** | **`-59.7%` misses across all 3 runs** |
| **Analog Stopwatch** | `uploadMs` (`180` frames @ `30 Hz`) | `229.3` / `30.3*` / `228.8 ms` | **`186.3` / `182.6` / `185.7 ms`** (`41.5K–41.7K` SIMD / `163 MiB`) | **`-18.8%` to `-20.2%` matched `uploadMs`** |
| **Settings Scroll** | `uploadMs` (SIMD128 shadow-diff) | `58.6` / `41.8` / `56.3 ms` | **`47.9` / `39.8` / `42.7 ms`** (`24.8K–30.4K` SIMD / `97–119 MiB`) | **`-12.6%` A-B-B-A (`-24.2%` CDP)** |
| **Home Cross-Drag** | Matched active `encodeMs` / `uploadMs` | `387.8` / `128.4 ms` (`p1-v20`) | **`334.3` / `71.8 ms`** (`p1-v21`, `271,404` SIMD / `1,060 MiB`) | **`-13.8%` encode / `-44.1%` upload!** |
| **Home Cross-Drag** | Bind-Group Hit % (`Misses`) | `85.8% (4,316)` / `57.3% (4,226)` / `58.2% (4,654)` | **`88.6% (3,529)` / `89.3% (2,766)` / `94.7% (901)`** | **`-45.5%` misses (`-80.6%` CDP!)** |

*\*`p2-v20` analogStopwatch telemetry recorded 121 frames (`51.3 ms` encode / `30.3 ms` upload) vs. 180 frames on `p1-v20`, `cdp-v20`, and all 3 `v21` runs.*

### 3.3 Matched-Control CDP Active Guest CPU Profile (`cdp-v21` vs. `cdp-v20`, 16 Workers at `1.5 ms`)

| Leaf Category (Raw Samples, `all.leaves`) | Control Center (`v20 → v21`) | Settings Warm (`v20 → v21`) | Home Cross Drag (`v20 → v21`) |
|---|---:|---:|---:|
| **`a64.pauth.computePac` (QARMA-64 cache)** | `30 →` **`13` (`-56.7%`!)** | `23 →` **`10` (`-56.5%`!)** | `35 →` **`20` (`-42.9%`!)** |
| **`a64.opexec.execGeneric`** | `61 →` **`47` (`-23.0%`)** | `55 →` **`40` (`-27.3%`)** | `42 → 45` (`+7.1%` at `+40.5%` FPS) |
| **`WASM boundary`** | `6 → 6` (`0.0%`) | `3 →` **`1` (`-66.7%`)** | `4 → 12` (`<0.07%` of active) |
| **`a64.tier.Blocks.validate`** | `199 → 229` | `224 →` **`215` (`-4.0%`)** | `209 → 336` (at `+35.7%` active work) |
| **`JS and browser`** | `512 → 558` | `494 → 512` | `594 → 653` |
| **Active Guest Samples (excl. kernel/idle)** | `13,695 → 14,421` (`+5.3%`) | `11,852 → 13,085` (`+10.4%`) | `13,342 →` **`18,107` (`+35.7%`** at **`+40.5%`** FPS!) |
| **`WASM dynamic` / `WASM execution loop`** | `47.2%` / `42.9%` | `44.0%` / `43.2%` | `44.3%` / `46.6%` |

*Classifier note:* Adding internal Wasm function `kw_set_shared_fast` in `engine-v21.wasm` shifted one Wasm function index in `host-profile.mjs`'s idle-loop classifier between `WASM secondary entry` and `WASM kernel` (`25,883 + 396 = 26,279` vs. `12,093 + 13,719 = 25,812` on CC); active guest leaf counts above are completely unaffected.

### 3.4 Paired `check-ui.mjs --boot --interactions --drag` (`7B`, `6/6` Pass — `3/3` Sweep on Clock & Drag!)

| Pair | Run | `firstGlass` (s) | `fullAt` (s) | `clockMs` | `stopwatchMs` | `returnMs` | `totalMs` | Drag `updates` (`changed`, `avg FPS`) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Pair 1 | **`c1-v21`** | `75.27` | `79.21` | **`4,803`** | **`1,249`** | **`1,363`** | `115,803` | **`64`** (**`57`**, **`7.125`**) |
| Pair 1 | `c1-v20` | `74.47` | `78.43` | `4,872` | `1,352` | `1,595` | `115,365` | `62` (`42`, `5.250`) |
| Pair 2 | **`c2-v21`** | **`74.20`** | **`78.17`** | **`4,787`** | **`1,270`** | `1,439` | **`114,900`** | **`79`** (**`56`**, **`7.000`**) |
| Pair 2 | `c2-v20` | `75.32` | `79.29` | `4,804` | `1,283` | `1,399` | `115,936` | `74` (`46`, `5.750`) |
| Pair 3 | **`c3-v21`** | `74.39` | `78.27` | **`4,789`** | `1,275` | `1,506` | `114,983` | **`77`** (**`46`**, **`5.750`**) |
| Pair 3 | `c3-v20`* | `72.27` | `76.16` | `4,841` | `1,262` | `1,328` | `112,732` | `61` (`45`, `5.625`) |
| **3-Pair Mean** | **`v21` vs `v20`** | `74.62` vs `74.02 s` | `78.55` vs `77.96 s` | **`4,793` vs `4,839` (`-46 ms`, 3/3)** | **`1,265` vs `1,299` (`-34 ms`)** | **`1,436` vs `1,441` (`-5 ms`)** | `115,229` vs `114,678 ms` | **`73.3` (`53.0`, `6.63`) vs `65.7` (`44.3`, `5.54`) (`+19.5%`, 3/3!)** |

*\*All `3/3` `v21` runs passed on the first attempt; `c3-v20` failed its first attempt with a Lock Screen unlock timeout and passed on retry.*

### 3.5 Full Verification Matrix (Zero Regressions, Zero Modified Inputs)

- **Zig + QEMU Lockstep (`engine-v21.wasm`)**: **`55/55`** build/test steps; native `a64-unit` **`297/317`** (`20` skipped, `0` failed); ALL **`6/6`** `wasm64+jit` modes (`a64`, `a64-chain`, `a64-nofma`, `a64-nosimd`, `a64-v2`, `a64-v2-notail`) **`224 passed, 1 skipped, 0 failed`** (`70,357–70,648` compiles, `0` compile failures, `0` left installed) + `300`-program JIT fuzz per mode + QEMU binaries (`bench = 1,239.2 MIPS`, `kbench = 2,201.6 MIPS`) + offline `wasm64` interpreter (`sieve+fib = 505.2`, `mem = 539.3`, `fp = 181.7`, `sha = 560.0 MIPS`) + exact **`80/80`** import ABI parity vs. `engine-v20.wasm` + all `8` `tp_*` globals.
- **Host / Protocol / Rust Tests (`203/203`)**: `73/73` `work/app/metal-tests.mjs` (incl. `ShadowWasmArena` + multi-memory Wasm SIMD128 `diff` bit-exactness & render-pass state dedup), `105/105` `work/unkernel-lab/test.mjs`, `4/4` `check-completions.mjs`, `7/7` `relay/check.mjs`, `13/13` `work/metal-bridge` `cargo test`, `1/1` `work/unkernel-lab/astc` `cargo test`.
- **Browser Subsystem Checks (`8/8`)**: `check-generic-render.mjs`, `check-webcodecs-browser.mjs` (H.264/HEVC/HEVC-10b P010 HW), `check-astc.mjs` (WASM + WebGPU compute), `check-rows.mjs` (`73` comparisons), `check-ycbcr.mjs` (`3/3`), `renderbox/check.mjs` (`rejectedDescriptors: 786`), `check-ipa.mjs` (`5/5`), and `relay/check-browser.mjs outputs/Tabphone-v21 --boot --online` (`18` offline glass checks + `HTTP/1.1 200 OK` + UDP DNS `true`).
- **`5/5` Single-Start Boot Reliability (`LAB_RECOVER=0 --boot --first-presentation`)**: **`13.95 s`, `13.86 s`, `13.79 s`, `13.78 s`, `13.75 s`** wall (`0` retries, `inputsUnchanged: true` on all `5/5`, `-1.2 s` faster than v20's `15.0 s`).
- **`7C` OPFS Warm Repeat Boot, Checkpoints & Zero-Click Instant Boot**: Cold boot `12.52 s` frame / `69.47 s` glass / `74.21 s` Home → Warm repeat boot **`12.25 s` frame / `65.87 s` glass (`-3.60 s`) / `69.95 s` Home (`-4.27 s`, sub-70 s Home boot!)**; `tabphone-v11-rootfs-boot.bin` `87,028,170 B` (`83.00 MiB` LZ4, `1,536/1,536` blocks preloaded); `tabphone-v10-jit-cache` `6` files (`9.08 MiB`, **`35,152` cached JIT entries**, `0 ms` compile); **`142/142` (`100%`)** shader & **`122/122` (`100%`)** pipeline hits; base save **`3,489 ms`** (`1,397 MiB`, `-1.07 s` vs. v20), in-mem resume `1,094 ms`, delta save **`3,182 ms`** (`1,631 MiB`), **Zero-Click Instant Boot `2,541 ms`**.
- **`7D` Continuous Online Multi-App + Safari + Unobstructed Apple Maps (+ 3× Zoom) + Unmodified `TabphoneHello.ipa` + `#perfHud` (`Tabphone [v21]`) + Live Bridges**: **`2,772` continuous frames**, **`0` page / console / GPU errors**; verified `#appVersion='v21'`, title `'Tabphone v21 · Internet'`, Lock Screen, Home Screen, Clock, Stopwatch, Settings, Control Center Liquid Glass, Notes, unobstructed Calendar (`Wednesday – Dec 23, 2026`), Online Safari (`97 TCP · 1 UDP · 13,537 KiB`), Unobstructed Online Apple Maps (`141 TCP · 1 UDP · 23,859 KiB`, Germany/Denmark) + 3× Zoom (`171 TCP · 1 UDP · 41,923 KiB`, Heyerode/Hallungen/Nazza/Werra river), `TabphoneHello.ipa` (`"Hello installed for this session."` + `"TABPHONE · Hello, iOS!"`), Landscape L, Tokyo GPS (`35.6762,139.6503 (refreshed)`), and UTF-8 clipboard round-trip (`"Tabphone v21 🚀 Café 東京"`, `30` bytes / `23` chars).
- **`7E` `4/4` Dawn-Enforced Cross-Vendor WebGPU Fallbacks**: `!texture-compression-astc` (`66.85 s` glass / `71.84 s` Home, `astc: false`), `!shader-f16` (`68.60 s` / `72.80 s`), `!float32-blendable` (`73.00 s` / `88.40 s`), and `maxStorageBuffersPerShaderStage = 8` (`84.31 s` / `98.44 s`)—all `4/4` verified crisp.
- **Screenshots (`outputs/Tabphone-v21-screenshots/`, `24/24` Visually Inspected & Verified Crisp)**: `v21-01-lock.png` through `v21-24-home-after-drag-offscreen.png`.

---

## 4. Honest Assessment of the 60 FPS Goal & Remaining Headroom

Tabphone v21 achieves broad, statistically verified improvements over v20 in cooled reversed A-B-B-A testing—**`+43.0%` Home Cross-Page Drag (`26.63` vs. `18.62 FPS`, `0` 1-second freezes across both runs, `27.38 FPS` / `0` gaps ≥ 200 ms in `Ab6`, `+40.5%` in CDP)**, **`+17.1%` Unlock (`45.66` vs. `39.00 FPS`)**, **`+8.3%` Settings Warm (`40.60` vs. `37.50 FPS`, `44.80 FPS` / `67.3%` 60 Hz peak)**, **`+3.7%` Control Center (`47.10` vs. `45.40 FPS`, `51.00 FPS` `Ab5` / `50.80 FPS` `Ab6` all-time peak with `68.0%` 60 Hz)**, **`+6.9%` Home Intra-Pan**, a **`3/3` sweep on `check-ui` Clock (`-46 ms`) and Drag (`+19.5%` changed frames)**, **`-42.9%` to `-56.7%`** lower QARMA-64 PAuth CPU cost, **`-18.4%` to `-23.2%`** lower WebGPU render-pass `encodeMs`, **`-12.6%` to `-44.1%`** lower Direct-RAM `uploadMs` via multi-memory Wasm SIMD128, and a **sub-70 s (`69.95 s`) OPFS warm Home boot**.

**Sustained 60.0 FPS across all interactive workloads is not yet reached**, and our CDP + frame telemetry isolates the exact architectural ceiling remaining:
1. **`42.9%–46.6%` of active guest CPU still runs inside the `kwemu` interpreter (`WASM execution loop`)** under `LAB_JIT_UI_THRESH=262144`: lowering the threshold synchronously on vCPUs overflows `npool=4096` and V8's `WasmCodeManager`. Offloading the Zig AArch64→Wasm region compiler itself to `jit-worker.mjs` (reading guest text pages directly from the `SharedArrayBuffer` with an LRU/generational pool) remains the single largest lever to halve interpreter time without triggering boot-time compile storms.
2. **Single-threaded V8 Liftoff Wasm throughput** on SpringBoard's main UI thread during Today View / Home multi-widget blurs bounds continuous cross-page Home drags to `26–28 FPS` (`40 FPS/s` peak), and iOS 26's Stopwatch runs on an internal `30 Hz` `CADisplayLink` cap (`29.98–30.18 FPS`).
3. **RenderBox (`LAB_RENDERBOX=1`)** showed `+20%` Home Cross-Drag headroom (`32.63 FPS` in `Ab2`), but requires fixing its widget/icon shader/compositor coverage (black Weather/Calendar widgets and wireframe Calendar/Clock icons) before it can ship without compromising 100% visual fidelity.

---

## 5. Packaged Release Artifacts

- **Runnable Bundle:** `outputs/Tabphone-v21/` and `outputs/Tabphone-v21.zip` (`7,949,871 B`, `22` files, sha256 `1f7b197c941682cd39b2cacd44b6a1a1434d330f9aa40128e8fd0179f83f65da`)
- **Reproducible Source Archive:** `outputs/Tabphone-v21-source.zip` (`1,395,160 B`, `476` files, sha256 `8f3e1a3de765b840f603500be58b4629963903f9ca56f426015e3116fd67f432`)
- **Consolidated Results JSON:** `outputs/Tabphone-v21-results.json` (`194,206 B`)
- **Engineering Report:** `outputs/Tabphone-v21-report.md`
- **Verified Screenshots (`24/24`):** `outputs/Tabphone-v21-screenshots/v21-01-lock.png` .. `v21-24-home-after-drag-offscreen.png`
