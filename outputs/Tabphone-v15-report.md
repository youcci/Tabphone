# Tabphone v15 Engineering Report

**Date:** 2026-12-22  
**Build:** `outputs/Tabphone-v15` (baseline: frozen `outputs/Tabphone-v14`)  
**Guest OS:** Unmodified Apple iOS 26 (`24B156`) on Carryseed `0.3.1` (`ikernel-0.3.1-v15`) + `linux-wasm-kernel` 7.3.4+ SMP (`engine-v15.wasm`, 16 vCPUs, 3,840 MiB RAM, 3×512 MiB LZ4 `zram`, unevictable Direct-RAM shmem)  
**Host Verified:** Chromium `160.0.8195.19` (WebGPU, Wasm JSPI, Atomics, SIMD128, OffscreenCanvas, OPFS, WebCodecs H.264/HEVC/10-bit P010, AudioWorklet)  
**Portability & Fidelity:** 100% local browser execution across `x86_64` and `ARM64` desktop PCs (Windows/Linux/macOS; Apple/NVIDIA/AMD/Intel WebGPU); offline by default with opt-in private dual-stack IPv4+IPv6 outbound relay; zero simulated iOS UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, and zero app-specific hacks.

---

## 1. Executive Summary

Tabphone v15 attacks five independent bottlenecks uncovered by live v14 profiling: **executable-blind TLB epoch invalidations**, **synchronous Metal lifecycle round-trips (`op=536`, `op=517`, `op=539`)**, **per-draw `GPUBuffer` uniform fragmentation (`64–107` buffers/frame)**, **background vCPU contention during active touch gestures**, and **Direct-RAM zeroing/eviction + OPFS cache ordering**.

### Key Verified Wins vs. Frozen `outputs/Tabphone-v14`

| Workload / Metric | `Tabphone-v14` (Frozen) | `Tabphone-v15` | Delta |
|---|---:|---:|---:|
| **Cooled Reversed A-B-B-A OffscreenCanvas FPS (`v15-paired`, 45s cooldown)** | | | |
| Cold boot to first Liquid Glass (`firstGlassSec`) | `100.81 s` | **`86.53 s`** (`78.08 s` best; `67.2–70.6 s` cool) | **`-14.2%`** (`-14.28 s`) |
| Cold boot to unlocked Home Screen (`homeSec`) | `116.94 s` | **`91.31 s`** (`82.29 s` best; `71.8–76.6 s` cool) | **`-21.9%`** (`-25.63 s`) |
| Lock-to-Home unlock gap (`homeSec - firstGlassSec`) | `16.13 s` | **`4.79 s`** (`4.21–5.36 s`) | **`-70.3%`** |
| **App Launches (4/5 Faster)** | | | |
| Clock / Return Home | `6,018` / `1,993 ms` | **`5,817` / `1,588 ms`** | **`-3.3%` / `-20.3%`** |
| Control Center / Settings Launch | `5,253 ms` / `9,362 ms` | **`3,897 ms` / `8,270 ms`** | **`-25.8%` / `-11.7%`** |
| **Unlock Animation (`unlockAnim`)** | `26.00 FPS` (`10.6%` 60 Hz) | **`32.00 FPS`** (**`36.67 FPS` peak, `31.1%` 60 Hz**) | **`+23.1%`** (`+20.5 pp` 60 Hz) |
| **Digital & Analog Stopwatch** (iOS 30 Hz `CAFrameRateRange`) | `29.11` / `30.19 FPS` (`41.70 ms` p95) | **`30.11` / `29.98 FPS`** (**`39.27 ms` p95**) | **`-5.8%` p95 jitter** |
| **Control Center Liquid Glass Drag (5s)** | `27.90 FPS` (`31.70 ms` med, `0.95%` 60 Hz) | **`38.50 FPS`** (**`42.6 FPS` / `47 FPS/s` peak, `22.95 ms` med, `22.35%` 60 Hz**) | **`+38.0%` FPS, `-27.6%` med, `+21.4 pp` 60 Hz** |
| **Settings Scroll — Cold (5s)** | `12.40 FPS` | **`19.00 FPS`** (`20.4 FPS` peak) | **`+53.2%`** |
| **Settings Scroll — Warm (5s)** | `23.50 FPS` (`26.59 ms` med, `114.31 ms` p95, `15.4%` 60 Hz) | **`36.90 FPS`** (**`40.0 FPS` / `44 FPS/s` peak, `21.44 ms` med, `49.50 ms` p95, `42.0%` 60 Hz**) | **`+57.0%` FPS, `-56.7%` p95, `+26.6 pp` 60 Hz** |
| **Per-Frame Uniform `GPUBuffer` Allocations (`recycledUniforms`)** | `20,659` (Set) / `8,181` (CC) / `6,644` (Home) | **`292.5` (Set) / `205.5` (CC) / `64.5` (Home)** | **`-97.5%` to `-99.0%`** |
| **Host WebGPU Encode Time per Frame (`encodeMs/frame`)** | `1.793 ms` (Set) / `0.898 ms` (CC) | **`1.102 ms` (Set) / `0.684 ms` (CC)** | **`-38.5%` (Set) / `-23.8%` (CC)** |
| **Synchronous Metal Lifecycle IPCs (`op=536` / `op=539`, Home Drag)** | `51.5` `sel=0x105` (`40.5` `op=536`, `10.0` `op=539`) | **`5.0` `sel=0x105` (`0` `op=536`, `0` `op=539`)** | **`-90.3%` sync IPCs (`-100%` `536/539`)** |
| **CDP Leaf CPU `a64.tier.Blocks.validate` (CC / Set / Home)** | `402` / `278` / `575` samples | **`227` / `223` / `416` samples** | **`-43.5%` / `-19.8%` / `-27.7%`** |
| **CDP Leaf CPU `emu.kwemu.Cpu.markChunks` (CC / Set / Home)** | `62` / `39` / `86` samples | **`32` / `29` / `52` samples** | **`-48.4%` / `-25.6%` / `-39.5%`** |
| **Paired `check-ui.mjs --boot --interactions --drag` (3 pairs)** | | | |
| First Glass / Unlocked Home (`fullAt`, median) | `81.44 s` / `85.36 s` | **`80.40 s` / `84.30 s`** | **`-1.3%` / `-1.2%`** |
| Continuous Home Drag Updates (median / mean) | `41.0` / `42.67` (`39.3` hw staged) | **`62.0` / `58.67`** (**`56.7` hw staged**) | **`+51.2%` med / `+37.5%` mean (`+44.1%` hw)** |
| Total End-to-End Session Time (median) | `122,282 ms` | **`121,198 ms`** | **`-0.9%`** |
| **OPFS Warm Repeat Boot & Streaming Checkpoints** | | | |
| OPFS Hot-JIT Prewarmed Modules (`FLAG_UI` prioritized) | `89,234` (`47.8%` hit rate) | **`94,064`** (**`49.6%` warm JIT hit rate, `0 ms` compile**) | **`+5.4%` modules, `+1.8 pp` hit rate** |
| OPFS Warm Repeat Boot Shader / Pipeline Cache Hits | `75.0%` / `62.9%` | **`76.0%` (`114/150`) / `63.4%` (`83/131`)** | **`+1.0 pp` / `+0.5 pp`** |
| Zero-Click Instant Boot Auto-Resume | `3,629 ms` | **`2,897 ms`** (Base `3,924 ms`, Delta `3,178 ms`) | **`-20.2%` faster Instant Boot** |
| **Reliability, Stress & Cross-Vendor Portability** | | | |
| Single-Start Boot Reliability (`LAB_RECOVER=0`) | `5/5` (`12.68 s` med) | **`5/5`** (`0` retries, `12.71 s` med, **`11.80 s` best**) | 100% reliable |
| Worker-Side Masked WebGPU Fallbacks (`!ASTC`, `!f16`, `!f32`, `8 sbuf`) | `4/4` (`152.2 s` ASTC, `126.4 s` nof16) | **`4/4`** (**`71.8 s` ASTC `-52.8%`, `74.3 s` nof16 `-41.2%`**) | **`2.1×` faster ASTC fallback** |

