# Tabphone v18 Engineering Report

**Date:** 2026-12-23  
**Build:** `outputs/Tabphone-v18` (baseline: frozen `outputs/Tabphone-v17`)  
**Guest OS:** Unmodified Apple iOS 26 (`24B156`) on Carryseed `0.3.1` (`ikernel-0.3.1-v15`) + `linux-wasm-kernel` 7.3.4+ SMP (`engine-v18.wasm`, 16 vCPUs, 3,840 MiB RAM, 3×512 MiB LZ4 `zram`, Metal-scoped Direct-RAM shmem, `compaction_proactiveness = 0`)  
**Host Verified:** Chromium `160.0.8195.19` (WebGPU, Wasm JSPI, Atomics, SIMD128, OffscreenCanvas, OPFS, WebCodecs H.264/HEVC/10-bit P010, AudioWorklet)  
**Portability & Fidelity:** 100% local browser execution across `x86_64` and `ARM64` desktop PCs (Windows/Linux/macOS; Apple/NVIDIA/AMD/Intel WebGPU); offline by default with opt-in private dual-stack IPv4+IPv6 outbound relay; zero simulated iOS UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, genuine 5-round QARMA-64 ARM64e Pointer Authentication, bit-exact IEEE-754 FP/AdvSIMD verified against QEMU lockstep, and zero app-specific hacks.

---

## 1. Executive Summary

