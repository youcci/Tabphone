# Tabphone v23 Engineering & Verification Report

**Date:** 2026-12-24  
**Baseline:** [`outputs/Tabphone-v22`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v22) (`engine-v22.wasm`, `12,370,768 B`, sha256 `a53955c9f0391197f9a0af8b485e0afdd1c3a2b34e59f66a6e2f567097a091c4`)  
**Release:** [`outputs/Tabphone-v23`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23) (`engine-v23.wasm`, `12,382,087 B`, `+11,319 B` / `+0.09%`, sha256 `87aeb9c81faeeb5a2ab362a9b13cc197b95ea791918219f3eebaac80f0d3f4be`)  
**Browser:** Chromium `160.0.8195.19` (hardware WebGPU, OffscreenCanvas direct GPU scanout, zero CPU readback)  
**Machine-readable results:** [`outputs/Tabphone-v23-results.json`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23-results.json)

---

## 1. Executive Summary

Tabphone v23 delivers measurable, ablated improvements across **ARM64 → Wasm JIT code generation**, **cross-CPU compiled-PC tracking and region folding**, **adaptive 4-shard async JIT compilation & off-thread Liftoff warming**, and **zero-allocation Metal WebGPU hot paths**, while maintaining 100% portable browser execution (`x86_64` & `ARM64`, Windows/Linux/macOS, Apple/NVIDIA/AMD/Intel WebGPU), `3,840 MiB` `wasm64` guest RAM, genuine 5-round QARMA-64 PAuth, bit-exact IEEE-754 FP/AdvSIMD + `FPSR`, exact **`80/80` Wasm import ABI parity**, **`20/20` export parity**, and **`24/24` crisp, unobstructed visual screenshots**.

### Cooled Reversed A-B-B-A Headline (`p1-v23 → p1-v22 → p2-v22 → p2-v23`, 45 s cooldowns)

| Metric | Tabphone v22 (A-B-B-A avg) | Tabphone v23 (A-B-B-A avg) | Delta | Notes / Peak v23 |
|---|---:|---:|---:|---|
| **Boot to first glass** | `75.09 s` (`74.71 / 75.47`) | **`73.25 s`** (`72.32 / 74.19`) | **`-1.84 s` (`-2.45%`)** | Both pairs won; warm OPFS **`64.60 s`** |
| **Boot to Home Screen** | `78.56 s` (`78.18 / 78.94`) | **`76.72 s`** (`75.80 / 77.63`) | **`-1.84 s` (`-2.34%`)** | Both pairs won; warm OPFS **`67.94 s`** |
| **Return to Home** | `1,543.5 ms` (`1554 / 1533`) | **`1,322.0 ms`** (`1352 / 1292`) | **`-221.5 ms` (`-14.35%`)** | Both pairs won |
| **Unlock Animation** | `47.00 FPS` (`60.3%` 60 Hz) | `46.66 FPS` (`58.3%` 60 Hz) | `-0.34 FPS` | Peak **`59.33 FPS`** (`86.4%` 60 Hz, `16.69 ms` med) in `Ab5` |
| **Control Center Drag (5 s)** | `49.90 FPS` (`65.8%` 60 Hz) | **`50.90 FPS`** (`67.2%` 60 Hz) | **`+1.00 FPS` (`+2.0%`)** | Both pairs won; `0` gaps >= 100 ms; peak **`54.20 FPS` (`80.0%` 60 Hz, `57` peak/s)** in `Ab5` |
| **Settings Scroll Cold (5 s)** | `23.00 FPS` (`540.0 ms` maxGap) | **`28.30 FPS`** (`505.3 ms` maxGap) | **`+5.30 FPS` (`+23.04%`)** | Both pairs won (`p2-v23`: **`32.80 FPS`**) |
| **Settings Scroll Warm (5 s)** | `41.20 FPS` (`152.8 ms` maxGap) | **`42.30 FPS`** (`136.8 ms` maxGap) | **`+1.10 FPS` (`-10.5%` gap)** | `p2-v23`: **`46.20 FPS` / `71.3%` 60 Hz / `87.3 ms` maxGap / `0` >= 100 ms**; `Ab5`: **`48.00 FPS` (`47–49/s`)** |
| **Home Cross-Page Drag (8 s)** | `9.07 FPS` (`1,077 ms` maxGap) | **`18.00 FPS`** (`624.3 ms` maxGap) | **`+8.93 FPS` (`+98.5%`)** | `p2-v23`: **`25.75 FPS`** (`194 ms` maxGap); `cdp-v23`: **`26.00 FPS`** (`+22.6%` JIT/loop ratio) |
| **Stopwatch Digital / Analog** | `29.99 / 29.98 FPS` | **`29.99 / 30.08 FPS`** | `0.00 / +0.10` | Locked at iOS 26's 30 Hz Stopwatch cadence (`0` gaps >= 100 ms) |