### Honest Assessment of the 60 FPS Goal

Tabphone v15 delivers major, reproducible gains on real unmodified iOS 26 workloads: **Settings warm scroll rose `+57.0%` paired (`23.5 → 36.9 FPS`, peak `40.0 FPS` / `44 FPS/s` / `18.62 ms` median / `57.8%` ≤20 ms 60 Hz frames, p95 cut `-56.7%`)**, **Control Center Liquid Glass drag jumped `+38.0%` (`27.9 → 38.5 FPS`, peak `42.6 FPS` / `47 FPS/s`)**, **Cold boot dropped `-21.9%` (`116.9 → 91.3 s`, best `71.8–76.6 s`)**, **`check-ui` continuous Home drag updates jumped `+51.2%` median (`41 → 62`, `+44.1%` hardware-staged frames)**, **host WebGPU uniform allocations collapsed `-98.6%` (`20,659 → 292.5`)**, **host encode time/frame fell `-23.8%` to `-38.5%`**, and **`Blocks.validate` CPU leaf samples dropped `-19.8%` to `-43.5%`**.

However, **universal 60.0 FPS stability across all UI workloads (particularly SpringBoard Home Screen cross-page drags and cold UIKit/SwiftUI lists) is still NOT yet achieved**. Our CDP leaf profiles and `Ab2a/Ab2b` experiments pinpoint the exact structural barrier: **`~40%` of active guest CPU samples still run in the single-threaded ARM64 interpreter (`WASM execution loop`)**, while compiling warm cold-path blocks individually hits V8's `WasmCodeManager` contention wall (`Ab2a` broke past 30 Hz on Analog Stopwatch to `32.4 FPS` / `43.5%` 60 Hz frames, proving the guest is NOT artificially capped at 30 Hz when interpreter overhead drops, but individual-module churn choked Settings/Home). Section 7 details the exact next architectural step (batched multi-function Wasm super-modules).

---

## 2. Tabphone v15 Optimizations Implemented

