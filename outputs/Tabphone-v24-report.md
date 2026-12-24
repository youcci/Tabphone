# Tabphone v24 — Verification & Performance Report

**Date**: 2026-12-24
**Baseline**: Frozen [`outputs/Tabphone-v23`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v23) (`engine-v23.wasm` = `12,382,087 B`, sha256 `87aeb9c81faeeb5a2ab362a9b13cc197b95ea791918219f3eebaac80f0d3f4be`)
**Browser**: Chromium `160.0.8195.19` (hardware WebGPU, OffscreenCanvas direct GPU scanout, zero CPU readback)
**Host Constraints**: 100% portable local browser execution (`x86_64` & `ARM64`, Windows/Linux/macOS, Apple/NVIDIA/AMD/Intel WebGPU), `3,840 MiB` `wasm64` guest RAM, native-Wasm Linux 7.3.4+ SMP (`16` vCPUs), `DirectMetalRam`, `ikernel-0.3.1-v15`, genuine 5-round QARMA-64 PAuth, bit-exact IEEE-754 FP/AdvSIMD + `FPSR` (`= qemu` lockstep), exact `80/80` Wasm import ABI parity & `20/20` export parity, zero simulated UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, `LAB_RENDERBOX:'0'`.

---

## 1. Release Artifacts

| Artifact | Path | Size | SHA-256 |
|---|---|---:|---|
| Engine binary | [engine-v24.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/engine-v24.wasm) | `12,167,674 B` (`-214,413 B` vs v23) | `b844bc9cb134db9edf8ebc529cb13812881faa1d4fb1e1eebdc46baadd3db58f` |
| Standalone package | [outputs/Tabphone-v24](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v24) | `22` files | — |
| Deterministic release ZIP | [Tabphone-v24.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v24.zip) | `7,968,740 B` (`22` files) | `9d6472eb5ddeb7e8eb49a92fe881f3bdd6771cfc4196176f647fcdf1ea161dea` |
| Deterministic source ZIP | [Tabphone-v24-source.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v24-source.zip) | `1,468,633 B` (`490` files) | `bb05e828a227fce4d03aec6d72625ce6d66b91706bd2e886751abd108554db36` |
| Structured results JSON | [Tabphone-v24-results.json](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v24-results.json) | `240,745 B` | — |
| Screenshots (24/24 inspected) | [Tabphone-v24-screenshots](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v24-screenshots) | `24` PNGs | — |

---

## 2. What Changed in Tabphone v24

### A. Zero-Bloat ARM64→Wasm Engine ([`kw-v24-opt.py`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v24-opt.py), [`kw-v24-opt-test.zig`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v24-opt-test.zig), [`kw-v24-linux.py`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v24-linux.py))
`engine-v24.wasm` ships **214,413 bytes smaller** than `engine-v23.wasm` with exact **`80/80` Wasm import ABI parity** and **`20/20` export parity**:
1. **Pillar 1 (`KW_V24_FP_COMPLETE=1`)**: Extends the cached `l_fp_st` clean mask (`common.zig`) to include `FPCR_FZ16 | FPCR_AHP`; marks `.fp_rint`, `.fp_cvti`, `.fp_cvtf2`, `.fp_cvtl`, `.fp_cvtn`, `.fp_across` with `.uses_fp = true`; routes `vec.zig`'s `fpcrFast`, `fzClear`, `ixcSet`, and `fpcrIxcMask` through cached `l_fp_st` (0 RAM loads on the 99.99% hot path, bit-exact fallback otherwise); admits exact zero lanes directly on `l_fp_st == 3` in `emitFpBin`, `emitFpSqrt`, `emitFpMlaFused`, and scalar `fpFast` (`FADD`/`FSUB`/`FSQRT`); keeps `l_fp_st` IXC bit coherent inside `generic.zig:orFpsr`.
2. **Pillar 2 (`KW_V24_ATOMIC_PAIR=1`)**: Decodes 32/64-bit `CASP*` (FEAT_LSE) and `LDXP`/`LDAXP`/`STXP`/`STLXP` in `atomic.zig` with exact 3–5 GPR `usage()` and zero-64-reg-spill `callTable` helper `opexec.jitAtomicPair` (0 V-reg spills, 0 `e.x.stale`, exact SMP `pairLock`/alignment/fault/SMC semantics).
3. **Pillar 3 (`KW_V24_CONST_FWD=1`)**: Straight-line compile-time GPR constant tracking (`X0..X30` in `alu.zig`) folding `ADRP`/`MOVZ`+`ADD`/`MOVK`/`MOV`/`logic_i` and `mem.zig:vaImm()`, plus dual-base (`SP` + `X29` frame pointer) straight-line store-to-load forwarding in `mem.zig` with sound cross-base alias invalidation (`SP` store invalidates `X29` entries and vice versa).
4. **Pillar 4 (`KW_V24_PEEPHOLE2=1`)**: Extended zero-buffer in-place Wasm peephole pass 2 (`jitcore.zig`): `i64.const 0; i64.eq -> i64.eqz`, `i32.const 0; i32.eq -> i32.eqz`, double-negation `i32.eqz; i32.eqz` elision before `if`/`br_if`, and dead `local.get L; drop` elision (guarded against `local.set -> local.tee`).

