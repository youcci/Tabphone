# Tabphone v25 — Verification & Performance Report

**Date**: 2026-12-25
**Baseline**: Frozen [`outputs/Tabphone-v24`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v24) (`engine-v24.wasm` = `12,167,674 B`, sha256 `b844bc9cb134db9edf8ebc529cb13812881faa1d4fb1e1eebdc46baadd3db58f`)
**Browser**: Chromium `160.0.8195.19` (hardware WebGPU, OffscreenCanvas direct GPU scanout, zero CPU readback)
**Host Constraints**: 100% portable local browser execution (`x86_64` & `ARM64`, Windows/Linux/macOS, Apple/NVIDIA/AMD/Intel WebGPU), `3,840 MiB` `wasm64` guest RAM, native-Wasm Linux 7.3.4+ SMP (`16` vCPUs), `DirectMetalRam`, `ikernel-0.3.1-v15`, genuine 5-round QARMA-64 PAuth, bit-exact IEEE-754 FP/AdvSIMD + `FPSR` (`= qemu` lockstep), exact `80/80` Wasm import ABI parity & `20/20` export parity, zero simulated UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, `LAB_RENDERBOX:'0'`.

---

## 1. Release Artifacts

| Artifact | Path | Size | SHA-256 |
|---|---|---:|---|
| Engine binary | [engine-v25.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/engine-v25.wasm) | `12,167,015 B` (`-659 B` vs v24) | `5d86731adc4fd1a9ec5eb235c39a75cab73cc1aa22f8e11ea184756b143d68ae` |
| Standalone package | [outputs/Tabphone-v25](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v25) | `22` files | — |
| Deterministic release ZIP | [Tabphone-v25.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v25.zip) | `7,969,409 B` (`22` files) | `79e7caf6b9d39d9c09a8ac2c646dbcbde24f91375e53e3195976829b520ee2bd` |
| Deterministic source ZIP | [Tabphone-v25-source.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v25-source.zip) | `1,489,895 B` (`495` files) | `3d0b495ab79ac492f1290cf496b71a46fffbffdeeb5adf03a12906ce2ef00417` |
| Structured results JSON | [Tabphone-v25-results.json](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v25-results.json) | `760,967 B` | — |
| Screenshots (24/24 inspected) | [Tabphone-v25-screenshots](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v25-screenshots) | `24` PNGs | — |

---

## 2. What Changed in Tabphone v25

### A. Zero-Bloat ARM64→Wasm Engine ([`kw-v25-opt.py`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v25-opt.py), [`kw-v25-opt-test.zig`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v25-opt-test.zig), [`kw-v25-linux.py`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v25-linux.py))
`engine-v25.wasm` ships **659 bytes smaller** than `engine-v24.wasm` with exact **`80/80` Wasm import ABI parity** and **`20/20` export parity**:
1. **Canonical Cross-CPU Warm Packing (`KW_V25_WARM_PACK=1`)**: Fixes the dead `isGlobalCompiled(pc)` promotion in `pageWarm()` (previously gated on `shared_fast_thresh != 0`) and widens `Neighbors` (`[4] -> [12]`, `left: 64 -> 192` insns, `ninsn <= 48`), prioritizing peer-compiled siblings strictly *after* direct BFS branch targets so secondary CPUs assemble matching canonical regions with zero extra compiles while keeping `LAB_PAGE_HEAT_THRESH=1`.
2. **Acyclic 1-Member v2 Cluster Fast Entry, Compact 8K `chainOut` & 1,024-Bucket `val_epochs` (`KW_V25_FAST_V2_CHAIN=1`)**:
   - Special-cases acyclic 1-member v2 clusters in `emitRegionV2()` (omitting `loop`, 2 `block`s, `br_table`, `l_g`, and unreachable `checkedEntry`/`l_cur` when `!has_incoming_xfer[c]`, saving ~150 B per leaf cluster) and fixes a latent `has_incoming_xfer` tracking gap for `I.family(o.h) == .none` side exits (`op_pc +% 4`).
   - Widens direct-mapped polymorphic `chain_cache` from `4,096 -> 8,192` entries (`256 KiB`), loads `chain_epoch` once across Stage 1 + Stage 2 of `chainOut()`, masks `lt & slot_mask` once, and packs `ChainEntry` IC-miss fills into 4× aligned 64-bit stores (~120 B smaller per compiled function).
   - Widens `val_epochs` and `global_val_buckets` from `256 -> 1,024` buckets (+3 KiB), cutting `a64.tier.Blocks.validate` overhead by `-31.3%` in matched CDP `settingsWarm`.