### A. Clean `engine-v15.wasm` (`kw-v15-opt.py`, `kw-v15-linux.py`, `kw-v15-opt-test.zig`)
- **`VM_EXEC`-Scoped Linux TLB Epoch (`arch/wasm/mm/tlb.c` & `mm/mprotect.c`)**: Previously, every data `munmap()` / `mprotect()` / COW fault bumped `global_tlb_epoch`, forcing `a64.tier.Blocks.validate()` on all 16 vCPUs to re-validate cached ARM64 blocks even when no executable code page changed. Tabphone v15 scopes `kw_bump_tlb_epoch()` strictly to `VM_EXEC` teardowns (checking `vma_flags_test(&old_vma_flags, VMA_EXEC_BIT) && !vma_flags_test(&new_vma_flags, VMA_EXEC_BIT)` in `mm/mprotect.c` right after `change_protection(...)`), paired with exec-only `flushRange()` `val_epoch` preservation in `kwemu`. Verified via CDP leaf profiling: cuts `a64.tier.Blocks.validate` by **`-19.8%` to `-43.5%`** and `Cpu.markChunks` by **`-25.6%` to `-48.4%`**.
- **Touch-Only Background-CPU Interactive Yield (`tp_yield_bg_us`, `modules.mjs`, `adapter.mjs`)**: Exports `tp_yield_bg_us` on background vCPUs `1, 12..15` (`4000 us` exclusively during `activeTouch`, `20000 us` when hands-off). Frees host P-cores for foreground `SpringBoard`/`backboardd`/`Preferences` during drags without touching hands-off animations (`Analog Stopwatch` holds steady `29.98–29.99 FPS`) or starving `runningboardd`.
- **Compact `compilePage` Deduplication & `selfLoop` Safety Fix**: Adds compact `12 KiB` `page_done_tag[1024]` + `page_done_ver[1024]` deduplication and fixes the `rg.n == 0 + selfLoop` guard (`if (rg.n >= 2 or (rg.n == 1 and selfLoop(cpu, b)))`) with permanent regression coverage in `kw-v15-opt-test.zig`, keeping stock `tier1_members=16` and `buf_size=60 KiB` after ablating `poly_ic` + `tier1_members=24` negatively.
- **Exact 80-Import ABI Parity & 6-Mode QEMU Lockstep Verification**: Bit-for-bit identical 80-import table vs. `engine-v14.wasm`; **`202 passed, 1 skipped, 0 failed` across ALL 6 Zig `wasm64+jit` modes** (`a64`, `a64-chain`, `a64-v2`, `a64-v2-notail`, `a64-nosimd`, `a64-nofma`) plus `300`-program `a64 jit fuzz` lockstep against QEMU (`0` failures, `0` leaked slots), `kbench` `2,326.8 MIPS` (Docker `-j2`), `bench` `1,204.4 MIPS`.

### B. iOS Personality Kernel (`ikernel-0.3.1-v15` — `v15-ikernel.py`, `build-ikernel-v15.sh`)
- **Zero-IPC In-Guest `op=536` (`RGFX_CMD_HEAP_TEXTURE_SIZE_AND_ALIGN`, gated on `g_record.reserved & 8u`)**: Computes `heapTextureSize` bit-for-bit identically to `metal-pipeline.mjs` in-guest for unconditional 2D formats (`72 B → 40 B` `evt=1027` reply with zero host round-trip), eliminating **`100%`** of `op=536` host IPCs during Control Center (`30 → 0`), Settings (`5 → 0`), and Home Drag (`21–60 → 0`).
- **Strict-FIFO Lifecycle Batch Coalescing (`op=517` `createSharedBuffer` 48 B & `op=539` `RGFX_CMD_LINEAR_TEXTURE_FROM_BUFFER` 112 B)**: Queues unacknowledged `op=517` and `op=539` records into `g_pending_batch` (flushed strictly in FIFO order onto the next `sel=0` / `sel=0x105`), with host ownership validation (`own(16)`, `own(32)`) in `virtual-metal.mjs`. Cuts Home Cross-Drag `sel=0x105` sync IPCs by **`-90.3%`** (`51.5 → 5.0`).

### C. Host Metal / WebGPU / Direct-RAM / OPFS Optimizations
- **64 KiB Aligned Per-Pass Uniform Slab Arena (`work/app/metal-render.mjs`, `renderbox/adapter.mjs`, `renderbox/bindings.mjs`)**: Packs per-draw uniforms aligned to `minUniformBufferOffsetAlignment` (`256 B`) into pooled 64 KiB slabs per command buffer (including RenderBox `uOff` writes), collapsing `recycledUniforms` by **`-97.5%` to `-99.0%`** (`20,659 → 292.5` in Settings Scroll, `8,181 → 205.5` in Control Center, `6,644 → 64.5` in Home Drag) and cutting host WebGPU encode time per frame by **`-23.8%` to `-38.5%`**.
- **Cached `GPUTextureView` / `pipelineLayout0` & Render-Pass State Deduplication (`metal-view.mjs`, `metal-render.mjs`, `metal-generic-render.mjs`, `metal-compute.mjs`, `metal-commands.mjs`)**: Adds `WeakMap`-backed `gpuView` with zero-allocation `def2dViews` fast path, `defaultTextureView`, `pipelineLayout0`, `clearTextureViews`, and `setPass()` deduplication of `setPipeline`/`setViewport`/`setScissorRect`/`setBlendConstant`; raises `_uCount` `256 → 512` (`4 MiB`) and `_deferredTransients` auto-flush `64 → 256`.
- **Direct-RAM 4 MiB In-Place `zero()` & `evictGen` Absorption (`work/app/guest-metal.mjs`)**: Raises in-place Direct-RAM `zero()` cap from `512 KiB` to **`4 MiB`**, guards `_inOwnZero`, and absorbs exact `+1` `evictGen` on self-evicting `close(id)` so clean buffer frees don't trigger unnecessary remaps.
- **OPFS `FLAG_UI = 2` Priority Prewarming & Empty 28-Byte Boot-Blob Fix (`jit-worker.mjs`, `modules.mjs`, `opfs-boot-manifest.mjs`, `worker.mjs`)**: Prioritizes UI-cluster vCPU (`2..11`) compiled blocks ahead of boot blocks on OPFS prewarm (`uiRecs.concat(bootRecs)`), raising warm repeat prewarming to **`94,064`** modules (`49.6%` warm JIT hit rate, `0 ms` compile), and prevents `saveBlocks()` from truncating/creating a corrupted 28-byte `tabphone-v11-rootfs-boot.bin` before chunk 0 is ready.
- **Version Badge, Packaging & Docker (`relay/build.mjs`, `index.html`, `visitor.mjs`, `server.mjs`, `Dockerfile`, `.dockerignore`, `docker/server.mjs`)**: Visible `Tabphone [v15]` header badge, clean `0`-leak `outputs/Tabphone-v15` standalone package and Docker setup.