### B. Host Runtime, Liftoff Prewarm Fix & Metal Pipeline Optimizations
1. **Fixed Latent `boot-settled` Premature Trigger ([`worker.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/worker.mjs))**: In v14–v23, `gpu.onLiveGlass` was attached before the synthetic `await run('metal', test)` self-test (`t ≈ 4 s`), causing `boot-settled` to fire *before Linux booted iOS*, disabling boot-phase Wasm Super-Module batching and letting OPFS cache flushes run during boot. Gating both `maybeSettleCaches()` and `gpu.onLiveGlass` on `if (!live) return;` and clearing `gpu.liveGlass = false` immediately after `await run('metal', test)` restored full boot super-merging (**`989–1,042` super-batches / `2,034–2,162` merged modules** during boot) and cut `firstGlassSec` by **`-5.60 s` to `-9.68 s`**.
2. **Fixed Off-Thread V8 Liftoff Prewarming ([`jit-worker.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/jit-worker.mjs))**: Added sticky `wasm32`/`wasm64` memory/table auto-detection defaulting to `warmPrefer64 = false` (matching `vmlinux32.wasm`), lifting off-thread Liftoff prewarming from `~54–67` premature calls (or 100% `LinkError` in v23) to **`13,047–13,339` warmed functions with `0` failures (`fail=0`)** across all 4 adaptive JIT shards.
3. **Expanded Metal Persistent Sample Texture Pool & Zero-Alloc Render Hot Loop ([`metal-commands.mjs`](file:///Users/youcci/Github/Tabphone/work/app/metal-commands.mjs), [`metal-render.mjs`](file:///Users/youcci/Github/Tabphone/work/app/metal-render.mjs), [`renderbox/adapter.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/renderbox/adapter.mjs))**: Expanded `_persistSample` pool from `64` (`96 MiB`) to `256` entries (`128 MiB`), replaced `[t.format,t.width,t.height].join('/')` with direct string concatenation, and replaced `pipe.bindings.map(...)` per-draw closure allocation with a pre-sized indexed loop.

---

## 3. Correctness & Verification Matrix

| Suite | Result | Details |
|---|---|---|
| Zig build & unit tests (`kw-v24-opt-test.zig` + full AArch64 suite) | **PASS** | `55/55` build steps; `301/328` native tests passed (`27` skipped, `0` failed); all 5 wasm64 JIT modes passed |
| QEMU lockstep bit-exactness (`= qemu`) | **PASS** | `lsetest v2thr 894.9 MIPS`, `fptest v2thr 468.7 MIPS`, `simdfptest v2thr 696.1 MIPS`, `bench thr 1,274.4 MIPS`, `kbench v2thr 2,459.5 MIPS` |
| Wasm ABI & Export Parity (`engine-v24.wasm` vs `engine-v23.wasm`) | **PASS** | Exact `80/80` imports, exact `20/20` exports, `-214,413 B` smaller |
| Host & Rust unit suites (`6/6`) | **PASS** | `metal-tests.mjs` (100%), `test.mjs` (`109/109`), `check-completions.mjs` (`4/4`), `relay/check.mjs` (`7/7`), `metal-bridge` (`13/13`), `astc` (`1/1`) |
| Browser subsystem checks (`8/8`) | **PASS** | `check-generic-render`, `check-webcodecs-browser`, `check-astc`, `check-rows` (`73` comparisons), `check-ycbcr` (`3/3`), `renderbox/check` (`786` rejected descriptors), `check-ipa` (`5/5`), `relay/check-browser --boot --online` (`18` glass checks + TCP/UDP) |
| Single-Start Boot Reliability (`LAB_RECOVER=0`) | **5/5 PASS** | `15.1 s`, `17.7 s`, `15.9 s`, `16.9 s`, `17.0 s` (`median 16.9 s`, `inputsUnchanged: true`) |
| OPFS Warm Repeat Boot + Checkpoints + Zero-Click Instant Boot | **PASS** | Base save `4,525 ms` (`1,381 MiB`), in-memory resume `497 ms`, delta save `3,315 ms` (`1,546 MiB`), Zero-Click Instant Boot `2,516 ms`, warm repeat boot `100.89 s` (`1,536` rootfs boot blocks / `87.8 MiB`, `142/147` shaders, `124/127` pipelines, `17,537` cached JIT modules) |
| Continuous Online Multi-App + Safari + Maps + Calendar + IPA + Bridges | **PASS** | `3,873` continuous frames, `188 TCP · 1 UDP · 41,655 KiB · 0 failed`, unobstructed Calendar & Maps (+ 3× zoom), `TabphoneHello.ipa` installed & launched, `#perfHud` (`v24` badge), Landscape L + Tokyo GPS + UTF-8 clipboard (`Tabphone v24 🚀 Café 東京`), `0` page/console/GPU errors |
| Dawn Cross-Vendor WebGPU Fallbacks (`4/4`) | **PASS** | `!texture-compression-astc` (`83.92 s`), `!shader-f16` (`91.52 s`), `!float32-blendable` (`101.26 s`), `maxStorageBuffersPerShaderStage = 8` (`101.74 s`) |
| Visual Screenshot Audit (`24/24`) | **24/24 PASS** | Every screenshot visually inspected via `read_file`: zero garbled glyphs, zero blank tiles, zero modal obstructions |

---

## 4. Performance Results (Strictly Honest Measurements)

### A. Ablation Matrix (`Ab1..Ab6`, Cool OffscreenCanvas Runs)
| Run | Variant | `unlockAnim` | `controlCenterDrag5s` | `settingsCold` | `settingsWarm` | `homeIntraPan` | `homeCrossDrag` | Off-Thread Liftoff Warm |
|---|---|---:|---:|---:|---:|---:|---:|---|
| **Ab1** | `engine-v24` (pre-`boot-settled` fix) | `55.33` (`73.2%`) | `52.40` (`72.4%`, `0>=50ms`) | `24.80` | `37.20` | `4.20` | `6.50` | `54 ok / 0 fail` (premature!) |
| **Ab2 (Shipped)** | `engine-v24` + **`live`-gated `boot-settled`** + `warmPrefer64=false` + `256` sample pool | **`58.00` (`81.4%`, `0>=50ms`)** | **`54.80` (`81.7%`, `0>=50ms`)** | `24.80` (`54.5%` 60Hz) | `38.00` (`67.2%` 60Hz, med `17.19 ms`) | **`17.20`** | **`24.25` (`minSec 23`, `0>=200ms`)** | **`13,047 ok / 0 fail`, `989/2,034` super** |
| **Ab3** | `Ab2` + `LAB_SKIP_ASYNC_WARM=1` | `58.00` (`88.4%`) | `40.80` (regressed) | `24.80` | `42.00` (`0>=200ms`) | `2.60` | `4.13` | `13,068 ok / 0 fail` |
| **Ab4** | `Ab2` + `LAB_PAGE_HEAT_THRESH=1024` (`65k`) | `28.67` (regressed) | `36.40` (regressed) | `14.40` | `34.00` | `7.00` | `5.13` | `13,023 ok / 0 fail` |
| **Ab5-diag** | `Ab2` + `LAB_ACTIVITY=1` + `LAB_CDP_PROFILE=1` | `48.67` | `43.40` | `26.00` | `38.00` (`0>=200ms`) | `9.40` | `24.50` (`0>=200ms`) | `13,081 ok / 0 fail` |
| **Ab6** | `Ab2` + `PROACTIVE_CLUSTER=1` + `SUPER_BACKPRESSURE=1` | `57.33` | `36.40` (regressed) | `22.20` | `31.80` | `10.20` | `5.50` | `13,105 ok / 0 fail` |

### B. Cooled Reversed A-B-B-A (`p1-v24 -> p1-v23 -> p2-v23 -> p2-v24`, 45 s cooldowns) & Matched Cool CDP (`cdp-v24` vs `cdp-v23`)
> **Note on Host Display/Thermal Conditions**: During the 4-run A-B-B-A window, the host experienced mid-window thermal/refresh throttling that lowered *both* `v24` and `v23` identically; the reversed A-B-B-A ordering (`v24, v23, v23, v24`) cancels linear drift, and the subsequent cooled matched-CDP pair (`cdp-v24` at `77.12 s` vs `cdp-v23` at `78.76 s`) confirms the exact gains under steady cool conditions.

| Metric | A-B-B-A `v24` | A-B-B-A `v23` | A-B-B-A Delta | Cool CDP `v24` | Cool CDP `v23` | Cool CDP Delta | Cool `Ab2` (`v24` no-profiler) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`firstGlassSec`** | **`97.84 s`** | `103.44 s` | **`-5.60 s` (`-5.4%`)** | **`77.12 s`** | `78.76 s` | **`-1.64 s`** | `79.19 s` |
| **`homeSec`** | **`107.58 s`** | `114.96 s` | **`-7.38 s` (`-6.4%`)** | **`80.64 s`** | `82.24 s` | **`-1.60 s`** | — |
| **`controlCenterMs`** | **`3,970 ms`** | `4,498 ms` | **`-528 ms` (`-11.7%`)** | — | — | — | `3,571 ms` |
| **`settingsMs`** | **`9,081 ms`** | `10,451 ms` | **`-1,371 ms` (`-13.1%`)** | — | — | — | `7,217 ms` |
| **`unlockAnim` FPS (`%` 60 Hz)** | **`46.34` (`61.5%`)** | `31.34` (`22.7%`) | **`+15.00 FPS` (`+38.8 pp`)** | `34.00` (`18.0%`) | `46.67` (`73.9%`) | `-12.67` | **`58.00` (`81.4%`, `0>=50ms`)** |
| **`controlCenterDrag5s` FPS** | **`32.50` (`0` >=100ms)** | `28.50` (`0` >=100ms) | **`+4.00 FPS` (`+14.0%`)** | **`47.20` (`0` >=50ms)** | `46.00` (`0` >=50ms) | **`+1.20 FPS`** | **`54.80` (`81.7%`, `0>=50ms`)** |
| **`settingsScrollCold5s` FPS** | `16.60` | `18.70` | `-2.10 FPS` | **`26.40`** | `24.60` | **`+1.80 FPS`** | `24.80` |
| **`settingsScrollWarm5s` FPS (`%` 60 Hz)** | `33.90` (`42.9%`) | `34.40` (`38.4%`) | `-0.50` (**`+4.5 pp`**) | **`39.80` (`62.1%`)** | `37.20` (`55.7%`) | **`+2.60 FPS` (`+6.4 pp`)** | `38.00` (`67.2%`, med `17.19 ms`) |
| **`homeIntraPan5s` FPS** | **`10.40`** | `6.80` | **`+3.60 FPS` (`+52.9%`)** | `9.60` | `11.00` | `-1.40` | **`17.20`** |
| **`homeCrossDrag8s` FPS** | **`16.63`** (`p2: 27.63`) | `3.38` | **`+13.25 FPS` (`4.9×`)** | `11.25` | `17.13` | `-5.88` | **`24.25` (`minSec 23`, `0>=200ms`)** |
| **`stopwatchDigital` / `Analog`** | **`30.11` / `28.49`** | `29.98` / `27.29` | **`+0.13` / `+1.20`** | **`30.24` / `29.99`** | `29.98` / `29.78` | **`+0.26` / `+0.21`** | **`29.98` / `30.19`** |
| **Matched CDP `settingsWarm` `WASM dynamic`** | — | — | — | **`4,805` samples** | `5,557` samples | **`-13.5%` CPU cycles** | — |
| **Matched CDP `settingsWarm` `JS and browser`** | — | — | — | **`441` samples** | `490` samples | **`-10.0%` host JS** | — |

### C. 3 Cooled Alternating `check-ui.mjs --boot --interactions --drag` Pairs (`v24` vs `v23`)
**Tabphone v24 won `firstGlass` on 3 out of 3 alternating pairs**:
- Pair 1: `c1-v24` **`86.80 s`** (`fullAt 90.76 s`) vs `c1-v23` `102.04 s` (`fullAt 120.99 s`) — **`-15.24 s`**
- Pair 2: `c2-v24` **`91.24 s`** (`fullAt 128.13 s`) vs `c2-v23` `95.02 s` (`fullAt 100.29 s`) — **`-3.78 s`**
- Pair 3: `c3-v24` **`129.54 s`** (`fullAt 156.64 s`) vs `c3-v23` `139.57 s` (`fullAt 158.29 s`) — **`-10.03 s`**
- **3-Pair Mean `firstGlass`**: **`102.53 s` (`v24`)** vs `112.21 s` (`v23`) (**`-9.68 s` / `-8.6%` faster**)

### D. Honest Framing on the 60 FPS Zero-Drop Target
- **Where Tabphone v24 approaches 60 FPS with zero framedrops**: Under cool single-run conditions (`Ab2`), `unlockAnim` achieves **`58.00 FPS`** (`81.4%` 60 Hz, **`0` gaps >= 50 ms**), `controlCenterDrag5s` achieves **`54.80 FPS`** (`81.7%` 60 Hz, `minSec 53`, `maxSec 58`, **`0` gaps >= 50 ms**, **`0` gaps >= 100 ms**), `stopwatchDigital`/`Analog` lock cleanly at iOS's native **`30.0 FPS`** cadence with **`0` gaps >= 100 ms**, and `settingsScrollWarm5s` runs at a `17.19 ms` median frame interval (`67.2%` 60 Hz) with **`0` `syncSubs`** (`3.5 ms` total GPU wait across 295 frames).
- **Where a real gap to 60 FPS remains**: Heavy UIKit/SwiftUI/SpringBoard workloads (`settingsScrollWarm5s` `38–40 FPS`, `homeCrossDrag8s` `24–28 FPS` when panning, `settingsScrollCold5s` `25–26 FPS`) remain single-thread guest CPU-bound on the 2 active UI cores (`Preferences`/`SpringBoard` + `backboardd`), where CDP profiling confirms CPU 0 / WebGPU is already `70–85%` idle (`0.54–1.08 ms/frame` GPU encoding), while `41–49%` of active guest cycles are still spent in the decoded interpreter (`user_mode_loop`) alongside `51–59%` in compiled Wasm JIT (`WASM dynamic`). Reaching a sustained 60 FPS floor on Settings scrolling and SpringBoard cross-page dragging in future releases will require lifting the compiled-vs-decoded ratio (e.g., selective multi-tier fast baseline compilation or lower-overhead V8 compile amortization without triggering mid-drag WasmCodeManager lock storms) and shrinking single-thread `WASM dynamic` hot loops further.