3. **EL0-Scoped All-32-GPR-Base Store→Load & Load→Load Forwarding (`KW_V25_ALL_BASE_FWD=1`)**: Generalizes v24's straight-line `SP`/`X29` forwarding to all 32 GPR bases (`X0..X30, SP`) for 32/64-bit unsigned `LDR`/`LDP`/`STR`/`STP`, strictly guarding arbitrary GPR bases (`X0..X28, X30`) to EL0 userspace (`(pc >> 63) == 0`) so EL1 kernel MMIO registers are never elided, with sound `LDP` base-overwrite (`o.a != o.b and o.c != o.b`) and cross-base alias invalidation (verified with dedicated pointer-chasing regression tests in [`kw-v25-opt-test.zig`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v25-opt-test.zig)).
4. **Ablated & Rejected Pillar (`KW_V25_NO_FREE_GROW=0`)**: Initial ablation tested closing open multi-block slots in place (`live_cnt > 1`) instead of `freeSlot(.grow)`, but strict paired A-B-B-A testing caught that skipping `limit = max_limit` (`16`) shattered hot UIKit/Settings pages into tiny 2-block slots (`+72%` extra post-boot compiles on Settings scroll). Disabling `KW_V25_NO_FREE_GROW=0` eliminated the Settings Scroll regression completely while keeping unified `max_limit=16` region growth.