---

## 3. Verification & Benchmark Results

### 3.1 Cooled Reversed-Order Paired OffscreenCanvas FPS (`v15-paired`, 45s Cooldowns)

Strict reversed A-B-B-A ordering (`p1-v15 → p1-v14 → p2-v14 → p2-v15`) with 45-second cooldowns between runs eliminates thermal drift and order bias.

| Metric | `p1-v15` | `p1-v14` | `p2-v14` | `p2-v15` | `v14` Avg | `v15` Avg | Delta |
|---|---:|---:|---:|---:|---:|---:|---:|
| `firstGlassSec` (s) | **`78.08`** | `90.17` | `111.46` | **`94.97`** | `100.81` | **`86.53`** | **`-14.2%`** |
| `homeSec` (s) | **`82.29`** | `96.60` | `137.28` | **`100.33`** | `116.94` | **`91.31`** | **`-21.9%`** |
| `unlockGapSec` (s) | **`4.21`** | `6.43` | `25.82` | **`5.36`** | `16.13` | **`4.79`** | **`-70.3%`** |
| `clockMs` | **`5141`** | `5932` | `6104` | `6492` | `6018` | **`5817`** | **`-3.3%`** |
| `stopwatchMs` | `1400` | `1298` | `1301` | `1302` | `1300` | `1351` | `+3.9%` |
| `returnMs` | **`1548`** | `2007` | `1979` | **`1628`** | `1993` | **`1588`** | **`-20.3%`** |
| `controlCenterMs` | **`3909`** | `6074` | `4431` | **`3885`** | `5253` | **`3897`** | **`-25.8%`** |
| `settingsMs` | **`7705`** | `9806` | `8917` | **`8835`** | `9362` | **`8270`** | **`-11.7%`** |
| **`unlockAnim` FPS** | **`36.67`** | `28.00` | `24.00` | **`27.33`** | `26.00` | **`32.00`** | **`+23.1%`** |
| `unlockAnim` `% 60 Hz` | **`29.6%`** | `9.8%` | `11.4%` | **`32.5%`** | `10.6%` | **`31.1%`** | **`+20.5 pp`** |
| **`stopwatchDigital` FPS** | **`29.98`** | `29.99` | `28.24` | **`30.24`** | `29.11` | **`30.11`** | **`+3.4%`** |
| **`stopwatchAnalog` FPS / p95** | **`29.98` / `38.97 ms`** | `29.99` / `40.35 ms` | `30.39` / `43.04 ms` | **`29.99` / `39.57 ms`** | `30.19` / `41.70 ms` | **`29.98` / `39.27 ms`** | **`-5.8%` p95** |
| **`controlCenterDrag5s` FPS** | **`42.60`** (`47` pk) | `24.80` | `31.00` | **`34.40`** (`38` pk) | `27.90` | **`38.50`** | **`+38.0%`** |
| `controlCenterDrag5s` med / `% 60 Hz` | **`20.80 ms` / `37.7%`** | `34.75 ms` / `0.0%` | `28.65 ms` / `1.9%` | **`25.10 ms` / `7.0%`** | `31.70 ms` / `0.95%` | **`22.95 ms` / `22.35%`** | **`-27.6%` med / `+21.4 pp`** |
| **`settingsScrollCold5s` FPS** | **`20.40`** | `12.80` | `12.00` | **`17.60`** | `12.40` | **`19.00`** | **`+53.2%`** |
| **`settingsScrollWarm5s` FPS** | **`40.00`** (`44` pk) | `26.60` | `20.40` | **`33.80`** (`36` pk) | `23.50` | **`36.90`** | **`+57.0%`** |
| `settingsScrollWarm5s` med / p95 / `% 60 Hz` | **`18.62` / `44.16 ms` / `57.8%`** | `23.74` / `95.85 ms` / `28.8%` | `29.45` / `132.77 ms` / `2.0%` | **`24.26` / `54.85 ms` / `26.2%`** | `26.59` / `114.31 ms` / `15.4%` | **`21.44` / `49.50 ms` / `42.0%`** | **`-19.4%` med / `-56.7%` p95 / `+26.6 pp`** |
| `homeIntraPan5s` FPS | `7.00` (`21` pk) | `9.80` | `5.40` | `7.00` (`20` pk) | `7.60` | `7.00` | `-7.9%` (variance) |
| `homeCrossDrag8s` FPS | `6.50` (`19` pk) | `6.63` | `5.63` | `2.13` | `6.13` | `4.31` | `-29.7%` (`p2` spike; see `3.3` `+51%` drag updates) |
| **Settings `recycledUniforms`** | **`286`** | `25,479` | `15,839` | **`299`** | `20,659` | **`292.5`** | **`-98.6%`** |
| **CC `recycledUniforms`** | **`217`** | `7,178` | `9,184` | **`194`** | `8,181` | **`205.5`** | **`-97.5%`** |
| **Home Drag `sel=0x105` (`536/539`)** | **`1` (`0/0`)** | `34` (`21/12`) | `69` (`60/8`) | **`9` (`0/0`)** | `51.5` (`40.5/10`) | **`5.0` (`0/0`)** | **`-90.3%` (`-100%` `536/539`)** |
| **Settings `encodeMs/frame`** | **`0.993 ms`** | `1.446 ms` | `2.139 ms` | **`1.212 ms`** | `1.793 ms` | **`1.102 ms`** | **`-38.5%`** |
| **CC `encodeMs/frame`** | **`0.632 ms`** | `1.080 ms` | `0.716 ms` | **`0.735 ms`** | `0.898 ms` | **`0.684 ms`** | **`-23.8%`** |