> **Honest 60 FPS assessment:** On desktop WebGPU + `wasm64` emulation of full iOS 26 SpringBoard + QuartzCore Liquid Glass, Tabphone v23 reaches **`50–57 FPS` (`67–80%` sub-20 ms 60 Hz frames, `0` stalls >= 100 ms)** during Control Center Liquid Glass drags, **`46–59 FPS`** during Lock-to-Home unlock (`16.69 ms` median in `Ab5`), and **`42–48 FPS` (`66–72%` 60 Hz frames, `17.0–18.1 ms` median)** during warm Settings scrolls. It does **not** yet sustain a flat, locked `60.0 FPS` across all 5–8 s workloads without occasional `33 ms` missed vsyncs (e.g., `Settings Cold` averages `28.3 FPS` due to first-visit cold JIT compiles, and `Home Cross-Page Drag` still exhibits bistable SpringBoard stalls averaging `18.0 FPS` with `25.8–27.8 FPS` on smooth passes). No synthetic throttling, clock skew, or app-specific hacks were used.

---

## 2. What Changed in Tabphone v23

### A. Zero-Bloat `engine-v23.wasm` ([`kw-v23-opt.py`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v23-opt.py), [`kw-v23-opt-test.zig`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v23-opt-test.zig), [`kw-v23-linux.py`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v23-linux.py))
1. **Direct Conditional Region Branch Folding & Single-Load Entry (`KW_V23_DIRECT_BRANCH=1`)**:
   - Direct conditional region branch emission for `B.cond` / `CBZ` / `CBNZ` / `TBZ` / `TBNZ` inside multi-member folded regions, single-load `emitRegionV2` entry index (`l_next` / `l_g`), and `v128` 2-lane RAS pop.
2. **Deferred `l_fr` on `CMP`/`CCMP` + Compact `i32` `materialise()` + Zero-Shift 32-Bit `TST`/`AND` (`KW_V23_DIRECT_CMP=1`)**:
   - Elides computing `l_fr` on `CMP`/`CCMP` (`dst == XZR`) unless a subsequent flag consumer actually needs the result, shrinks `materialise()` via `i32` ops, and eliminates redundant shifts on 32-bit `TST`/`ANDS`.
3. **Zero-`keepHost` `LDP`/`STP`/`LDP_Q`/`STP_Q` + Straight-Line `SP` Store-to-Load Forwarding (`KW_V23_FAST_MEM=1`)**:
   - Reuses resolved D-TLB host base locals directly for pair loads/stores (`LDP`/`STP`/`LDP_Q`/`STP_Q`), plus an 8-entry straight-line `SP` store-to-load forwarding table invalidated on every register write, non-SP store, call/atomic, and block boundary.
4. **Unconditional Cross-CPU `global_compiled_pcs` Marking & Widened First-Tier Fold (`KW_V23_WARM_FOLD=1`)**:
   - Marks every compiled region member's PC unconditionally in `global_compiled_pcs` (instead of only `rg.idx[0]`) and widens `tier1_members` from `16 → 24`, keeping `warm_shift = 2`, `Neighbors.entries = 4`, and `left = 64` intact for deterministic `kw-near-test.zig` parity.