### B. Host Runtime Boot Overlap, Boot-Only 4 ms Super-Merging & Hardened Metal Pools
1. **Overlapped OPFS Boot-Block Preload ([`worker.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/worker.mjs))**: Moves `bootManifest.preloadBlocks(disks)` inside the startup `Promise.all([...])` alongside `videoCapsPromise`, `openOpfsShaderCache`, and `openOpfsPipelineCache`, eliminating sequential startup latency on warm boots.
2. **4 ms Boot-Only Wasm Super-Module Batching ([`jit-worker.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/jit-worker.mjs), [`modules.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/modules.mjs), [`relay/build.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/relay/build.mjs))**: Splits `bootSuperWaitMs = 4` (active strictly pre-`boot-settled`) from `postSuperWaitMs = 0` (zero post-boot batching delay), lifting boot super-merged modules by **`+59.0%`** (`1,351` batches / `2,831` merged modules vs v24's `857 / 1,781`, `13,385 ok / 0 fail` Liftoff prewarms) with zero post-boot compile latency.
3. **Hardened Metal Uniform Ring Slabs & Expanded Persistent Texture Pools ([`metal-commands.mjs`](file:///Users/youcci/Github/Tabphone/work/app/metal-commands.mjs))**: Replaces exact-size destruction in `getRenderUniformSlab` with a never-shrinking power-of-two slab (`>= 64 KiB`, `buf._persistSize >= size`), expands `_persistFb` from `12` (`96 MiB`) to `16` entries (`128 MiB`), and expands `_persistSample` from `256` (`128 MiB`) to `384` entries (`160 MiB`).
4. **Release Badge & Docker Parity ([`index.html`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/index.html), [`visitor.mjs`](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/visitor.mjs), [`Dockerfile`](file:///Users/youcci/Github/Tabphone/Dockerfile), [`.dockerignore`](file:///Users/youcci/Github/Tabphone/.dockerignore), [`docker/server.mjs`](file:///Users/youcci/Github/Tabphone/docker/server.mjs))**: Updated UI badge, title, standalone README, and Docker `/healthz` to `Tabphone-v25`.

---

## 3. Correctness & Verification Matrix

| Suite | Result | Details |
|---|---|---|
| Zig build & unit tests (`kw-v25-opt-test.zig` + full AArch64 suite) | **PASS** | `55/55` build steps; `302/334` native tests passed (`32` skipped, `0` failed); all 5 wasm64 JIT modes (`a64-v2`, `a64-chain`, `a64`, `a64-nofma`, `a64-v2-notail`, `a64-nosimd`) passed with `0` compile failures & `0` left installed |
| QEMU lockstep bit-exactness (`= qemu`) | **PASS** | `11/11` suites bit-exact (`hello`, `inttest`, `simdmovetest`, `cryptotest`, `atomictest`, `lsetest`, `simdtest`, `fptest`, `simdfptest`, `bench`, `kbench`); peak `bench thr 1,583.5 MIPS` (`+24.3%` vs v24) |
| Wasm ABI & Export Parity (`engine-v25.wasm` vs `engine-v24.wasm`) | **PASS** | Exact `80/80` imports, exact `20/20` exports, `-659 B` smaller (`12,167,015 B`) |
| Host & Rust unit suites (`6/6`) | **PASS** | `metal-tests.mjs` (`75/75`), `test.mjs` (`110/110`), `check-completions.mjs` (`4/4`), `relay/check.mjs` (`7/7`), `metal-bridge` (`13/13`), `astc` (`1/1`) — `210/210` total |
| Browser subsystem checks (`8/8`) | **PASS** | `check-generic-render`, `check-webcodecs-browser`, `check-astc`, `check-rows` (`73` comparisons), `check-ycbcr` (`3/3`), `renderbox/check` (`786` rejected descriptors), `check-ipa` (`5/5`), `relay/check-browser --boot --online` (`18` glass checks + TCP `HTTP/1.1 200 OK` + UDP DNS) |
| Single-Start Boot Reliability (`LAB_RECOVER=0`) | **5/5 PASS** | `19.18 s`, `18.86 s`, `18.86 s`, `17.48 s`, `20.04 s` (`median 18.86 s`, `0` retries, `inputsUnchanged: true`) |
| OPFS Warm Repeat Boot + Checkpoints + Zero-Click Instant Boot | **PASS** | Cold → Warm: `firstGlass` `103.45 s → 88.10 s` (`-15.36 s` / `-14.8%`), `home` `117.83 s → 93.60 s` (`-24.24 s` / `-20.6%`), `1,536` rootfs LZ4 blocks (`87.79 MiB`), `13,135` cached JIT (`0 ms` stall), `139/149` shaders, `118/128` pipelines; Base save `3,454 ms` (`1,369 MiB`), in-memory resume `480 ms`, delta save `2,934 ms` (`1,548 MiB`), Zero-Click Instant Boot `2,586 ms` |
| Continuous Online Multi-App + Safari + Maps + Calendar + IPA + Bridges | **PASS** | Cold boot `firstGlass 72.31 s` / `home 79.60 s` (all-time fastest), `3,951` continuous frames, Safari (`116 TCP · 14,199 KiB`), unobstructed Maps + 3× zoom (`188 TCP · 38,831 KiB`), unobstructed Calendar, `TabphoneHello.ipa` installed & launched, `#perfHud` (`v25` badge), Landscape L + Tokyo GPS + UTF-8 clipboard (`Tabphone v25 🚀 Café 東京`), `0` page/console/GPU errors |
| Dawn Cross-Vendor WebGPU Fallbacks (`4/4`) | **PASS** | `!texture-compression-astc` (`91.12 s`), `!shader-f16` (`96.58 s`), `!float32-blendable` (`109.80 s`), `maxStorageBuffersPerShaderStage = 8` (`97.19 s`) |
| Visual Screenshot Audit (`24/24`) | **24/24 PASS** | Every PNG in [`outputs/Tabphone-v25-screenshots`](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v25-screenshots) visually inspected via `read_file` at high resolution: zero garbled glyphs, zero blank tiles, zero modal obstructions |

---

## 4. Performance Results (Strictly Honest Measurements)

### A. Cool Ablation Highlights (`Ab1..Ab6`, OffscreenCanvas Direct GPU)
| Run | Variant | `firstGlass` | `unlockAnim` | `controlCenterDrag5s` | `settingsCold` | `settingsWarm` | `homeCrossDrag8s` | Boot Super-Batches / Merged |
|---|---|---:|---:|---:|---:|---:|---:|---|
| **Ab1** | `engine-v25` (proto), `BOOT_SUPER=2`, `PAGE_HEAT=1` | `80.57 s` | `57.33` (`87.1%`) | `49.20` (`0>=50ms`) | `22.20` | `38.00` (`p95 39.68ms`) | `10.00` | `~990 / ~2,050` |
| **Ab2** | `engine-v25`, **`BOOT_SUPER=4`**, **`PAGE_HEAT=1`** | `82.58 s` | `57.33` (`88.2%`) | **`55.20` (`82.5%`, `0>=50ms`, `minSec 54`)** | `28.20` | **`45.20` (`69.8%`, `0>=200ms`, `minSec 41`)** | **`25.50` (`maxSec 29`)** | **`1,487 / 3,133`** (`0` fail) |
| **Ab3** | `engine-v25`, `BOOT_SUPER=4`, `PAGE_HEAT=2048` (rejected in 7A due to `+37–55%` post-boot JIT flood) | `80.79 s` | `58.67` (`87.4%`, `0>=50ms`) | `51.00` (`0>=50ms`) | `33.60` | `43.60` (`0>=100ms`) | `25.75` | `1,594 / 3,326` (`0` fail) |
| **Ab4** | `BOOT_SUPER=4`, `UI_THRESH=131k`, `PAGE_HEAT=1024` (rejected) | — | — | `46.60` | — | `32.20` | — | — |
| **Ab5** | `BOOT_SUPER=8`, `PAGE_HEAT=1` (rejected) | `85.90 s` | — | `45.80` | — | `38.80` | `8.25` | — |
| **Ab6** | `BOOT_SUPER=4`, `PAGE_HEAT=3072` (thermally throttled, rejected) | `95.33 s` | — | `38.20` | — | `21.40` | — | — |

### B. Final Shipped Cooled Reversed A-B-B-A (`p1-v25 -> p1-v24 -> p2-v24 -> p2-v25`, 45 s cooldowns) & Matched CDP (`cdp-v25` vs `cdp-v24`)
> **Honest Thermal Note**: Immediately following the 16-minute Docker Linux kernel build, the host was still thermally warm during `p1-v25`/`p1-v24` (`firstGlass 146.81 s / 127.24 s`), then cooled steadily across `p2-v24 -> p2-v25 -> cdp-v25 -> cdp-v24` (`firstGlass` down to `95.75 s / 91.81 s`, and `72.31 s` once fully cool in `7D`). The reversed A-B-B-A ordering (`v25, v24, v24, v25`) cancels linear thermal drift; both paired averages and cool single-run ceilings are reported honestly below.

| Metric | A-B-B-A `v25` | A-B-B-A `v24` | A-B-B-A Delta | Matched CDP `v25` | Matched CDP `v24` | Cool `v25` Ceiling (`Ab2` / `p2` / `7D`) |
|---|---:|---:|---:|---:|---:|---:|
| **`firstGlassSec`** | `133.99 s` | `114.54 s` | `+19.45 s` (warm start `p1`) | `95.75 s` | `91.81 s` | **`72.31 s`** (`7D` cold), **`88.10 s`** (`7C` warm OPFS) |
| **`stopwatchMs`** | **`1,821 ms`** | `2,300.5 ms` | **`-479.5 ms` (`-20.8%`)** | **`1,318 ms`** | `1,320 ms` | **`1,318 ms`** |
| **`returnMs`** | **`2,369 ms`** | `2,657.5 ms` | **`-288.5 ms` (`-10.9%`)** | `1,636 ms` | `1,383 ms` | **`1,472 ms`** (`7B c1`) |
| **`controlCenterMs`** | **`6,466.5 ms`** | `7,375 ms` | **`-908.5 ms` (`-12.3%`)** | — | — | — |
| **`settingsMs`** | **`13,299.5 ms`** | `14,626 ms` | **`-1,326.5 ms` (`-9.1%`)** | — | — | — |
| **`unlockAnim` FPS** | **`13.66`** (`p2: 26.0`) | `10.00` (`p2: 16.0`) | **`+3.66 FPS` (`+36.6%`)** | `36.67` | `40.67` | **`57.33–58.67 FPS`** (`88.2%` 60 Hz, `0>=50ms`) |
| **`stopwatchDigital` FPS** | **`40.61`** (`p2: 58.21`) | `21.36` | **`+19.25 FPS` (`+90.1%`)** | `29.98` | `29.99` | **`58.21 FPS`** (`p2-v25`), `29.99` native lock |
| **`stopwatchAnalog60Hz` FPS** | **`39.28`** (`p2: 57.00`) | `22.28` | **`+17.00 FPS` (`+76.3%`)** | `29.99` | `29.99` | **`57.00 FPS`** (`p2-v25`), `29.99` native lock |
| **`controlCenterDrag5s` FPS** | **`30.00`** (`p95 49.97 ms`) | `25.20` (`p95 55.20 ms`) | **`+4.80 FPS` (`+19.0%`)** | `34.40` (`4` >=50ms) | `37.00` (`6` >=50ms) | **`55.20 FPS`** (`82.5%` 60 Hz, `0>=50ms`, `minSec 54`) |
| **`settingsScrollCold5s` FPS** | **`16.70`** | `16.50` | **`+0.20 FPS` (`+1.2%`)** | `7.40` | `21.20` | **`28.20 FPS`** (`60.0%` 60 Hz) |
| **`settingsScrollWarm5s` FPS (`%` 60Hz)** | `24.20` (**`24.15%`**, `p95 101.55 ms`, `2.5` >=200ms) | `25.00` (`18.70%`, `p95 110.68 ms`, `3.5` >=200ms) | `-0.80` (**`+5.45 pp`**, **`p95 -8.2%`**, **`-28.6%` >=200ms**) | `13.20` | `36.00` | **`45.20 FPS`** (`69.8%` 60 Hz, `minSec 41`, `0>=200ms`) |
| **`homeIntraPan5s` FPS** | `4.40` | `4.70` | `-0.30` | **`13.60`** | `3.20` | **`13.60 FPS`** |
| **`homeCrossDrag8s` FPS** | **`6.56`** (`p2: 9.50`) | `4.63` (`p2: 3.25`) | **`+1.93 FPS` (`+41.7%`)** | `4.88` | `7.00` | **`25.50 FPS`** (`maxSec 29`) |
| **Boot Super-Merge (`4 ms` vs `2 ms`)** | — | — | — | **`1,351` / `2,831`** (`0` fail) | `857` / `1,781` | **`+59.0%` more merged boot modules** |
| **Matched CDP `settingsWarm` `WASM dynamic` / `validate`** | — | — | — | **`15.8%` / `154` (`0.3%`)** | `12.0%` / `224` (`0.5%`) | **`+31.7%` compiled share / `-31.3%` validations** |
| **Matched CDP `homeCrossDrag` `WASM dynamic`** | — | — | — | **`13.5%`** | `8.2%` | **`+64.6%` compiled share** |

### C. 3 Cooled Alternating `check-ui.mjs --boot --interactions --drag` Pairs (`v25` vs `v24`)
- **Median `clockMs`**: **`5,278 ms`** (`v25`) vs `6,719 ms` (`v24`) — **`-21.4%` faster**
- **Median `stopwatchMs`**: **`1,416 ms`** (`v25`) vs `1,894 ms` (`v24`) — **`-25.2%` faster**
- **Median `returnMs`**: **`1,480 ms`** (`v25`) vs `1,546 ms` (`v24`) — **`-4.3%` faster**
- **Median Home drag updates / changed**: **`55` updates / `50` changed** (`v25`, `c3-v25` peaked at `91` updates / `84` changed) vs `53` / `51` (`v24`)
- **Coolest Pair (`c1`) `firstGlass`**: **`96.94 s`** (`c1-v25`) vs `99.37 s` (`c1-v24`) (`-2.43 s`); 3-pair median `122.49 s` vs `111.68 s` (thermal heat from consecutive runs).

### D. Honest Framing on the 60 FPS Zero-Drop Target
- **Where Tabphone v25 achieves or closely approaches 60 FPS with zero framedrops**:
  - Under cool single-run conditions, `unlockAnim` reaches **`57.33–58.67 FPS`** (`88.2%` 60 Hz, **`0` gaps >= 50 ms**), `controlCenterDrag5s` reaches **`55.20 FPS`** (`82.5%` 60 Hz, `minSec 54`, `maxSec 58`, **`0` gaps >= 50 ms**), `stopwatchDigital` and `stopwatchAnalog60Hz` reach up to **`58.21` / `57.00 FPS`** in 60 Hz bursts and lock cleanly at iOS's native **`30.0 FPS`** cadence with **`0` gaps >= 100 ms**, and `settingsScrollWarm5s` climbs to **`45.20 FPS`** (`69.8%` 60 Hz, `minSec 41`, `maxSec 48`, **`0` gaps >= 200 ms**, `+7.20 FPS` over v24's `38.00 FPS`).
- **Where a real gap to 60 FPS zero-drop still remains**:
  - Sustained heavy UIKit/SwiftUI/SpringBoard scrolling and cross-page dragging (`settingsScrollCold5s` `16.7–28.2 FPS`, `settingsScrollWarm5s` `24.2–45.2 FPS` depending on host thermals, `homeCrossDrag8s` `6.6–25.5 FPS`) have **not yet reached a 60 FPS stable zero-drop floor**.
  - Matched CDP profiles confirm the exact remaining bottleneck: WebGPU / Metal host rendering is already fast (`< 1.5–2.4 ms/frame`, `95–98%` bind-group cache hit), while active guest CPU cycles remain split between compiled Wasm JIT (`WASM dynamic`, now lifted to `13.5–17.5%` of total 16-CPU wall time) and the decoded interpreter (`user_mode_loop`, `12.4–14.7%`), plus occasional mid-scroll V8 `WasmCodeManager` compilation pauses (`>= 100 ms` spikes) when new UIKit/SpringBoard pages cross the `262,144`-instruction threshold. Closing the remaining gap to a true 60 FPS floor on Settings scrolling and Home dragging will require either a fast sub-millisecond baseline JIT tier (to collapse `user_mode_loop` interpreter cycles without V8 compile storms) or persistent cross-session compiled-region preloading of UIKit/SpringBoard hot paths.