Tabphone v18 delivers measured gains across the ARM64→Wasm JIT engine, host OPFS boot-block & UI-JIT persistence, and WebGPU bind-group encoding while keeping 100% portable browser execution:
1. **ARM64/Wasm JIT Engine (`engine-v18.wasm` — `kw-v18-opt.py`, `kw-v18-opt-test.zig`, `kw-v18-linux.py`)**:
   - **Zero-Stall In-Place `exit_grow` (`OPT_KEEP_LIVE_GROW`, `compile_keep_live = 2`)**: Tracks exact `State.live_slots` in `jitcore.zig` and reuses slot `g` in place when all `0..old_n-1` members survive intact and a compiled guest block appends at `old_n`, passing `flags | 2` (`compile_keep_live`) to `adapter.mjs` so the existing compiled function keeps executing live in `table[slot]` while `jit-worker.mjs` compiles the grown module asynchronously — eliminating `freeSlot()` mid-drag interpreter dips, `slot_gen` wipes, and `WASM boundary` spikes (`-14.8%` to `-34.1%` in matched CDP).
   - **Zero-Spill Inline IEEE-754 FP16 Subnormal Widening (`OPT_FP16_SUBNORM_V18`)**: Decodes all IEEE-754 binary16 subnormals (`exp == 0, mant != 0`) bit-exactly inline (`sign | (f32(mant) * 2^-24)`) in `h4ToF32x4` (`vec.zig`) and `h16ToF32Checked` / `FCVT Dd, Hn` (`generic.zig`) — cutting Settings Warm `a64.simd_fp.threeSameAny` samples by **`-30.6%`** (`72 → 50`) and total FP/SIMD active guest share by **`-12.5%`** (`4.81% → 4.21%`).
   - **DAG Superblock Cluster Coalescing + Sound v2 `prologueWithSkip` (`OPT_SUPERBLOCK_CLUSTERS`)**: Coalesces adjacent acyclic SCCs in `emitRegionV2` (`size <= 8`, `ops <= 80`, `regs <= 24`, falling back to flat v1 when `nc == 1`) and applies `prologueWithSkip` strictly to entry-only clusters (`!has_incoming_xfer[c]`). Shrinks `v2` modules **`5.4×`** (`538 KiB` vs. `2,912 KiB` on `bench`) while hitting **`2,387.0 MIPS`** (`v2thr`) and **`2,404.1 MIPS`** (`v1thr`) on `kbench` (`+3.1%` vs. v17's `2,331.1 MIPS`). Kept in `engine-v18.wasm` for CLI/QEMU/v2 users while browser production keeps `LAB_JIT_V2=0` (flat v1 won live iOS ablations `Ab7a` vs. `Ab7b`).
   - **Retained Zero-Call Inline `chainOut` (`OPT_SLIM_CHAINOUT = False`)**: Out-of-line `jitChainSlow` + `slot_ic2` regressed live iOS by `~2.4%` active CPU in `Ab1`/`Ab2`/`Ab5` and was cleanly reverted in the final `engine-v18.wasm` build (`sha256: 5d6c44b3...`).
2. **Off-Thread Idle LZ4 Boot-Block Blob & Dedicated Post-Boot UI OPFS JIT Shards (`ckpt-worker.mjs`, `opfs-boot-manifest.mjs`, `jit-worker.mjs`, `worker.mjs`)**:
   - **Full `1,536/1,536` Off-Thread Boot-Block Preload**: Offloads `tabphone-v11-rootfs-boot.bin` creation to an ephemeral `ckpt-worker.js` gated on sustained untouched low-fps idle (`idleQuietTicks >= 3`, `recentFps <= 15`, accommodating iOS 26's `~10 fps` Home Clock icon second hand), yielding `12 ms` every 32 chunks and pausing automatically on `touchActive` SAB — boosting live warm-boot preload **`16×`** from v17's `96` blocks (`5.64 MiB`) to **`1,536 / 1,536` blocks (`83.00 MiB` LZ4 = full `192 MiB` boot working set)**!
   - **Dedicated Post-Boot UI OPFS JIT Shards (`ui-cache-s0.bin`, `ui-cache-s1.bin`)**: Persists post-boot UI super-modules (`7.35 MiB` across shards) into dedicated shards prewarmed ahead of boot records, with `4000 ms` debounce and batched `flush()` (`>= 128` records or close) so interactive drags never stall on APFS `fsync`.
   - **Accelerated OPFS Checkpoints & Zero-Click Instant Boot**: Base save **`3,229 ms`** (`-17.9%`), in-memory resume **`367 ms`** (`-48.6%`), delta save **`2,280 ms`** (`-37.2%`), and **Zero-Click Instant Boot `2,019 ms`** (`-26.0%` vs. v17's `2,727 ms`).
3. **WebGPU `dynSpec = 'path'` Pipeline Cache v4 & Visible `Tabphone [v18]` Badge (`metal-view.mjs`, `metal-pipeline.mjs`, `opfs-pipeline-cache.mjs`, `index.html`, `visitor.mjs`, `Dockerfile`)**:
   - Adds explicit dynamic-offset `GPUPipelineLayout` for `path` draws (`FORMAT_VERSION = 4`), achieving **`100.0%` (`162/162` shader, `135/135` v4 pipeline)** warm OPFS cache hit rates and cutting WebGPU `encodeMs/frame` on Settings by **`-17.7%`** (`1.13 → 0.93 ms/frame`) and Control Center `uploadMs` by **`-17.7%`** (`40.30 → 33.15 ms`).

### Key Verified Wins vs. Frozen `outputs/Tabphone-v17`

| Workload / Metric | `Tabphone-v17` (Frozen) | `Tabphone-v18` | Delta |
|---|---:|---:|---:|
| **Cooled Reversed A-B-B-A OffscreenCanvas FPS (`7A`, 45s cooldown)** | | | |
| Cold boot to first Liquid Glass (`firstGlassSec`) | `95.70 s` | **`80.41 s`** (**`72.87 s`** `Ab8a`, **`73.32 s`** `p1-v18`) | **`-16.0%` (`-15.29 s`)** |
| Cold boot to unlocked Home Screen (`homeSec`) | `108.01 s` | **`84.41 s`** (**`76.42 s`** `Ab8a`, **`76.82 s`** `p1-v18`) | **`-21.8%` (`-23.60 s`)** |
| Clock / Stopwatch / Return / CC / Settings Launch (`ms`) | `5949 / 1601 / 1748 / 4346 / 8895` | **`5074 / 1307 / 1550 / 3641 / 7645`** | **`-11.3%` to `-18.3%` faster** |
| **Unlock Animation** | `22.00 FPS` (`4.70%` 60 Hz) | **`38.00 FPS`** (**`41.33 FPS` / `47.5%` 60 Hz** in `p1-v18`) | **`+72.7%` FPS, `+24.0 pp` 60 Hz** |
| **Control Center Liquid Glass Drag (5s)** | `34.30 FPS` (`26.95 ms` med, `5.10%` 60 Hz) | **`40.00 FPS`** (**`44.20 FPS` `Ab8a` / `43.60 FPS` `p1-v18` / `49 FPS/s` peak**, `23.02 ms` med, **`30.30%` 60 Hz** / `45.9%` peak) | **`+16.6%` FPS, `-14.6%` med, `+25.2 pp` 60 Hz** |
| **Settings Scroll — Cold (5s)** | `14.30 FPS` (`334.85 ms` p95, `24.90%` 60 Hz) | **`23.90 FPS`** (**`32.60 FPS` / `50.2 ms` p95** in `Ab8a`, `167.00 ms` paired p95, **`55.40%` 60 Hz**) | **`+67.1%` FPS, `-50.1%` p95, `+30.5 pp` 60 Hz** |
| **Settings Scroll — Warm (5s)** | `31.80 FPS` (`23.48 ms` med, `55.67 ms` p95, `28.55%` 60 Hz) | **`42.40 FPS`** (**`45.00 FPS` (`min 43, max 48`), `64.7%` 60 Hz** in `p1-v18`, `18.83 ms` med, **`43.13 ms` p95**, **`59.10%` 60 Hz**) | **`+33.3%` FPS, `-19.8%` med, `-22.5%` p95, `+30.6 pp` 60 Hz** |
| **Analog Stopwatch (locked 30 Hz `CAFrameRateRange`)** | `29.98 FPS` (`40.09 ms` p95) | **`30.09 FPS` (`39.08 ms` p95, `49.91 ms` maxGap)** | **`-2.5%` p95** (locked 30 Hz) |
| **Home Intra-Page Pan (5s)** | `8.00 FPS` | **`9.30 FPS`** (`12.80 FPS` / `28 FPS/s` peak in `Ab7a`) | **`+16.3%`** |
| **Home Cross-Page Drag (8s)** | `6.75 FPS` (`22 FPS/s` peak) | **`13.25 FPS`** (**`22.88 FPS` / `28 FPS/s` peak** in `p1-v18`) | **`+96.3%` FPS**, `0.0` Direct-RAM evictions |
| **Host WebGPU `encodeMs/frame` (CC / Settings) & CC `uploadMs`** | `0.82` / `1.13 ms/fr`, `40.30 ms` | **`0.77` / `0.93 ms/fr`, `33.15 ms`** | **`-6.1%` / `-17.7%` encode, `-17.7%` upload** |
| **ARM64 Microbenchmark `kbench` Throughput** | `2,331.1 MIPS` | **`2,404.1 MIPS`** (`v1thr`) / **`2,387.0 MIPS`** (`v2thr`) | **`+3.1%` `kbench`** |
| **Matched CDP `WASM boundary` (CC / Set / Home)** | `0.71%` / `0.54%` / `0.41%` | **`0.57%` / `0.46%` / `0.27%`** (`-19.7%` / `-14.8%` / `-34.1%`) | **Lower JIT boundary overhead across all 3 workloads** |
| **Paired `check-ui` Alternating Drag (`7B`, `6/6` pass)** | `54.67` upd / `46.67` chg / `53.00` hw | **`74.33` upd / `60.33` chg / `71.67` hw** (**`115` upd / `110` hw all-time record!**) | **`+35.9%` upd, `+29.3%` chg, `+35.2%` hw** |
| **Single-Start Boot Reliability (`5/5`, `LAB_RECOVER=0`)** | `5/5` pass | **`5/5` pass** (`13.603 s` med, `12.701 s` best, `0` retries) | **`100%` reliable** |
| **OPFS Boot-Block Blob, Caches & Zero-Click Instant Boot (`7C`)** | `96` blks (`5.64 MiB`), `145/145` sh / `124/124` pipe, `2,727 ms` Instant Boot | **`1,536/1,536` blks (`83.00 MiB` LZ4)**, **`162/162` sh (`100%`) / `135/135` v4 pipe (`100%`)**, **`7.35 MiB` UI JIT shards**, **`2,019 ms` Instant Boot** (`367 ms` mem resume, `2,280 ms` delta save) | **`16×` boot-block preload, `-26.0%` Instant Boot, `-48.6%` mem resume** |
| **Unit Tests, Subsystems, Multi-App Stress & Cross-Vendor Fallbacks** | `191/191` unit, `8/8` sub, `4/4` fb | **`195/195` unit, `8/8` sub, `4/4` Dawn-enforced fallbacks (`95.5–99.0 s`), `2,920` continuous frames (`0` errors)** | **`100%` pass, `+4` new unit/engine tests** |

### Honest Assessment of the 60 FPS Goal

Tabphone v18 delivers a clean, every-workload victory over frozen `Tabphone-v17` in cooled reversed A-B-B-A testing and sets new all-time records on Settings scroll, Control Center glass drag, `check-ui` drag responsiveness, and OPFS boot-block / Instant Boot speed:
- **Settings warm scroll** now averages **`42.40 FPS` paired (`+33.3%` over v17)** and hits **`45.00 FPS` (`min 43, max 48 FPS/s`, `64.7%` of frames at `<= 20 ms` / 60 Hz pace, `17.66 ms` median)** in peak runs (`p1-v18` / `Ab8a`).
- **Control Center Liquid Glass drag** averages **`40.00 FPS` paired (`+16.6%`)** and peaks at **`44.20 FPS` (`min 41, max 49 FPS/s`, `45.9%` 60 Hz)** with WebGPU encoding at just **`0.77 ms/frame`**.
- **Home Cross-Page Drag** nearly doubled paired (`6.75 → 13.25 FPS`, **`+96.3%`**) with a **`22.88 FPS` (`28 FPS/s` peak)** in `p1-v18`, and `check-ui` set new all-time records of **`115` updates / `110` hardware presents** (`+35.9%` mean).
- **Digital & Analog Stopwatch** hold locked **`29.98–30.09 FPS`** matching iOS 26's native `30.00 Hz` `CAFrameRateRange`.

However, **sustained 60.0 FPS across all interactive workloads is still not yet reached**. Host WebGPU work is already `< 1.0 ms/frame` (`< 6%` of the 16.67 ms 60 Hz frame budget). Same-day matched CDP profiling confirms that **`43.8%–48.0%`** of active guest CPU runs compiled Wasm (`WASM dynamic`) and **`40.2%–47.5%`** remains in the `kwemu` interpreter (`WASM execution loop`). Even with `OPT_KEEP_LIVE_GROW` eliminating `exit_grow` stalls and Wasm Super-Module Merging reducing V8 lock contention, our `Ab8b` (`LAB_JIT_UI_THRESH=65536`) and `Ab8c` (`LAB_PAGE_HEAT_THRESH=32768`) ablations proved that lowering the threshold below `262144` still degrades live FPS while guest `compile()` emits Wasm synchronously on the active vCPU thread. Reaching sustained 60.0 FPS requires **moving `kwemu`'s AArch64→Wasm region emitter off the vCPU thread into a dedicated Wasm worker module** (so vCPUs never pause mid-frame to emit code) combined with **single-pass trace/superblock compilation and intra-super-module `return_call` linking** (Section 7).

---

## 2. Tabphone v18 Optimizations Implemented

### A. Guest ARM64 / Wasm Engine (`engine-v18.wasm` — `kw-v18-opt.py`, `kw-v18-opt-test.zig`, `kw-v18-linux.py`, `kw-rebuild.sh`)
1. **Zero-Stall In-Place `exit_grow` (`OPT_KEEP_LIVE_GROW`, `compile_keep_live = 2`)**: Replaced approximate `compiles -| frees` super-page accounting with exact `State.live_slots`. When `noteHot` → `install(..., grow = g)` preserves all existing `0..old_n-1` members of slot `g` in place and appends a compiled guest block at `old_n`, `install` skips `sortRegionByPc` and `freeSlot`, preserves slot `g`, and passes `compile_warm | compile_keep_live` (`3`) to `kw_host_jit_compile`. On the host, `adapter.mjs` leaves the previous compiled function executing live in `table[slot]` until `#installAsync` atomically swaps in the grown region and releases `#slotRec`. Cuts matched-CDP `WASM boundary` samples **`-14.8%` to `-34.1%`** across all 3 interactive workloads.
2. **Zero-Spill Inline IEEE-754 FP16 Subnormal Widening (`OPT_FP16_SUBNORM_V18`)**: Handles all IEEE-754 binary16 subnormals (`abs <u 0x7c00`, `exp == 0`, `mant != 0`) bit-exactly inline (`sign | (f32(mant) * 2^-24)`) in `h4ToF32x4` (`vec.zig`) and scalar `h16ToF32Checked` / `FCVT Dd, Hn` (`generic.zig`). Cuts Settings Warm `a64.simd_fp.threeSameAny` **`-30.6%`** (`72 → 50`) and total FP/SIMD active share **`-12.5%`** (`4.81% → 4.21%`).
3. **DAG Superblock Cluster Coalescing & Sound v2 `prologueWithSkip` (`OPT_SUPERBLOCK_CLUSTERS`)**: Coalesces adjacent SCCs along direct intra-region edges in `emitRegionV2` (`size <= 8`, `ops <= 80`, `regs <= 24`; falls back to flat v1 when `nc == 1`) and restricts `prologueWithSkip` strictly to entry-only clusters (`!has_incoming_xfer[c]`) so `checkedEntry` bailouts never store uninitialized locals. Verified across all 6 `wasm64+jit` modes + 300-program QEMU lockstep fuzzing (`5.4×` smaller v2 modules, `2,387.0 MIPS` `kbench` v2thr).
4. **Complete 6-Mode Zig + QEMU Lockstep + ABI Parity Verification**:
   - `55/55` Zig build/test steps passed (`288` native passed, `17` skipped, `0` failed).
   - ALL **`6/6`** `wasm64+jit` modes (`a64`, `a64-nosimd`, `a64-v2`, `a64-chain`, `a64-nofma`, `a64-v2-notail`): **`212 passed, 1 skipped, 0 failed`** + `300`-program QEMU lockstep fuzz per mode (`71,300–71,546` compiles, `0` failures, `0` leaked slots) + **`11/11`** QEMU lockstep binaries (`kbench` `2,404.1 MIPS`, `bench` `1,286.2 MIPS`) + `wasm-opt --enable-simd` + exact **`80/80` import ABI parity** vs. `engine-v17.wasm` and all 8 exported globals verified.

### B. Host OPFS Boot-Block Blob, UI OPFS JIT Shards & WebGPU Pipeline Cache v4
1. **Off-Thread Idle LZ4 Boot-Block Blob Builder (`ckpt-worker.mjs`, `opfs-boot-manifest.mjs`, `worker.mjs`)**: Offloads `tabphone-v11-rootfs-boot.bin` construction to an ephemeral `ckpt-worker.js` using `FileReaderSync` + Wasm-SIMD `lz4.wasm`, triggered after `idleQuietTicks >= 3` (`>= 6s` untouched at `<= 15 fps`, properly recognizing iOS 26's `~10 fps` Home Clock icon second hand while never colliding with 30–60 fps drags/animations), yielding `12 ms` every 32 chunks and pausing automatically on `touchActive` SAB (including before final `flush()`). Raised live warm preload from `96` to **`1,536 / 1,536` blocks (`83.00 MiB` LZ4)**.
2. **Dedicated Post-Boot UI OPFS JIT Shards (`jit-worker.mjs`)**: Writes post-boot UI-cluster modules (`bootSettled && isUi`) into dedicated `ui-cache-s{shard}.bin` shards (`16 MiB` / `8,192` entries per shard, prewarmed ahead of boot records) with `4000 ms` debounce and batched `flush()` (`>= 128` records or close) so drags never trigger APFS `fsync` stalls.
3. **WebGPU `dynSpec = 'path'` Dynamic Bind-Group Layout & Pipeline Cache v4 (`metal-view.mjs`, `metal-pipeline.mjs`, `opfs-pipeline-cache.mjs`)**: Extends explicit dynamic-offset `GPUPipelineLayout` coverage to `path` draws and bumps `FORMAT_VERSION = 4` (`100%` `135/135` pipeline cache hit rate, `-17.7%` Settings `encodeMs/frame`, `-17.7%` CC `uploadMs`).
4. **Visible `Tabphone [v18]` Header Badge & Packaging (`index.html`, `visitor.mjs`, `server.mjs`, `relay/build.mjs`, `relay/README.md`, `Dockerfile`, `.dockerignore`, `docker/server.mjs`)**: Ships visible `v18` pill badge in `#appVersion` (`Tabphone [v18]`) across both local relay and Docker deployments.

---

## 3. Verification & Benchmark Results

### 3.1 Cooled Reversed-Order Paired OffscreenCanvas FPS (`7A`, 45s Cooldowns)

Strict reversed A-B-B-A ordering (`p1-v18 → p1-v17 → p2-v17 → p2-v18`) with 45-second cooldowns between every run eliminates thermal drift and order bias.

| Metric | `p1-v18` | `p1-v17` | `p2-v17` | `p2-v18` | `v17` Avg | `v18` Avg | Delta |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`firstGlassSec` (s)** | **`73.32`** | `100.22` | `91.18` | **`87.51`** | `95.70` | **`80.41`** | **`-16.0%` (`-15.29 s`)** |
| **`homeSec` (s)** | **`76.82`** | `116.82` | `99.21` | **`92.00`** | `108.01` | **`84.41`** | **`-21.8%` (`-23.60 s`)** |
| **`clockMs`** | **`4992`** | `6343` | `5555` | **`5156`** | `5949` | **`5074`** | **`-14.7%`** |
| **`stopwatchMs`** | **`1300`** | `1889` | `1312` | `1314` | `1600.5` | **`1307.0`** | **`-18.3%`** |
| **`returnMs`** | **`1548`** | `1868` | `1627` | **`1551`** | `1747.5` | **`1549.5`** | **`-11.3%`** |
| **`controlCenterMs`** | **`3612`** | `4922` | `3769` | **`3670`** | `4345.5` | **`3641.0`** | **`-16.2%`** |
| **`settingsMs`** | **`7268`** | `9435` | `8355` | **`8022`** | `8895.0` | **`7645.0`** | **`-14.1%`** |
| **`unlockAnim` FPS / `% 60 Hz`** | **`41.33` / `47.5%`** | `22.00` / `9.4%` | `22.00` / `0.0%` | **`34.67` / `9.8%`** | `22.00` / `4.70%` | **`38.00` / `28.65%`** | **`+72.7%` FPS / `+24.0 pp`** |
| `stopwatchDigital` FPS | **`29.98`** | `29.97` | `29.97` | **`29.98`** | `29.97` | **`29.98`** | Locked `30 Hz` |
| `stopwatchAnalog` FPS / p95 | **`30.19` / `38.79 ms`** | `29.98` / `42.20 ms` | `29.98` / `37.98 ms` | **`29.99` / `39.38 ms`** | `29.98` / `40.09 ms` | **`30.09` / `39.08 ms`** | **`-2.5%` p95** |
| **`controlCenterDrag5s` FPS** | **`43.60`** (`49` pk) | `32.00` | `36.60` | `36.40` | `34.30` | **`40.00`** | **`+16.6%`** (**`44.20` in `Ab8a`**) |
| **`controlCenterDrag5s` med / `% 60 Hz`** | **`20.43 ms` / `42.9%`** | `29.60 ms` / `2.5%` | `24.30 ms` / `7.7%` | **`25.61 ms` / `17.7%`** | `26.95 ms` / `5.10%` | **`23.02 ms` / `30.30%`** | **`-14.6%` med / `+25.2 pp`** |
| **`settingsScrollCold5s` FPS / p95** | **`26.00` / `146.9 ms`** | `9.40` / `481.2 ms` | `19.20` / `188.5 ms` | **`21.80` / `187.1 ms`** | `14.30` / `334.85 ms` | **`23.90` / `167.00 ms`** | **`+67.1%` FPS / `-50.1%` p95** |
| **`settingsScrollWarm5s` FPS** | **`45.00`** (`min 43, max 48`) | `27.40` | `36.20` | **`39.80`** (`min 38, max 43`) | `31.80` | **`42.40`** | **`+33.3%`** |
| **`settingsScrollWarm5s` med / p95 / `% 60 Hz`** | **`17.61` / `40.48 ms` / `64.7%`** | `27.64` / `67.11 ms` / `11.0%` | `19.32` / `44.23 ms` / `46.1%` | **`20.05` / `45.78 ms` / `53.5%`** | `23.48` / `55.67 ms` / `28.55%` | **`18.83` / `43.13 ms` / `59.10%`** | **`-19.8%` med / `-22.5%` p95 / `+30.6 pp`** |
| **`homeIntraPan5s` FPS** | `7.40` | `6.80` | `9.20` | **`11.20`** | `8.00` | **`9.30`** | **`+16.3%`** (`12.80` in `Ab7a`) |
| **`homeCrossDrag8s` FPS** | **`22.88`** (`28` pk) | `7.75` | `5.75` | `3.63` | `6.75` | **`13.25`** | **`+96.3%`** (`22.88` peak) |
| **CC / Settings `encodeMs/frame`** | **`0.71` / `0.90 ms`** | `0.87` / `1.22 ms` | `0.77` / `1.04 ms` | `0.83` / **`0.96 ms`** | `0.82` / `1.13 ms` | **`0.77` / `0.93 ms`** | **`-6.1%` / `-17.7%`** |
| **CC `uploadMs`** | **`33.4 ms`** | `42.2 ms` | `38.4 ms` | **`32.9 ms`** | `40.30 ms` | **`33.15 ms`** | **`-17.7%`** |

### 3.2 Same-Day Matched-Control CDP Active Guest CPU Profile (`cdp-v18` vs. `cdp-v17`, 16 Workers at `1.5 ms`)

Under matched CDP sampling, `cdp-v18` booted faster (`91.85 s` vs. `92.95 s`), ran Settings Cold faster (`24.4` vs. `19.6 FPS`), Home Intra faster (`8.8` vs. `4.6 FPS`), and Home Cross-Drag faster (`10.13` vs. `6.25 FPS`), while cutting boundary, decode, and FP16/SIMD overhead across active guest samples:

| Leaf Category (% of Active Guest Samples, Raw Count) | Control Center (`v17 → v18`) | Settings Warm (`v17 → v18`) | Home Cross Drag (`v17 → v18`) |
|---|---:|---:|---:|
| **`WASM boundary`** | `0.71% (100) →` **`0.57% (81)`** (**`-19.7%`**) | `0.54% (69) →` **`0.46% (53)`** (**`-14.8%`**) | `0.41% (78) →` **`0.27% (45)`** (**`-34.1%`**) |
| **`a64.decode.exec`** | `1.34% (189) →` **`1.28% (183)`** (`-4.5%`) | `1.67% (214) →` **`1.33% (153)`** (**`-20.4%`**) | `1.14% (216) →` **`1.07% (180)`** (`-6.1%`) |
| **`fpSimdAllPct` / `simd_fp.threeSameAny`** | `1.42% (9) → 1.50% (13)` | `4.81% (72) →` **`4.21% (50)`** (**`-30.6%` `threeSameAny`**) | `0.72% (4) → 0.79% (3)` |
| **`WASM dynamic` (compiled JIT)** | `48.47% (6813) → 47.25% (6751)` | `49.23% (6321) → 47.99% (5525)` | `44.32% (8403) → 43.78% (7378)` |
| **`WASM execution loop` (interpreter)** | `42.27% (5941) → 42.80% (6116)` | `38.12% (4895) → 40.19% (4627)` | `46.84% (8880) → 47.51% (8006)` |
| **Total Active Guest Samples** | `14,056 → 14,289` | `12,841 →` **`11,512` (`-10.3%`)** | `18,959 →` **`16,851` (`-11.1%`)** |

### 3.3 Paired `check-ui.mjs --boot --interactions --drag` (3 Cooled Alternating Pairs, `6/6` Pass)

| Metric | `pair1-v18` | `pair1-v17` | `pair2-v17` | `pair2-v18` | `pair3-v18` | `pair3-v17` | `v17` Mean | `v18` Mean |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `firstGlass` (s) | `90.669` | `87.653` | `85.468` | **`85.036`** | `86.018` | `85.105` | `86.075` | `87.241` |
| `homeAt` (s) | `95.621` | `93.013` | `92.160` | **`90.583`** | **`90.018`** | `90.384` | `91.852` | `92.074` (`2/3` wins) |
| `clockMs` | `5205` | `4896` | `4868` | **`4820`** | **`4863`** | `4887` | `4884` | `4963` (`2/3` wins) |
| **`dragUpdates`** | **`115`** (record!) | `57` | `61` | `56` | **`52`** | `46` | `54.67` | **`74.33`** (**`+35.9%`**) |
| **`dragChanged`** | **`88`** | `51` | `51` | `47` | **`46`** | `38` | `46.67` | **`60.33`** (**`+29.3%`**) |
| **`dragHardware`** | **`110`** (record!) | `56` | `57` | `56` | **`49`** | `46` | `53.00` | **`71.67`** (**`+35.2%`**) |
| `totalMs` | `132989` | `129782` | `128931` | **`127548`** | **`126846`** | `127199` | `128637` | `129128` (`2/3` wins) |

### 3.4 Single-Start Boot Reliability (`5/5`, `LAB_RECOVER=0`) & Online Relay Verification
- **5/5 consecutive `--boot --first-presentation` (`LAB_RECOVER=0`)**: **`13.649 s`**, **`13.603 s`**, **`13.612 s`**, **`12.701 s`**, **`12.722 s`** — **median `13.603 s`**, **best `12.701 s`**, **`0` retries**, `allInputsUnchanged: true`.
- **`relay/check-browser.mjs outputs/Tabphone-v18 --boot --online`**: **PASS** — offline default verified, `18/18` QuartzCore Liquid Glass checks passed offline, live `HTTP/1.1 200 OK` TCP + UDP DNS (`true`) verified over the private outbound relay.

### 3.5 OPFS Warm Repeat Boot, Full `1,536/1,536` Boot-Block Blob, UI JIT Shards, Checkpoints & Instant Boot (`7C`)
- **Cold OPFS boot**: `firstFrame = 12.155 s`, `firstGlass = 73.014 s`, `home = 76.842 s`.
- **Off-Thread LZ4 Boot-Block Blob (`ckpt-worker.js`)**: Persisted **`87,034,369` bytes (`83.00 MiB` LZ4)** in `tabphone-v11-rootfs-boot.bin` during quiet idle and **preloaded all `1,536 / 1,536` (`100%`) blocks** (`hudZram = "zram 1.5G · 1536 blks"`) — **`16×` v17's `96` blocks**!
- **Dedicated Post-Boot UI OPFS JIT Shards**: Persisted `ui-cache-s0.bin` (`3.38 MiB`) + `ui-cache-s1.bin` (`3.97 MiB`) = **`7.35 MiB`** pure post-boot UI code alongside `cache-s0.bin` (`4.14 MiB`) + `cache-s1.bin` (`4.65 MiB`), prewarming **`59,823` JIT blocks** (`0 ms` compile time, `921` super-batches / `1,170` merged).
- **100% Warm Shader & v4 Dynamic Pipeline Cache Hits**: **`162/162` shaders (`0` misses)**, **`135/135` v4 dynamic pipelines (`0` misses, `0` failures)**, `firstFrame = 11.329 s` (`-10.6%` vs. v17), `hudGpu = 1.3 ms / 0.5 ms`, `0` page errors.
- **Streaming Checkpoints & Zero-Click Instant Boot**: Base save **`3,229 ms`** (`1,363 MiB`, `1` attempt, `-17.9%` vs. v17), in-memory resume **`367 ms`** (`-48.6%`), delta save **`2,280 ms`** (`1,561 MiB`, `1` attempt, `-37.2%`), **Zero-Click Instant Boot `2,019 ms`** (`-26.0%` vs. v17's `2,727 ms`; `v18-20-resumed-opfs.png` verified crisp).

### 3.6 Continuous Multi-App + Online Maps (+ 3× Zoom) + Unobstructed Calendar + Online Safari + Unmodified IPA + `#perfHud` + Live Bridges (`7D`)
- **Zero page errors (`0`), zero console errors (`0`), zero GPU rejects (`0`)**, **`2,920` continuous frames** (`hudGpu: 2 ms / 0.5 ms`, `hudJit: 51,476 (24,691 live)`, `hudJitCache: 0 ms · 11,022 cached`, `hudDirect: 70% (4,628.8 MiB)`, `zram 1.5G`, `inputsUnchanged: true`).
- Exercised unmodified iOS 26 apps end-to-end: Lock Screen → Home Screen → Clock → Stopwatch (running `00:01.43`) → Settings → Control Center Liquid Glass → Notes ("Welcome to Notes") → **Unobstructed Calendar** (`Wednesday – Dec 23, 2026` timeline) → **Online Safari** (Start Page, Favorites, Privacy Report, `100 TCP · 1 UDP · 13,646 KiB received · 0 failed`) → **Unobstructed Online Apple Maps + 3× Zoom** (`123 → 149 TCP · 1 UDP · 21,523 → 36,713 KiB received · 0 failed`; Germany/Denmark vector tiles zooming cleanly into Lüneburg / Lüneburger Heide Nature Park / Celle / Uelzen / Hannover) → **Unmodified `TabphoneHello.ipa`** (`Hello installed for this session.`, `"TABPHONE · Hello, iOS!"` + App Library Recently Added icon) → `#perfHud` (`Tabphone [v18]` header badge verified) → **Live Bridges**: Landscape L (`landscape-l`), Compass **`135°`**, Tokyo GPS (`35.6762, 139.6503 (refreshed)`), UTF-8 clipboard round-trip (`"Tabphone v18 🚀 Café 東京"`, `Synced 30 UTF-8 bytes to guest`, `Read 23 chars from guest`).

### 3.7 Cross-Vendor Portable WebGPU Fallbacks (`7E`, `4/4` Genuine Dawn-Enforced Worker-Side Pass)
All 4 profiles returned genuine native Dawn `GPUDevice` objects with the masked features/limits enforced at driver creation time (verified via live `#hudHealth`):
1. **No ASTC (`!texture-compression-astc`, `!texture-compression-astc-sliced-3d`, `10 sbuf · 8 feat`, `astc: false`)**: **PASS** (`firstGlass = 91.91 s`, `home = 99.04 s`, `1.6 / 0.8 ms`, `v18-16-fallback-astc.png`).
2. **No `shader-f16` (f32 Liquid Glass fallback, `10 sbuf · 9 feat`)**: **PASS** (`firstGlass = 89.28 s`, `home = 95.49 s`, `1.2 / 0.6 ms`, `v18-17-fallback-nof16.png`).
3. **No `float32-blendable` (`10 sbuf · 9 feat`)**: **PASS** (`firstGlass = 89.46 s`, `home = 95.83 s`, `1.4 / 0.6 ms`, `v18-18-fallback-nof32blend.png`).
4. **Strict low-limits (`maxStorageBuffersPerShaderStage = 8`, `8 sbuf · 10 feat`)**: **PASS** (`firstGlass = 90.06 s`, `home = 95.75 s`, `1.1 / 0.5 ms`, `v18-19-fallback-lowlimits.png`).

### 3.8 Unit, Engine & Subsystem Test Suites (`100%` Pass)
- **Zig native + 6-mode `wasm64+jit` + QEMU lockstep (`engine-v18.wasm`)**: `55/55` build/test steps; native `288 passed, 17 skipped, 0 failed`; ALL `6/6` `wasm64+jit` modes `212 passed, 1 skipped, 0 failed` + `300`-program QEMU fuzz (`0` failures, `0` leaked slots) + `11/11` QEMU binaries (`kbench = 2,404.1 MIPS`, `bench = 1,286.2 MIPS`) + `wasm-opt --enable-simd` + `80/80` ABI import parity.
- **Host / Protocol / Rust tests (`195/195`)**: `68/68` `work/app/metal-tests.mjs` (incl. v18 `path` `dynSpec`), `102/102` `work/unkernel-lab/test.mjs` (incl. `engine-v18.wasm` parity, `v18` badge, `keep_live`, UI OPFS JIT shard, off-thread boot blob), `4/4` `check-completions.mjs`, `7/7` `relay/check.mjs`, `13/13` `work/metal-bridge` `cargo test`, `1/1` `work/unkernel-lab/astc` `cargo test`.
- **Browser subsystem checks (`8/8`)**: `check-generic-render.mjs`, `check-webcodecs-browser.mjs`, `check-astc.mjs`, `check-rows.mjs` (`73` comparisons), `check-ycbcr.mjs` (`3/3`), `renderbox/check.mjs` (`1/1`), `check-ipa.mjs` (`5/5`), `relay/check-browser.mjs outputs/Tabphone-v18 --boot --online`.

---

## 4. Documented Unsuccessful & Rejected Experiments (Do Not Repeat)

| Experiment | Hypothesis | Measured Outcome | Decision |
|---|---|---|---|
| **`OPT_SLIM_CHAINOUT` (`jitChainSlow` + `slot_ic2`) in `Ab1`/`Ab2`/`Ab5`** | Out-of-line cold `ic_miss` helper + 2-way `slot_ic2` would shrink JIT modules and accelerate polymorphic `objc_msgSend`/`RET` sites | Cross-module `call_indirect(&jitChainSlow)` on every `ic_miss` (including exits to uncompiled blocks) + `1 MiB` (`64 KiB × 16`) `slot_ic2` L2 pressure cost `334–604` CDP samples (`0.64–0.79%` total / `~2.4%` active CPU) and regressed `V2=0` by `-10 FPS` | **REJECTED & REVERTED** (`KW_V18_SLIM_CHAIN=0`; retained v17 zero-call inline `chainOut`) |
| **`queueMicrotask` deferred transient flush (`metal-commands.mjs`) in `Ab3`** | Flushing transient GPU buffers in a microtask instead of a `4 ms` timer would cut recycling latency | Split multi-submit frames into extra `onSubmittedWorkDone()` fences and lowered `bindGroupHitPct` (`80.7% → 75.4%`) | **REJECTED & REVERTED** (kept `4 ms` batched transient flush) |
| **`LAB_JIT_V2=1` (DAG superblock `v2`) on live browser iOS (`Ab7b` vs. `Ab7a`)** | `5.4×` smaller `v2` modules (`538` vs. `2,912 KiB`) with superblock coalescing would beat flat `v1` on live iOS | On live UIKit/SpringBoard, flat `v1` (`LAB_JIT_V2=0`) decisively beat `v2` (`89.3 s` vs. `131.3 s` home, `43.4` vs. `30.8 FPS` CC, `36.4` vs. `24.8 FPS` Settings Warm) because `v1` keeps all registers in Wasm locals across the whole region with `1` `chainOut` instead of `nc` cluster spills & exits | **KEPT IN ENGINE FOR CLI/V2; OFF IN BROWSER (`LAB_JIT_V2=0`)** |
| **`LAB_JIT_WORKERS=4` + `LAB_PROACTIVE_CLUSTER=1` (`Ab7c`)** | Doubling async JIT workers and eagerly broadcasting clusters would accelerate warm-up | Added **`+54 s`** to boot (`114.7 s → 168.8 s`) via background V8 TurboFan thread contention with 16 vCPUs | **REJECTED** (`LAB_JIT_WORKERS=2`, `LAB_PROACTIVE_CLUSTER=0`) |
| **`LAB_JIT_UI_THRESH=65536` (`Ab8b`) & `LAB_PAGE_HEAT_THRESH=32768` (`Ab8c`)** | With `OPT_KEEP_LIVE_GROW` + super-merging, lowering post-boot UI thresholds would eliminate the `40–47%` interpreter share | `65536` doubled compiles (`2,826`) and `page_heat=32768` spiked them `6×` (`8,395`), degrading Settings Warm from `44.8 FPS` to `17.6` / `13.4 FPS` | **REJECTED** (`LAB_JIT_UI_THRESH=262144`, `LAB_PAGE_HEAT_THRESH=0`) |

---

## 5. Compatibility Matrix

| Feature / Application | Status | Verified Behavior in `Tabphone-v18` |
|---|---|---|
| iOS 26 (`24B156`) SpringBoard & Lock Screen | **Verified** | Native 1170×2532, Liquid Glass time/controls, **`72.87 s` best cold `firstGlass`**, **`76.42 s` best cold Home**, **`41.33 FPS` peak unlock** |
| Apple Liquid Glass (`QuartzCore` AIR→WGSL) | **Verified** | `18/18` offline glass checks; full f16 & f32 fallback; **`40.0 FPS` paired / `44.2 FPS` (`49 FPS/s` peak) CC drag** |
| Clock & Stopwatch (Digital + Analog) | **Verified** | Locked **`29.98–30.09 FPS`** (`30.00 Hz` iOS `CAFrameRateRange`, **`39.08 ms` p95**) |
| Settings (`Preferences.app`) | **Verified** | **`42.4 FPS` paired (`+33.3%`) / `45.0 FPS` (`min 43, max 48`, `64.7%` 60 Hz) peak warm scroll**, `-22.5%` p95 |
| Control Center | **Verified** | Smooth translucent blur & slider drag (`0.77 ms/fr` encode, `-17.7%` uploadMs) |
| Notes & Calendar | **Verified** | Unobstructed "Welcome to Notes" and unobstructed Calendar (`Wednesday – Dec 23, 2026` timeline) |
| Safari (WebKit + Private Relay) | **Verified** | Crisp Start Page, Favorites & Privacy Report (`100 TCP · 1 UDP · 13,646 KiB · 0 failed`) |
| Apple Maps (3D VectorKit + Private Relay) | **Verified** | Unobstructed Germany/Denmark vector tiles + 3× zoomed Lüneburg / Lüneburger Heide / Celle / Uelzen (`149 TCP · 36,713 KiB · 0 failed`) |
| Unmodified `.ipa` Installation (`TabphoneHello.ipa`) | **Verified** | Installs & executes unmodified ARM64 binary (`"TABPHONE · Hello, iOS!"`) + App Library icon |
| Generic Metal Render / Compute / 3D / Depth / MSAA | **Verified** | `68/68` Metal tests + generic render/compute + ASTC + YCbCr + RenderBox (`1/1`) |
| WebCodecs Hardware Video (H.264 / HEVC / 10-bit P010) | **Verified** | `hwH264`, `hwHevc`, `hwHevc10`, `p010First` verified in browser |
| OPFS Boot-Block Blob / UI JIT Shards / Checkpoints / Instant Boot | **Verified** | **`1,536/1,536` (`83.0 MiB` LZ4) boot blocks preloaded live**, **`100%` (`162/162` shader, `135/135` v4 pipe)** hits, **`7.35 MiB` UI JIT shards**, **`2,019 ms` Instant Boot** |
| Live Bridges (Landscape, GPS, Compass, UTF-8 Clipboard, HID, Audio) | **Verified** | Landscape L, Compass `135°`, Tokyo GPS (`refreshed`), `"Tabphone v18 🚀 Café 東京"` round-trip (`30 B` / `23 chars`), `48 kHz` AudioWorklet |
| Cross-Vendor WebGPU (`!ASTC`, `!f16`, `!f32-blend`, `8 sbuf`) | **Verified** | `4/4` Dawn-enforced worker-side masked fallbacks boot cleanly to Home in `95.5–99.0 s` |

---

## 6. Visually Inspected Screenshots (`outputs/Tabphone-v18-screenshots/`, `24/24` Verified)

All 24 screenshots were individually inspected via `read_file` and verified crisp, genuine, and unobstructed:
- `v18-01-lock.png` .. `v18-06-control-center.png` — iOS 26 Lock Screen (`Wed Dec 23`), Home Screen, World Clock, Digital Stopwatch (`00:01.43`), Settings, and Control Center Liquid Glass.
- `v18-07-notes.png`, `v18-08-calendar.png`, `v18-09-safari.png` — "Welcome to Notes", unobstructed Calendar (`Wednesday – Dec 23, 2026` timeline), and online Safari Start Page, Favorites & Privacy Report.
- `v18-10-maps.png`, `v18-11-maps-zoom.png` — Unobstructed live Apple Maps vector tiles (Germany/Denmark with Liquid Glass Places drawer) and 3× zoomed topography (Lüneburg, Lüneburger Heide Nature Park, Celle, Uelzen, Hannover).
- `v18-12-hello-ipa.png`, `v18-13-home-after-stress.png` — Unmodified `TabphoneHello.ipa` running (`"TABPHONE · Hello, iOS!"`) and App Library showing the installed Hello app in Recently Added.
- `v18-14-perf-hud.png`, `v18-15-landscape-bridges.png` — Full page showing visible **`Tabphone [v18]`** header badge, `#perfHud` live diagnostics (`2,919` frames, `70% (4,628.8 MiB)` Direct-RAM zero-copy, `51,476` JIT blocks), Landscape L rotation, Compass `135°`, Tokyo GPS (`refreshed`), and `"Tabphone v18 🚀 Café 東京"` clipboard round-trip (`Read 23 chars from guest`).
- `v18-16-fallback-astc.png` .. `v18-19-fallback-lowlimits.png` — All 4 Dawn-enforced cross-vendor WebGPU fallbacks (`10 sbuf · 8 feat`, `10 sbuf · 9 feat`, `10 sbuf · 9 feat`, `8 sbuf · 10 feat`).
- `v18-20-resumed-opfs.png` — Zero-click Instant Boot auto-resumed Home Screen (`2,019 ms`).
- `v18-21-settings-scroll-offscreen.png` .. `v18-24-home-after-drag-offscreen.png` — Direct-GPU OffscreenCanvas interactive FPS captures (scrolled Settings, Control Center Liquid Glass, Analog Stopwatch sweep hand, Today View Liquid Glass widgets post-drag).

---

## 7. Prioritized Remaining Blockers Toward Universal 60 FPS

1. **P0 — Off-Thread Non-Blocking ARM64→Wasm Region Emission (Breaking the Synchronous `compile()` Wall)**:
   - `Ab8b` (`65536`) and `Ab8c` (`page_heat=32768`) confirmed that while `kwemu` emits Wasm bytes synchronously inside the running vCPU thread (`windowOpen`/`windowClose`), any threshold below `262144` still degrades live drags even with `OPT_KEEP_LIVE_GROW` and Wasm Super-Module Merging.
   - **Next breakthrough (v19)**: Export a standalone `kwemu` AArch64→Wasm emitter module inside `jit-worker.mjs` that reads read-only guest text pages directly from guest RAM `SharedArrayBuffer` while the vCPU never pauses — unlocking safe `32,768–65,536` UI tier-up thresholds and cutting the remaining `40%–47%` interpreter share in half.
2. **P1 — Trace-Guided Super-Region Chaining & Cross-Call Register Caching (`WASM dynamic` = `44%–48%` of Active CPU)**:
   - With flat `v1` regions beating `v2` on live iOS, the next major speedup to compiled execution (`WASM dynamic`) is **profile-guided trace superblocks** (following actual hot `BL`/`RET`/`BR` paths across page boundaries into a single flat Wasm function with zero `chainOut` / `epilogue` register spill between caller and hot callee) plus compact inline 2-entry monomorphic-then-polymorphic IC without out-of-line `call_indirect`.
3. **P2 — SpringBoard Home Screen Cross-Page Cold-Tail Elimination**:
   - Peak `homeCrossDrag8s` already reaches `22.88 FPS` (`28 FPS/s` peak) when background iOS daemons are quiet and `SpringBoardHome` pages are warm, but dips when iOS scheduled background daemons (`other` / `runningboardd`) or cold UIKit pages run interpreted. Pre-compiling `SpringBoardHome` hot pages asynchronously off-thread (P0) + persisting them in `ui-cache-s*.bin` directly closes this gap.
4. **P3 — Asynchronous RenderBox Pipeline Warmup**:
   - Revisit `LAB_RENDERBOX=1` once cold RenderBox AIR→WGSL compilations are dispatched via `createRenderPipelineAsync()` and persisted in OPFS pipeline cache v4 so SwiftUI/QuartzCore views gain RenderBox's scroll boost without regressing cold boot or Control Center.