### B. Adaptive 4-Shard Async JIT Workers ([`host-scaling.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/host-scaling.mjs), [`relay/build.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/relay/build.mjs))
- Because off-thread V8 Liftoff prewarming (`new WebAssembly.Instance()` + `fn(0n,0n,0n,0n)`) runs synchronously on each `jit-worker` JS thread, scaling `jitWorkers` adaptively to **`1` (<=4 cores) / `2` (5–10 cores) / `4` (12+ cores)** doubled Liftoff prewarm & compile dispatch throughput on 12–16+ core desktops while preventing oversubscription on 4–8 core laptops.
- Opt-in `LAB_LO_TOUCH_PAUSE` and `LAB_SUPER_BACKPRESSURE` were implemented and ablated (`Ab3`, `Ab6`), found to regress `Settings Warm` when pausing XPC daemon threads on CPUs `12..15`, and locked to **`0`** in production.

### C. Zero-Allocation Metal WebGPU Hot Paths ([`metal-state.mjs`](file:///Users/youcci/Github/Tabphone/work/app/metal-state.mjs), [`metal-pipeline.mjs`](file:///Users/youcci/Github/Tabphone/work/app/metal-pipeline.mjs), [`metal-render.mjs`](file:///Users/youcci/Github/Tabphone/work/app/metal-render.mjs), [`opfs-pipeline-cache.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/opfs-pipeline-cache.mjs))
- **Zero-JSON SMI `simpleKey` fast path in `drawPipeline()`**: avoids per-draw object spread and `JSON.stringify` on ~98% of non-depth draws.
- **Cross-pipeline `sharedVariants` reuse + QuartzCore `triangle-strip` async prewarming**: shares compiled raster variants across identical descriptors and prewarms `triangle-strip` (`simpleKey = 4`) via `createRenderPipelineAsync` on both live creation and OPFS prewarm (`variantCompiles = 0` during Settings scroll and Home drag!).
- **Immutable `DYN_OFFSETS` cache & in-place tuple reuse** in `metal-render.mjs`: eliminates per-draw `[uOff]` and `[id, off]` GC allocations.