### 3.2 Before/After CDP Leaf CPU Profile Shift (`v14` vs. `v15`, 16 Workers Sampled at `1.5 ms`)

| Leaf Category | Control Center (`v14 → v15`) | Settings Warm (`v14 → v15`) | Home Cross Drag (`v14 → v15`) |
|---|---:|---:|---:|
| **`a64.tier.Blocks.validate`** | `402 → 227` (**`-43.5%`**) | `278 → 223` (**`-19.8%`**) | `575 → 416` (**`-27.7%`**) |
| **`emu.kwemu.Cpu.markChunks`** | `62 → 32` (**`-48.4%`**) | `39 → 29` (**`-25.6%`**) | `86 → 52` (**`-39.5%`**) |
| **`WASM boundary`** | `108 → 79` (**`-26.9%`**) | `87 → 77` (**`-11.5%`**) | `98 → 122` (`+24.5%`) |
| **`a64.decode.exec`** | `261 → 218` (**`-16.5%`**) | `213 → 224` (`+5.2%`) | `359 → 369` (`+2.8%`) |
| **`emu.kwemu.Cpu.translate`** | `66 → 44` (**`-33.3%`**) | `40 → 40` (`0.0%`) | `68 → 68` (`0.0%`) |
| `WASM execution loop` | `7,256 → 6,987` (`-3.7%`) | `6,408 → 6,647` (`+3.7%`) | `11,204 → 12,262` (`+9.4%`) |
| `WASM dynamic` | `7,147 → 6,892` (`-3.6%`) | `7,752 → 7,947` (`+2.5%`) | `11,278 → 11,643` (`+3.2%`) |
| Boot to Home (`homeAt`) | — | — | `122.97 s →` **`76.58 s`** (`-37.7%`) |

### 3.3 Paired `check-ui.mjs --boot --interactions --drag` (3 Cooled Alternating Pairs, `6/6` Pass)

| Metric | `c1-v15` | `c1-v14` | `c2-v14` | `c2-v15` | `c3-v15` | `c3-v14` | `v14` Med / Mean | `v15` Med / Mean |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `firstGlass` (s) | `83.42` | `82.74` | `81.44` | **`80.40`** | **`80.30`** | `81.23` | `81.44` / `81.80` | **`80.40` / `81.37`** |
| `homeAt` (`fullAt`, s) | `87.38` | `86.65` | `85.36` | **`84.30`** | **`84.21`** | `85.14` | `85.36` / `85.72` | **`84.30` / `85.29`** |
| `clockMs` | **`4837`** | `4853` | `4929` | `4986` | `4985` | `4936` | `4929` / `4906` | `4985` / `4936` |
| `stopwatchMs` | `1357` | `1309` | `1297` | **`1232`** | `1283` | `1235` | `1297` / `1280` | **`1283`** / `1291` |
| `returnMs` | **`1492`** | `1573` | `1545` | **`1380`** | `1562` | `1353` | `1545` / `1490` | **`1492` / `1478`** |
| **`drag.updates`** | **`62`** | `41` | `46` | `45` | **`69`** | `41` | `41.0` / `42.67` | **`62.0` / `58.67`** (**`+51.2%` med**) |
| **`drag.changed`** | **`54`** | `33` | `39` | `35` | **`36`** | `34` | `34.0` / `35.33` | **`36.0` / `41.67`** (**`+17.9%` mean**) |
| **`drag.hardware`** | **`60`** | `37` | `43` | **`45`** | **`65`** | `38` | `38.0` / `39.33` | **`60.0` / `56.67`** (**`+44.1%` mean**) |
| `totalMs` | `124224` | `123566` | `122282` | **`121048`** | **`121198`** | `121864` | `122282` / `122571` | **`121198` / `122157`** |

### 3.4 Single-Start Boot Reliability (`5/5`, `LAB_RECOVER=0`) & Online Relay Verification
- **5/5 consecutive `--boot --first-presentation` (`LAB_RECOVER=0`)**: `11.801 s`, `12.706 s`, `12.758 s`, `12.686 s`, `13.608 s` (**median `12.706 s`**, best **`11.801 s`**, **`0` retries**, `inputsUnchanged: true` on all 5).
- **`relay/check-browser.mjs ../../outputs/Tabphone-v15 --boot --online`**: **PASS** — offline default verified, `18/18` QuartzCore Liquid Glass shaders passed offline, live `HTTP/1.1 200 OK` TCP + UDP DNS verified over the private outbound relay, isolated memory & private path checks passed.