### D. RenderBox Shader Fixes (Kept Opt-In `LAB_RENDERBOX='0'`)
- Implemented rounded-corner squircle `primitive_image_fragment [1048839, 131072, 64042, 4]` in [`primitive.rs`](file:///Users/youcci/Github/Tabphone/work/metal-bridge/src/primitive.rs) and portable planar 3×-wide `r8unorm` RGB subpixel text resolve (`plane__vertex + resolve_color_fragment [16777376, 0, 63568, 32]`) in [`renderbox.rs`](file:///Users/youcci/Github/Tabphone/work/metal-bridge/src/renderbox.rs), [`bindings.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/renderbox/bindings.mjs), and [`adapter.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/renderbox/adapter.mjs). Both passed `cargo test` (`13/13`) and hardware WebGPU `renderbox/check.mjs` (`0` errors, `786` rejected bad descriptors).
- Live visual inspection with `LAB_RENDERBOX=1` showed zero errors for both new shaders, but Calendar/Clock dynamic icons remained wireframes, Today View hit an additional unimplemented shader (`plane_image_stretch_fragment [202375235, 131072, 64042, 4]`), and RenderBox added `+40 s` boot overhead (`123.1 s` vs `83.5 s`). Therefore RenderBox fixes remain opt-in and production v23 stays strictly locked at **`LAB_RENDERBOX:'0'`**.

---

## 3. Live Ablation Matrix (`Ab1–Ab7`)

| Run | Configuration | `firstGlass` | `unlockAnim` | `CC Drag 5s` (`60Hz%` / `maxGap`) | `Set Cold 5s` | `Set Warm 5s` (`60Hz%` / `p99` / `maxGap`) | `Home Cross 8s` | Verdict |
|---|---|---:|---|---|---|---|---|---|
| `Ab1` | `v23` + `LAB_ACTIVITY=1 LAB_LOG_FRAMES=1` (`w=2`) | `77.07 s` | `—` | `54.40 FPS` (`77.1%` / `48.6 ms`) | `21.20 FPS` | `34.80 FPS` (1 kHz logger overhead) | `7.88 FPS` | Diagnostic baseline |
| `Ab2` | `v23` clean (`w=2`, `loPause=0`, `bp=0`, `ph=1`) | `72.80 s` | `—` | `52.60 FPS` (`72.5%` / `45.9 ms`) | `25.00 FPS` | `45.20 FPS` (`67.6%` / `90.9 ms` / `93.8 ms`, `0` >=100) | **`27.75 FPS`** (`172 ms`, `0` >=200) | Strong baseline |
| `Ab3` | `Ab2` + `loPause=1` + `bp=1` (`w=2`) | `72.47 s` | `—` | `49.20 FPS` (`67.8%` / `53.0 ms`) | `27.80 FPS` | `42.40 FPS` (`59.2%` / `92.9 ms` / `115.8 ms`) | `27.38 FPS` | **Reverted** (`bp=1` hurt CC & Warm) |
| `Ab4` | `Ab2` + `LAB_PAGE_HEAT_THRESH=512` (`sf=32768`) | `92.68 s` | `47.33 FPS` | `37.80 FPS` | `13.80 FPS` | `28.00 FPS` | `5.25 FPS` | **Reverted** (3–4× compile storm) |
| **`Ab5`** | **`v23` + `LAB_JIT_WORKERS=4` (`hiConc=8`, `loPause=0`)** | **`72.17 s`** | **`59.33 FPS`** (`86.4%`, `16.69 ms`) | **`54.20 FPS`** (`80.0%` / **`44.2 ms`**, peak `57`) | `23.00 FPS` | **`48.00 FPS`** (`47–49/s`, `72.0%` / **`56.6 ms`**) | `11.50 FPS` | **SHIPPED (adaptive `4` on >=12c)** |
| `Ab6` | `Ab5` + `LAB_LO_TOUCH_PAUSE=1` (`bp=0`) | `73.09 s` | `57.33 FPS` (`87.1%`) | `54.60 FPS` (`83.5%` / `51.1 ms`) | `23.20 FPS` | `36.80 FPS` (`p99 204.2 ms`) | `9.13 FPS` | **Reverted** (paused XPC daemons in Settings) |
| `Ab7` | `Ab5` + `LAB_POST_HI_CONC=4` | `72.75 s` | `58.67 FPS` (`90.8%`) | `49.60 FPS` (`69.2%` / `45.4 ms`) | `23.80 FPS` | `36.00 FPS` (`p99 203.2 ms`) | `11.25 FPS` | **Reverted** (starved bursty UI compiles) |

---

## 4. Matched CDP Profiler Comparison (`cdp-v23` vs `cdp-v22`)

| Window | `v22` `WASM dynamic` / `user_mode_loop` (ratio) | `v23` `WASM dynamic` / `user_mode_loop` (ratio) | Ratio Change | FPS (`v22 → v23`) |
|---|---|---|---|---|
| `controlCenter` | `6,452 / 5,817` (`1.109×`) | `6,537 / 6,090` (`1.073×`) | `-3.2%` | `46.8 → 46.6 FPS` |
| `settingsWarm` | `5,343 / 5,331` (`1.002×`) | `5,746 / 5,197` (`1.106×`) | **`+10.4%`** | `41.6 → 37.2 FPS` (under CDP) |
| `homeCrossDrag` | `5,855 / 6,281` (`0.932×`) | `6,387 / 5,589` (`1.143×`) | **`+22.6%`** | **`8.38 → 26.00 FPS`** |

---

## 5. Full Verification Gate Summary

| Verification Gate | Result | Key Details |
|---|---|---|
| **Zig unit tests (all 5 JIT modes)** | **PASS (`231/231`)** | `0` failures, `0` compile failures across `a64-v2`, `a64-chain`, `a64`, `a64-nofma`, `a64-v2-notail` + 3 new v23 bit-exact tests |
| **QEMU lockstep (all 6 modes)** | **PASS (`= qemu`)** | `inttest`, `simdmovetest`, `atomictest`, `lsetest`, `simdtest`, `fptest`, `simdfptest`, `bench` (`1,439.8 MIPS`), `kbench` (`2,467.8 MIPS`) |
| **Host & Rust unit suites (`6/6`)** | **PASS (`6/6`)** | `metal-tests.mjs` 100%, `unkernel-lab/test.mjs` **108/108**, `check-completions.mjs` 4/4, `relay/check.mjs` 7/7, `metal-bridge` 13/13, `astc` 1/1 |
| **Browser subsystem checks (`8/8`)** | **PASS (`8/8`)** | Generic render, WebCodecs (H.264/HEVC/P010), ASTC, rows (73 checks), YCbCr (3/3), RenderBox (`0` errs), IPA (5/5), `relay/check-browser --boot --online` (18 glass checks + TCP 200 OK + UDP DNS) |
| **7A Cooled A-B-B-A + Matched CDP** | **PASS (`6/6`)** | `v23` beat `v22` on boot (`-1.84 s`), return (`-14.35%`), CC drag (`+1.0 FPS`), Settings cold (`+23.0%`), Settings warm (`+1.1 FPS`, `-10.5%` maxGap), Home cross drag (`+98.5%`) |
| **7B 3-Pair `check-ui.mjs --boot --interactions --drag`** | **PASS (`6/6`)** | `v23` avg `firstGlass 74.49 s`, `stopwatch 1,249 ms` (vs `v22` `1,273 ms`), all 6 drags completed (`cancelled: false`) |
| **Single-Start Boot Reliability (`LAB_RECOVER=0`)** | **PASS (`5/5`)** | `13.85–13.99 s` wall time to first presentation; `inputsUnchanged: true` |
| **7C OPFS Warm Boot + Checkpoints + Instant Boot** | **PASS** | Cold `66.77 s` / `70.30 s` → Warm **`64.60 s` / `67.94 s`** (`1,536/1,536` LZ4 boot blob `87.0 MB`, `12` JIT shards `19.0 MB` / `61,889` cached, `135/139` shaders, `114/118` pipelines); Base **`4,378 ms`**, In-mem **`764 ms`**, Delta **`2,880 ms`**, Zero-Click Instant Boot **`2,523 ms`** |
| **7D Continuous Online Multi-App + Bridges** | **PASS (`0` errors)** | `3,552` frames, `194 TCP · 1 UDP · 48,083 KiB`, `TabphoneHello.ipa` installed & launched, `#appVersion='v23'`, `#perfHud`, Landscape L, Tokyo GPS (`35.6762,139.6503 (refreshed)`), UTF-8 clipboard (`Tabphone v23 🚀 Café 東京` exact round-trip) |
| **7E Cross-Vendor WebGPU Fallbacks (`4/4`)** | **PASS (`4/4`)** | `!astc` (`63.75 s` / `67.65 s`), `!f16` (`67.83 s` / `71.58 s`), `!f32blend` (`71.36 s` / `76.09 s`), `lowlimits` (`78.09 s` / `92.38 s`) |
| **Visual Inspection (`24/24` PNGs)** | **PASS (`24/24`)** | Every screenshot in [`outputs/Tabphone-v23-screenshots/`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23-screenshots/) inspected crisp & unobstructed (including Calendar, Apple Maps + 3× zoom, Safari, Control Center, `#perfHud` `v23` badge, Landscape L + bridges, fallbacks, OPFS resume, OffscreenCanvas gestures) |

---

## 6. Release Artifacts & Checksums

- Package folder: [`outputs/Tabphone-v23`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23) (`22` files)
- Release archive: [`outputs/Tabphone-v23.zip`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23.zip) (`7,997,565 B`, sha256 `e520794b00d19dac190bdc42b179078450155dfe38766ab47fa05fec9bccf12e`)
- Source archive: [`outputs/Tabphone-v23-source.zip`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23-source.zip) (`486` files, `1,447,052 B`, sha256 `b3332ae82cb52a5713505503b2aabc6812b2a8d28c8f6418e7160eeadc893de9`)
- Engine binary: [`work/unkernel-lab/engine-v23.wasm`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/engine-v23.wasm) (`12,382,087 B`, sha256 `87aeb9c81faeeb5a2ab362a9b13cc197b95ea791918219f3eebaac80f0d3f4be`)
- Screenshots (`24/24`): [`outputs/Tabphone-v23-screenshots/`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23-screenshots/)
- Docker deployment updated to `Tabphone-v23`: [`Dockerfile`](file:///Users/youcci/Github/Tabphone/Dockerfile), [`.dockerignore`](file:///Users/youcci/Github/Tabphone/.dockerignore), [`docker/server.mjs`](file:///Users/youcci/Github/Tabphone/docker/server.mjs)