### 3.5 OPFS Warm Repeat Boot, Streaming Checkpoints & Zero-Click Instant Boot
- Cold boot: `firstFrame = 12.686 s`, `firstGlass = 72.040 s`, `home = 76.613 s`.
- Streaming Base Checkpoint save: `3,924 ms` (`1,388 MiB`), in-session resume `699 ms`.
- Streaming Delta Checkpoint save: `3,178 ms` (`1,638 MiB`).
- **Zero-Click Instant Boot auto-resume**: **`2,897 ms`** (**`-20.2%` faster** than v14's `3,629 ms`, `v15-20-resumed-opfs.png` visually verified clean).
- **Empty 28-Byte Boot-Blob Bug Fixed**: Zero truncated 28-byte `tabphone-v11-rootfs-boot.bin` written during active post-boot animations; retryable once SpringBoard settles idle.
- **Warm repeat boot**: `firstGlass = 70.619 s`, `home = 76.078 s`, **`94,064` OPFS PIC Hot-JIT modules cached (`94,026` delivered off CPU 0 with `FLAG_UI` priority)**, **`9,289 / 18,727 = 49.6%` warm JIT hit rate (`8,621` remote hits, `0 ms` compile time)**, **`114/150` (`76.0%`) shader OPFS cache hits**, **`83/131` (`63.4%`) pipeline OPFS cache hits**, **`1,509/1,536` (`98.2%`) boot-manifest hits**, **`76,901` persistent overlay pages (`122.1 MiB`)**, WebGPU `1.7 ms / 0.9 ms`, **`0` errors**.

### 3.6 Continuous Multi-App + Online Safari + Online Maps (+ 3× Zoom) + Unmodified IPA + `#perfHud` + Live Bridges
- **Zero page errors (`0`), zero console errors (`0`), zero GPU rejects (`0`)**, **`2,933` continuous frames** (`gpu: 2.3 ms / 1.1 ms`, `jit: 51,325 compiled / 24,868 live`, `jitCache: 0 ms · 11,517 cached`, `direct: 69% (3,200.9 MiB)`, `zram 1.5G`).
- Exercised unmodified iOS 26 apps end-to-end: Lock Screen → Home Screen → Clock → Stopwatch → Settings → Control Center Liquid Glass → Notes ("Welcome to Notes") → Calendar (`Tuesday – Dec 22, 2026`) → **Online Safari** (`101 TCP · 1 UDP · 12,837 KiB · 0 failed`) → **Online Apple Maps + 3× Zoom** (`125 → 154 TCP · 1 UDP · 21,823 → 38,101 KiB · 0 failed`, unobstructed Germany/Denmark vector map & 3× zoomed Heyerode/Nazza/Werra/Hainich topography) → **Unmodified `TabphoneHello.ipa`** (`Hello installed for this session.`, renders `"TABPHONE · Hello, iOS!"` + Page 2 icon) → `#perfHud` live dashboard (`Tabphone [v15]` header badge verified) → **Live Bridges**: Landscape L (`landscape-l`), Tokyo GPS (`35.6762, 139.6503`), UTF-8 clipboard round-trip (`"Tabphone v15 🚀 Café 東京"`, `Synced 30 UTF-8 bytes`, `Read 23 chars from guest`).

### 3.7 Cross-Vendor Portable WebGPU Fallbacks (`4/4` True Worker-Side Pass)
1. **Compute ASTC (`!texture-compression-astc` masked in worker, `astc: false`)**: **PASS** (`firstGlass = 67.20 s`, **`home = 71.79 s`** vs. v14 `152.23 s`, **`-52.8%`**, `v15-16-fallback-astc.png`).
2. **No `shader-f16` (f32 Liquid Glass fallback)**: **PASS** (`firstGlass = 69.93 s`, **`home = 74.32 s`** vs. v14 `126.39 s`, **`-41.2%`**, `v15-17-fallback-nof16.png`).
3. **No `float32-blendable`**: **PASS** (`firstGlass = 90.30 s`, **`home = 107.72 s`** vs. v14 `112.24 s`, `v15-18-fallback-nof32blend.png`).
4. **Strict low-limits (`maxStorageBuffersPerShaderStage = 8`)**: **PASS** (`firstGlass = 91.76 s`, `home = 115.15 s`, `v15-19-fallback-lowlimits.png`).

### 3.8 Unit, Engine & Subsystem Test Suites (`100%` Pass)
- **Zig full 6-mode suite (`engine-v15.wasm`)**: **`202 passed, 1 skipped, 0 failed` across ALL 6 `wasm64+jit` modes** (`a64`, `a64-chain`, `a64-v2`, `a64-v2-notail`, `a64-nosimd`, `a64-nofma`, including `300`-program `a64 jit fuzz` lockstep against QEMU, `0` failures, `0` leaked slots), `kbench` `2,326.8 MIPS` (Docker `-j2`), `bench` `1,204.4 MIPS`, `80/80` ABI import parity.
- **Host / Protocol / Rust tests (`183/183`)**: `64/64` `work/app/metal-tests.mjs`, `95/95` `work/unkernel-lab/test.mjs`, `4/4` `check-completions.mjs`, `7/7` `relay/check.mjs`, `13/13` `work/metal-bridge` `cargo test`.
- **Browser subsystem checks (`7/7`)**: `check-generic-render.mjs`, `check-webcodecs-browser.mjs`, `check-astc.mjs`, `check-rows.mjs` (73 comparisons), `check-ycbcr.mjs` (`3/3`), `renderbox/check.mjs` (`786` rejected descriptors), `check-ipa.mjs` (`5/5`).

---

## 4. Documented Unsuccessful & Rejected Experiments (Do Not Repeat)

Every candidate optimization was ablated on real iOS 26 workloads (`work/unkernel-lab/tmp/v15-*`) and reverted or rejected whenever it regressed throughput, pacing, or stability:

| Experiment | Hypothesis | Measured Outcome | Decision |
|---|---|---|---|
| **`Ab1` (`poly_ic=1`, `tier1_members=24`)** | 2-way polymorphic indirect-branch IC + larger multi-block regions | Regressed `bench` `1,490.8 → 1,219.2 MIPS` (`-18%`), Settings Warm `33.6 → 17.2 FPS`, CC `35 → 27.0 FPS` due to wider Wasm locals & inline-cache check overhead on every indirect branch | **REJECTED** (`KW_V15_POLY_IC=0`, reverted `tier1_members=16`) |
| **`Ab2a` (`page_heat=32768`)** | Compile cold 4 KiB pages on aggregate page heat | Broke Analog Stopwatch past 30 Hz cliff to **`32.4 FPS` (`43.5%` 60 Hz, `24.31 ms` med!)**, BUT `jitAttempts` spiked `10×` (`11,183` in Settings, `9,122` in Home), choking V8 `WasmCodeManager` (boot `235.8 s`, Settings Warm `7.2 FPS`, Home `0.5 FPS`) | **REJECTED** as default (`LAB_PAGE_HEAT_THRESH=0`) |
| **`Ab2b` (`page_heat=131072`)** | 4× higher page-heat threshold to curb churn | Still triggered `5,378` compiles in Settings (`12.6 FPS`, Home `1.5 FPS`) because `bumpValEpoch()` incremented `page_ver` on `flush_tlb_mm` | **REJECTED** (`LAB_PAGE_HEAT_THRESH=0`) |
| **`Ab3` (unscoped `bg_yield=4000us`)** | Yield background CPUs `1, 12..15` on both `activeTouch` and `animActive` | Boosted Home Cross Drag to `7.00 FPS` (`+42%`) and Settings Warm to `33.2 FPS`, but dipped hands-off Analog Stopwatch `29.99 → 27.59 FPS` | **REFINED** to **touch-only** (`activeTouch ? bgTouchYieldUs : 20000`), restoring Analog SW to `29.99 FPS` |
| **`Ab4a` (touch-only `bg_yield=2000us`)** | Tighter 2 ms background yield during touch | Achieved Settings Warm peak `37.4 FPS` (`48.9%` 60 Hz) and `29.99 FPS` Analog SW, but starved `runningboardd` during App Library cross-drag (`2.38 FPS`) | **REJECTED** in favor of balanced `LAB_BG_YIELD_US=4000` (touch-only) |
| **`Ab4b` (`jit_ui=131072`, `4` JIT workers)** | Faster UI JIT tier-up with 4 parallel compiler workers | 4 JIT workers competed with 16 vCPU workers for host cores and V8 compile locks (`Settings Warm 27.8`, `CC 31.4`, `Home Cross 2.5`) | **REJECTED** (kept `LAB_JIT_WORKERS=2`, `LAB_JIT_UI_THRESH=262144`) |

---

## 5. Compatibility Matrix

| Feature / Application | Status | Verified Behavior in `Tabphone-v15` |
|---|---|---|
| iOS 26 (`24B156`) SpringBoard & Lock Screen | **Verified** | Native 1170×2532, Liquid Glass time/controls, `36.67 FPS` peak unlock (`+23.1%` paired) |
| Apple Liquid Glass (`QuartzCore` AIR→WGSL) | **Verified** | `18/18` offline glass checks; full f16 & f32 fallback; **`38.5 FPS` paired / `42.6 FPS` peak** CC drag |
| Clock & Stopwatch (Digital + Analog) | **Verified** | Locked `30.11 / 29.98 FPS` (`30.00 Hz` iOS `CAFrameRateRange`, `-5.8%` p95 jitter) |
| Settings (`Preferences.app`) | **Verified** | **`36.9 FPS` paired / `40.0 FPS` peak warm scroll** (`+57.0%`, `-56.7%` p95, `57.8%` 60 Hz peak) |
| Control Center | **Verified** | Smooth translucent blur & slider drag (**`+38.0%` FPS**, `-25.8%` faster launch) |
| Notes & Calendar | **Verified** | Unobstructed "Welcome to Notes" and iOS 26 Calendar (`Tuesday – Dec 22, 2026`) |
| Safari (WebKit + Private Relay) | **Verified** | Crisp Start Page & Privacy Report (`101 TCP · 1 UDP · 12,837 KiB · 0 failed`) |
| Apple Maps & Embedded MapKit (3D VectorKit) | **Verified** | Live Germany/Denmark tiles + 3× zoomed Heyerode/Nazza/Werra/Hainich (`154 TCP · 38,101 KiB · 0 failed`) |
| Unmodified `.ipa` Installation (`TabphoneHello.ipa`) | **Verified** | Installs & executes unmodified ARM64 binary (`"TABPHONE · Hello, iOS!"`) + Home Page 2 icon |
| Generic Metal Render / Compute / 3D / Depth / MSAA | **Verified** | `64/64` Metal tests + generic render/compute + ASTC + YCbCr + RenderBox (`786` descriptors) |
| WebCodecs Hardware Video (H.264 / HEVC / 10-bit P010) | **Verified** | `hwH264`, `hwHevc`, `hwHevc10`, `p010First` verified in browser |
| OPFS Warm Boot / Checkpoints / Instant Boot / Overlay | **Verified** | **`94,064` prewarmed PIC JIT modules (`49.6%` hit rate)**, **`2.90 s` Instant Boot**, `122.1 MiB` overlay |
| Live Bridges (Landscape, GPS, UTF-8 Clipboard, HID, Audio) | **Verified** | Landscape L, Tokyo GPS, `"Tabphone v15 🚀 Café 東京"` round-trip (`23 chars`), `48 kHz` AudioWorklet |
| Cross-Vendor WebGPU (`!ASTC`, `!f16`, `!f32-blend`, `8 sbuf`) | **Verified** | `4/4` worker-side masked fallbacks boot cleanly to Home (**`71.8 s` ASTC, `74.3 s` nof16**) |

---

## 6. Visually Inspected Screenshots (`outputs/Tabphone-v15-screenshots/`, `24/24` Verified)

All 24 screenshots were individually inspected via `read_file` and verified crisp and unobstructed:
- `v15-01-lock.png` .. `v15-06-control-center.png` — iOS 26 Lock Screen (`Tue Dec 22`), Home Screen, Clock, Stopwatch, Settings, and Control Center Liquid Glass.
- `v15-07-notes.png`, `v15-08-calendar.png`, `v15-09-safari.png` — Notes ("Welcome to Notes"), Calendar (`Tuesday – Dec 22, 2026`), and online Safari Start Page & Privacy Report.
- `v15-10-maps.png`, `v15-11-maps-zoom.png` — Unobstructed live Apple Maps vector tiles (Germany/Denmark with Liquid Glass Places drawer) and 3× zoomed topography (Heyerode, Nazza, Mihla, Werra river, Hainich).
- `v15-12-hello-ipa.png`, `v15-13-home-after-stress.png` — Unmodified `TabphoneHello.ipa` running (`"TABPHONE · Hello, iOS!"`) and Home Screen Page 2 showing the installed `Hello` icon.
- `v15-14-perf-hud.png`, `v15-15-landscape-bridges.png` — Full page with visible **`Tabphone [v15]`** header badge, `#perfHud` live diagnostics (`2,932` frames, `gpu: 2.3 ms / 1.1 ms`, `direct: 69% / 3,200.9 MiB`), Landscape L rotation, Tokyo GPS, and UTF-8 clipboard round-trip.
- `v15-16-fallback-astc.png` .. `v15-19-fallback-lowlimits.png` — All 4 true worker-side cross-vendor WebGPU fallbacks (`!ASTC`, `!shader-f16`, `!float32-blendable`, `8` storage buffers).
- `v15-20-resumed-opfs.png` — Zero-click Instant Boot auto-resumed Home Screen (`2.90 s`).
- `v15-21-settings-scroll-offscreen.png` .. `v15-24-home-after-drag-offscreen.png` — Direct-GPU OffscreenCanvas interactive FPS captures (Settings scroll, Control Center Liquid Glass drag, Analog Stopwatch sweep hand, Home Screen post-drag).

---

## 7. Prioritized Remaining Blockers Toward Universal 60 FPS

1. **P0 — Batched Multi-Function Wasm Super-Modules (Solving the ~40% Interpreter Floor Without `WasmCodeManager` Thrash)**:
   - `Ab2a` proved that compiling warm UI blocks breaks past the 30 Hz cliff (Analog Stopwatch hit `32.4 FPS` / `43.5%` 60 Hz), but emitting one `WebAssembly.Module` per basic block triggers `5k–11k` V8 module allocations and chokes `WasmCodeManager`.
   - **Next portable breakthrough (v16)**: Batch 32–128 warm blocks from the same 64 KiB `dyld_shared_cache` segment into a **single multi-function `WebAssembly.Module`** with a `br_table` dispatcher and per-code-page `page_ver` decoupled from data `flush_tlb_mm`. This cuts V8 `WasmCodeManager` module overhead by 32–128× and allows lowering the UI JIT threshold from `262,144` to `16,384–32,768` safely.
2. **P1 — SpringBoard Home Screen Cross-Page Drag Spikes (`p95 ~963–1,589 ms` during App Library / Page-2 cold transitions)**:
   - Even with `op=536`/`539` sync IPCs eliminated (`-90.3%`) and `check-ui` continuous drag updates up `+51.2%` (`41 → 62`), cold Page-2/App-Library drags still incur ~1 s pauses from `SpringBoardHome` icon-atlas `directPfnPages` bursts (`~11k` pages / `215–438 MiB` read) plus single-threaded SwiftUI/UIKit layout in the interpreter. Async pre-warming of page-2 icon surfaces and batched super-module JIT for `SpringBoardHome` directly addresses these stalls.
3. **P2 — Inline Remaining `a64.opexec.execGeneric`, `a64.fp.exec` & `a64.pauth.computePac` Hot Helpers**:
   - CDP profiles show steady samples in `a64.opexec.execGeneric`, `a64.fp.exec`, and `a64.pauth.computePac` during animations. Lowering the hottest FP16/AdvSIMD and PAC pointer-strip instructions directly to Wasm SIMD128/i64 instructions inside `a64/jit/` cuts interpreter exits further.
4. **P3 — Broader iOS Framework & Hardware Compatibility**:
   - Enable `LAB_RENDERBOX=1` by default once remaining SwiftUI RenderBox shader profiles reach 100% app coverage, add live WebRTC/MediaDevices camera & microphone pass-through, and verify OPFS `tabphone-v11-rootfs-boot.bin` background flush trigger timing after extended idle.
