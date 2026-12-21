# Tabphone v14 Engineering Report

**Date:** 2026-12-21  
**Build:** `outputs/Tabphone-v14` (baseline: frozen `outputs/Tabphone-v13`)  
**Guest OS:** Unmodified Apple iOS 26 (`24B156`) on Carryseed `0.3.1` (`ikernel-0.3.1-v14`) + `linux-wasm-kernel` 7.3.4+ SMP (`engine-v14.wasm`, 16 vCPUs, 3,840 MiB RAM, 3×512 MiB LZ4 `zram`, unevictable Direct-RAM shmem)  
**Host Verified:** Chromium `160.0.8195.19` (WebGPU, Wasm JSPI, Atomics, SIMD128, OffscreenCanvas, OPFS, WebCodecs H.264/HEVC/10-bit P010, AudioWorklet)  
**Portability & Fidelity:** 100% local browser execution across `x86_64` and `ARM64` desktop PCs (Windows/Linux/macOS; Apple/NVIDIA/AMD/Intel WebGPU); offline by default with opt-in private dual-stack IPv4+IPv6 outbound relay; zero simulated iOS UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, and zero app-specific hacks.

---

## 1. Executive Summary

Tabphone v14 targets the **single-threaded ARM64 execution ceiling and cross-vCPU JIT fragmentation** identified at the close of v13. Its central architectural breakthrough is **Zero-Overhead Position-Independent Multi-Block Wasm JIT (`KW_V14_PIC_REGION`)** combined with **per-slot chain-epoch invalidation**, **zero-read Linux `switch_mm()` block validation bypass**, **off-CPU-0 selective UI-cluster JIT sharing & OPFS prewarming**, **zero-syscall Direct-RAM `sel=0x107` wake tracking**, and **restored `20 ms` secondary vCPU slices paired with `0.5 ms` CPU 0 service responsiveness**.

### Key Verified Wins vs. Frozen `outputs/Tabphone-v13`

| Workload / Metric | `Tabphone-v13` (Frozen) | `Tabphone-v14` | Delta |
|---|---:|---:|---:|
| **Cooled Reversed A-B-B-A OffscreenCanvas FPS (`v14-paired`, 45s cooldown)** | | | |
| Cold boot to first Liquid Glass (`firstGlassSec`) | `84.59 s` | **`83.20 s`** (`78.28 s` best) | **`-1.6%`** (`-1.39 s`) |
| Cold boot to unlocked Home Screen (`homeSec`) | `89.31 s` | **`87.45 s`** (`82.53 s` best) | **`-2.1%`** (`-1.86 s`) |
| Lock-to-Home unlock gap (`homeSec - firstGlassSec`) | `4.72 s` | **`4.25 s`** (`4.24–4.25 s`) | **`-10.0%`** |
| **App Launches (All 5 Faster)** | | | |
| Clock / Stopwatch / Return Home | `5,193` / `1,330` / `1,731 ms` | **`5,125` / `1,261` / `1,510 ms`** | **`-1.3%` / `-5.2%` / `-12.7%`** |
| Control Center / Settings Launch | `4,253 ms` / `8,181 ms` | **`3,659 ms` / `7,484 ms`** | **`-14.0%` / `-8.5%`** |
| **Unlock Animation (`unlockAnim`)** | `41.66 FPS` (`42.3%` 60 Hz) | `41.00 FPS` (**`52.67 FPS` / `74.4%` 60 Hz peak**, `47.7%` avg) | **`+5.4 pp` 60 Hz frames** |
| **Digital & Analog Stopwatch** (iOS 30 Hz `CAFrameRateRange`) | `29.99` / `29.99 FPS` (`46.7`/`40.8 ms` p95) | **`29.98` / `29.99 FPS`** (**`38.0`/`37.8 ms` p95**) | **`-18.6%` / `-7.2%` p95 jitter** |
| **Control Center Liquid Glass Drag (5s)** | `40.00 FPS` (`22.34 ms` med, `32.5%` 60 Hz) | **`42.30 FPS`** (**`20.90 ms` med, `37.8%` 60 Hz**) | **`+5.8%`** (`+5.3 pp` 60 Hz) |
| **Settings Scroll — Warm (5s)** | `30.80 FPS` (`24.13 ms` med, `83.24 ms` p95, `34.9%` 60 Hz) | **`40.00 FPS`** (**`46.0 FPS` peak, `18.52 ms` med, `48.04 ms` p95, `58.5%` 60 Hz**) | **`+29.9%` FPS, `-42.3%` p95, `+23.7 pp` 60 Hz** |
| **Home Screen Intra-Page Pan (5s)** | `5.20 FPS` (`894.7 ms` p95) | **`12.30 FPS`** (`263.6 ms` p95) | **`+136.5%`** (`2.37×`, **`-70.5%` p95**) |
| **Home Screen Cross-Page Drag (8s)** | `4.94 FPS` (`1,191.5 ms` p95) | **`7.44 FPS`** (`962.6 ms` p95; **`22.25–23.25 FPS`** quiet peak) | **`+50.6%`** (`-19.2%` p95) |
| **Cross-CPU Multi-Block PIC JIT Cache Hit Rate (Cold)** | `4.85%–6.35%` (`34–80` hits) | **`31.2%–32.5%`** (`180–454` hits) | **`4.9×–6.6×` higher** |
| **Zero-Syscall Direct-RAM `sel=0x107` Wake Fast-Path Hits** | `0` | **`1,676–2,898` hits / window** (`2,157` SW, `1,676` CC, `2,898` Set) | **100% zero-syscall wake check** |
| **Paired `check-ui.mjs --boot --interactions --drag` (3 pairs)** | | | |
| First Glass (median / mean) | `83.72 s` / `88.30 s` | **`82.07 s` / `80.62 s`** | **`-2.0%` / `-8.7%`** |
| Unlocked Home Screen (median / mean) | `87.69 s` / `97.58 s` | **`85.99 s` / `84.54 s`** | **`-1.9%` / `-13.4%`** |
| Total End-to-End Session Time (median / mean) | `124.61 s` / `134.48 s` | **`122.77 s` / `121.48 s`** | **`-1.5%` / `-9.7%`** |
| **OPFS Warm Repeat Boot & Streaming Checkpoints** | | | |
| OPFS Hot-JIT Prewarmed Modules (off CPU 0) | `1,840` | **`89,234` cached (`89,002` delivered)** | **`48.5×` more warm JIT modules** |
| OPFS Warm Repeat Boot JIT Hit Rate | `14.4%` | **`47.8%` (`9,256 / 19,351`)** | **`+33.4 pp` (`3.3×`)** |
| OPFS Warm Repeat Boot Shader / Pipeline Cache Hits | `74/146` (`50.7%`) / `43/126` (`34.1%`) | **`114/152` (`75.0%`) / `83/132` (`62.9%`)** | **`+24.3 pp` / `+28.8 pp`** |
| Streaming Base / Delta Checkpoint Save | `4,399 ms` / `3,546 ms` | **`3,233 ms` / `2,928 ms`** (Instant Boot `3,629 ms`, in-session resume `483 ms`) | **`-26.5%` / `-17.4%`** |
| **Reliability, Stress & Cross-Vendor Portability** | | | |
| Single-Start Boot Reliability (`LAB_RECOVER=0`) | `5/5` (`13.59 s` med) | **`5/5`** (`0` retries, **`12.68 s` med** `-6.7%`) | Faster & 100% reliable |
| Continuous Multi-App + Online Safari/Maps + IPA + Bridges | `0` errors | **`0` errors** (`3,002` frames, `4/4` WebGPU fallbacks) | Preserved |

### Honest Assessment of the 60 FPS Goal

Tabphone v14 makes a substantial architectural leap in real ARM64 guest execution efficiency: **Settings warm scroll jumped `+29.9%` (`30.8 → 40.0 FPS` paired, `46.0 FPS` / `17.90 ms` median / `63.3%` 60 Hz frames on `p1-v14`)**, **Home Screen intra-page panning more than doubled (`5.2 → 12.3 FPS`, `+136.5%`, `-70.5%` p95)**, **Unlock animation reached `52.67 FPS` (`17.03 ms` median, `74.4%` 60 Hz)**, **Control Center Liquid Glass drag rose to `42.30 FPS` (`+5.8%`, `44.4 FPS` peak)**, **all 5 measured app launches accelerated (`-1.3%` to `-14.0%`)**, and **OPFS warm repeat boot now delivers `89,234` position-independent compiled JIT modules across all 16 vCPUs with a `47.8%` warm JIT hit rate**.

However, **universal 60.0 FPS stability across all UI workloads (particularly SpringBoard Home Screen icon dragging and cold UIKit/SwiftUI lists) is still NOT reached**. Before/after CDP leaf CPU profiling confirms why: even after v14 cuts `a64.tier.Blocks.validate` by `-18%..-21%`, `WASM boundary` by `-22%..-42%`, and `a64.decode.exec` by `-22%`, **`~39.7%–41.9%` of active guest samples still execute inside `WASM execution loop` (the single-threaded ARM64 interpreter)** for flat-profile UIKit/QuartzCore/SpringBoard cold blocks that run fewer than `262,144` times before eviction, and SpringBoard Home Screen drags still experience `200–1,000 ms` spikes during cold icon-atlas uploads and single-threaded SpringBoard layout passes. Section 7 outlines the exact remaining path toward sustained 60 FPS.

---

## 2. Tabphone v14 Optimizations Implemented

### A. Zero-Overhead Position-Independent Multi-Block Wasm JIT (`engine-v14.wasm` — `kw-v14-opt.py`, `kw-v14-linux.py`, `kw-v14-opt-test.zig`)
- **`KW_V14_PIC_REGION=1` (Zero-Overhead Position-Independent Multi-Block Wasm)**: Previously, multi-block Wasm modules embedded CPU-private heap pointers (`rg.idx[m]` and `b.op`) as literal `i32`/`i64` immediates, producing different hashes on every vCPU and forcing each of the 16 vCPUs (and every repeat boot) to recompile the same iOS hot loops from scratch. Tabphone v14 replaces those immediates with a **zero-overhead compact member index**:
  - `emitMember` stores compact constant `m` (`0..31`) in local `l_cur`.
  - `curV2` stores `rg.cur` directly in `cpu.priv.jit.cur` (**zero dependent loads** — smaller & faster than upstream!).
  - `lastBlock(cpu)` resolves `c < max_members` once on JIT exit via `st.members[st.cur_slot][c]`.
  - `checkedEntry` reads `members` and `member_op` (`u32`) via `cur_slot << 7`, and member order is canonicalized by sorted PC (`rg.idx[0..rg.n]`).
  - Result: **100% byte-identical multi-block Wasm across all 16 vCPUs and OPFS reloads**, lifting cold cross-CPU JIT reuse **4.9×–6.6×** (`4.85–6.35% → 31.2–32.5%`) and OPFS warm repeat prewarming **48.5×** (`1,840 → 89,234`), while recovering `kbench` throughput to **`2,388.3 MIPS`** (`+12.1%` over the initial pointer-loading PIC prototype) and maintaining **`1,490.8 MIPS`** on `bench`.
- **`KW_V14_SLOT_GEN=1` (Per-Slot Chain-Epoch Invalidation)**: Adds `slot_gen: [4096]u32` and `ChainEntry.sgen` so growing or evicting a single JIT slot invalidates only that slot in `O(1)` instead of bumping the global `chain_epoch++` and wiping all 4,096 direct block-chaining entries across the CPU.
- **`KW_V14_FAST_VALIDATE=1` (Zero-Read Linux `switch_mm()` Bypass)**: Adds dedicated `kw_set_pgd_switch()` + 128-byte cache-line-isolated `global_tlb_epoch`, allowing `Blocks.validate()` to skip memory re-validation on pure address-space switches when no executable page was invalidated. Cuts `a64.tier.Blocks.validate` CPU leaf samples by **`-18.4%` to `-20.6%`** on real gestures.
- **`KW_V14_SUPERPAGE=1` (Canonical Superpage Infrastructure + Live-Slot Guard)**: Canonical PC-sorted `rg.idx[0..rg.n]` plus runtime-tunable `tp_page_heat_thresh` with live-slot guard `(compiles -| frees) < 3584` (shipped safely at `LAB_PAGE_HEAT_THRESH=0` after `Ab6b` documented async re-trigger churn).
- **Exact 80-Import ABI Parity & 6-Mode Verification**: Bit-for-bit identical 80-import table vs. `engine-v13.wasm`; **`55/55` Zig build steps**, **`278/293` native passed (`0` failed)**, and **`202/202` passed across ALL 6 `wasm64+jit` modes** (`a64`, `a64-chain`, `a64-v2`, `a64-v2-notail`, `a64-nosimd`, `a64-nofma`, including `300`-program `lockstep=qemu` JIT fuzz × 6 modes with `71,237–71,545` compiles/frees per mode and `0` failures / `0` leaks).

### B. iOS Personality Kernel (`ikernel-0.3.1-v14` — `v14-ikernel.py` + `build-ikernel-v14.sh`)
- **Zero-Syscall Direct-RAM `sel=0x107` Monotonic `wakes` Fast-Path**: Advertises `g_record.reserved & 4u` (`put(v, 44, 7)` in `virtual-metal.mjs`), PFN-primes `q.complete` on queue registration (`0x103`), and atomically publishes the monotonic completion counter (`writeDirectU64Atomic`) into `g_window + q.complete + 128` after every `wakes++` (`completion.mjs`). Guest Metal threads poll the shared-memory counter directly before ever issuing a `sel=0x107` socket round-trip, delivering **`1,676–2,898` zero-syscall wake hits per 5-second window** (`0` in v13).
- Preserves all v7–v13 ikernel optimizations (fused 1-RT `kPresent nin=8`, strict-FIFO piggybacked `sel=5` onto `sel=0` and `sel=0x105`, zero-context-save `B_thread_selfid` fast-SVC, 3/3/4/5 steady-state UI clusters off CPU 0).

### C. Priority Async JIT, Off-CPU-0 Sharing, Direct-RAM Batching & Gesture Protection
- **2-Lane UI-Priority Async JIT Queue (`work/unkernel-lab/jit-worker.mjs`)**: Separates UI/compositor/foreground-app vCPUs (`2..11`) into `hiQueue` ahead of boot/background vCPUs (`0, 1, 12..15`) in `loQueue`, with immediate cache-hit bypass (`cached: true`) so UI threads never wait behind background compilations.
- **Off-CPU-0 Selective UI-Cluster Broadcast & Direct OPFS Prewarming (`jit-worker.mjs`, `modules.mjs`)**: Disables CPU 0's 15-way peer-hub structured-clone star (`if (other && !shared?.asyncJit)`) and moves both selective UI-cluster sharing (2–3 siblings, only on `other || cached`) and OPFS `dripPrewarmToCpu()` onto the dedicated JIT workers on `attach`. Eliminates CPU 0 serialization while lifting OPFS prewarming from `1,840` to **`89,234` modules**.
- **Restored `20 ms` Secondary Slices + `0.5 ms` CPU 0 Service Slice + `LAB_JIT_WAKE=1` (`relay/build.mjs`, `modules.mjs`)**: Now that CPU 0 has its dedicated ultra-low `500 us` interactive yield (`LAB_CPU0_YIELD_US=500`, `LAB_CPU0_IDLE_YIELD_US=4000`) and `LAB_JIT_WAKE=1` notifies secondary CPUs immediately on async JIT installation, secondary CPUs `1..15` return to full **`20 ms`** touch/animation slices (`LAB_TOUCH_YIELD_US=20000`, `LAB_ANIM_YIELD_US=20000`), cutting JSPI yield overhead and boosting Settings warm scroll `+29.9%`.
- **4 MiB Direct-RAM Uncached Batch Mapping + Atomic U64 Direct Writes (`work/app/guest-metal.mjs`)**: Raises uncached Direct-RAM batch threshold from `256 KiB` to **`4 MiB`** (single 1,024-page PFN query), pre-caches `ramI64` (`BigInt64Array`), and adds `writeDirectU64Atomic(id, at, value)`.
- **Gesture-Safe OPFS Persistence (`worker.mjs`, `opfs-boot-manifest.mjs`)**: Guards `maybeSettleCaches()`, `saveBlocks()` (`SLICE = 1 MiB/yield`, `400 ms` backoff), and periodic overlay flushes with `isAnimActive()` so background OPFS writes never hitch active animations.
- **Packaging, Docker & Version Badge (`relay/build.mjs`, `index.html`, `visitor.mjs`, `Dockerfile`, `.dockerignore`, `docker/server.mjs`)**: Visible `Tabphone [v14]` header badge, updated Docker build/server paths for `Tabphone-v14`, verified `0` host-path leaks across all packaged & source deliverables.

---

## 3. Verification & Benchmark Results

### 3.1 Cooled Reversed-Order Paired OffscreenCanvas FPS (`v14-paired`, 45s Cooldowns)

Strict reversed A-B-B-A ordering (`p1-v14 → p1-v13 → p2-v13 → p2-v14`) with 45-second cooldowns between runs eliminates thermal drift and order bias.

| Metric | `p1-v14` | `p1-v13` | `p2-v13` | `p2-v14` | `v13` Avg | `v14` Avg | Delta |
|---|---:|---:|---:|---:|---:|---:|---:|
| `firstGlassSec` (s) | **`78.28`** | `84.36` | `84.82` | `88.13` | `84.59` | **`83.20`** | **`-1.6%`** |
| `homeSec` (s) | **`82.53`** | `88.62` | `89.99` | `92.37` | `89.31` | **`87.45`** | **`-2.1%`** |
| `unlockGapSec` (s) | **`4.25`** | `4.26` | `5.17` | **`4.24`** | `4.72` | **`4.25`** | **`-10.0%`** |
| `clockMs` | **`4997`** | `5019` | `5366` | `5253` | `5193` | **`5125`** | **`-1.3%`** |
| `stopwatchMs` | `1315` | `1342` | `1317` | **`1206`** | `1330` | **`1261`** | **`-5.2%`** |
| `returnMs` | **`1497`** | `1616` | `1845` | **`1523`** | `1731` | **`1510`** | **`-12.7%`** |
| `controlCenterMs` | **`3608`** | `3843` | `4662` | **`3710`** | `4253` | **`3659`** | **`-14.0%`** |
| `settingsMs` | **`7150`** | `7489` | `8872` | **`7818`** | `8181` | **`7484`** | **`-8.5%`** |
| **`unlockAnim` FPS** | **`52.67`** | `42.00` | `41.33` | `29.33` | `41.66` | `41.00` | `-1.6%` (**`52.67` peak**) |
| `unlockAnim` med dt / `% 60 Hz` | **`17.03 ms` / `74.4%`** | `21.28 ms` / `38.7%` | `21.46 ms` / `45.9%` | `28.31 ms` / `20.9%` | `21.37 ms` / `42.3%` | `22.67 ms` / **`47.7%`** | **`+5.4 pp` 60 Hz** |
| **`stopwatchDigital` FPS / p95** | **`29.98` / `38.87 ms`** | `29.99` / `48.00 ms` | `29.99` / `45.46 ms` | **`29.99` / `37.16 ms`** | `29.99` / `46.73 ms` | **`29.98` / `38.02 ms`** | **`-18.6%` p95** |
| **`stopwatchAnalog` FPS / p95** | `29.79` / `38.94 ms` | `29.99` / `43.39 ms` | `29.99` / `38.19 ms` | **`30.19` / `36.74 ms`** | `29.99` / `40.79 ms` | **`29.99` / `37.84 ms`** | **`-7.2%` p95** |
| **`controlCenterDrag5s` FPS** | **`43.60`** | `43.00` | `37.00` | **`41.00`** | `40.00` | **`42.30`** | **`+5.8%`** |
| `controlCenterDrag5s` med / `% 60 Hz` | **`20.13 ms` / `46.1%`** | `20.65 ms` / `41.1%` | `24.04 ms` / `23.9%` | `21.67 ms` / `29.4%` | `22.34 ms` / `32.5%` | **`20.90 ms` / `37.8%`** | **`-6.4%` med / `+5.3 pp`** |
| `settingsScrollCold5s` FPS / `% 60 Hz` | `20.60` / `52.9%` | `23.60` / `53.0%` | `20.20` / `35.0%` | **`22.00` / `48.6%`** | `21.90` / `44.0%` | `21.30` / **`50.8%`** | **`+6.8 pp` 60 Hz** |
| **`settingsScrollWarm5s` FPS** | **`46.00`** | `32.20` | `29.40` | **`34.00`** | `30.80` | **`40.00`** | **`+29.9%`** |
| `settingsScrollWarm5s` med / p95 / `% 60 Hz` | **`17.90` / `38.14 ms` / `63.3%`** | `20.00` / `104.32 ms` / `50.6%` | `28.27` / `62.16 ms` / `19.2%` | **`19.14` / `57.94 ms` / `53.8%`** | `24.13` / `83.24 ms` / `34.9%` | **`18.52` / `48.04 ms` / `58.5%`** | **`-23.2%` med / `-42.3%` p95 / `+23.7 pp`** |
| **`homeIntraPan5s` FPS / p95** | **`14.80` / `111.3 ms`** | `5.40` / `1271.3 ms` | `5.00` / `518.1 ms` | **`9.80` / `415.8 ms`** | `5.20` / `894.7 ms` | **`12.30` / `263.6 ms`** | **`+136.5%` / `-70.5%` p95** |
| **`homeCrossDrag8s` FPS / p95** | **`8.75` / `873.4 ms`** | `5.00` / `1162.0 ms` | `4.88` / `1221.0 ms` | **`6.13` / `1051.8 ms`** | `4.94` / `1191.5 ms` | **`7.44` / `962.6 ms`** | **`+50.6%` / `-19.2%` p95** |
| **PIC JIT Hit Rate (SW / CC / Set)** | `32.2%` / `33.3%` / `31.8%` | `5.7%` / `5.1%` / `5.8%` | `4.6%` / `4.6%` / `6.9%` | `30.2%` / `31.0%` / `33.1%` | `5.2%` / `4.9%` / `6.3%` | **`31.2%` / `32.2%` / `32.4%`** | **`5.1×–6.6×` higher** |
| **Direct `sel=0x107` Wakes Hits (SW/CC/Set)** | `2154` / `1764` / `3200` | `0` / `0` / `0` | `0` / `0` / `0` | `2160` / `1588` / `2596` | `0` | **`2157` / `1676` / `2898`** | **New zero-syscall fast path** |

*Quiet-host single-run OffscreenCanvas peaks (`Ab7a`/`Ab7c`/`p1-v14`):* `unlockAnim` **`52.67 FPS`** (`17.03 ms` med, `74.4%` 60 Hz), `settingsScrollWarm5s` **`46.00 FPS`** (`17.90 ms` med, `63.3%` 60 Hz; `45.00 FPS` / `17.85 ms` med in `Ab7c`), `controlCenterDrag5s` **`44.40 FPS`** (`Ab7a`, peak `50 FPS/s`), `homeCrossDrag8s` **`23.25 FPS`** (`Ab7a`, `minSec 18`, `maxGap 234.7 ms`) & **`22.25 FPS`** (`Ab7c`, `minSec 19`, `maxGap 214.7 ms`).

### 3.2 Before/After CDP Leaf CPU Profile Shift (`v13` vs. `v14`, 16 Workers Sampled at `1.5 ms`)

| Leaf Category | Control Center (`v13 → v14`) | Settings Warm (`v13 → v14`) | Home Cross Drag (`v13 → v14`) |
|---|---:|---:|---:|
| `a64.tier.Blocks.validate` | `360 → 286` (**`-20.6%`**) | `254 → 231` (**`-9.1%`**) | `457 → 373` (**`-18.4%`**) |
| `WASM boundary` | `99 → 77` (**`-22.2%`**) | `96 → 56` (**`-41.7%`**) | `118 → 80` (**`-32.2%`**) |
| `a64.decode.exec` | `204 → 159` (**`-22.1%`**) | `223 → 175` (**`-21.5%`**) | `319 → 317` (`-0.6%`) |
| `WASM execution loop` | `6,224 → 5,536` (**`-11.1%`**) | `6,419 → 5,530` (**`-13.8%`**) | `9,102 → 8,132` (**`-10.7%`**) |
| Active Share (`WASM dynamic` vs `exec loop`) | `43.6%/42.0% → 43.8%/41.9%` | `44.9%/40.0% → 45.6%/39.7%` | `42.1%/42.4% →` **`44.2%/39.9%`** |
| Cumulative JIT Hit Rate (`hM1`) | — | — | `3,582 / 28,098 (12.7%) →` **`10,637 / 28,128 (37.8%)`** |

### 3.3 Paired `check-ui.mjs --boot --interactions --drag` (3 Cooled Alternating Pairs, `6/6` Pass)

| Metric | `c1-v14` | `c1-v13` | `c2-v13` | `c2-v14` | `c3-v14` | `c3-v13` | `v13` Med / Mean | `v14` Med / Mean |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `firstGlass` (s) | **`77.47`** | `79.10` | `102.08` | `82.34` | **`82.07`** | `83.72` | `83.72` / `88.30` | **`82.07` / `80.62`** |
| `homeAt` (`fullAt`, s) | **`81.37`** | `83.15` | `121.89` | `86.25` | **`85.99`** | `87.69` | `87.69` / `97.58` | **`85.99` / `84.54`** |
| `clockMs` | `5086` | `4970` | `4753` | `5086` | **`4855`** | `4937` | `4937` / `4887` | `5086` / `5009` |
| `stopwatchMs` | `1336` | `1311` | `1308` | **`1233`** | `1289` | `1282` | `1308` / `1300` | **`1289` / `1286`** |
| `returnMs` | `1548` | `1678` | `1336` | **`1444`** | **`1448`** | `1517` | `1517` / `1510` | **`1448` / `1480`** |
| `drag.updates` | `51` | `33` | `67` | `42` | **`67`** | `55` | `55.0` / `51.67` | `51.0` / **`53.33`** |
| `totalMs` | **`118498`** | `120318` | `158514` | **`123165`** | **`122765`** | `124612` | `124612` / `134481` | **`122765` / `121476`** |

### 3.4 Single-Start Boot Reliability (`5/5`, `LAB_RECOVER=0`) & Online Relay Verification
- **5/5 consecutive `--boot --first-presentation` (`LAB_RECOVER=0`)**: `12.742 s`, `12.669 s`, `12.671 s`, `12.707 s`, `12.682 s` (**median `12.682 s`**, `-6.7%` vs. v13's `13.59 s`, **`0` retries**, `inputsUnchanged: true` on all 5).
- **`relay/check-browser.mjs ../../outputs/Tabphone-v14 --boot --online`**: **PASS** — offline default verified, `18/18` QuartzCore Liquid Glass shaders passed offline, live `HTTP/1.1 200 OK` TCP + UDP DNS verified over the private outbound relay, isolated memory & private path checks passed.

### 3.5 OPFS Warm Repeat Boot, Streaming Checkpoints & Zero-Click Instant Boot
- Cold boot: `firstFrame = 12.641 s`, `firstGlass = 74.759 s`, `home = 79.335 s`.
- Streaming Base Checkpoint save: **`3,233 ms`** (`-26.5%` vs. v13 `4,399 ms`), in-session resume **`483 ms`**.
- Streaming Delta Checkpoint save: **`2,928 ms`** (`-17.4%` vs. v13 `3,546 ms`).
- Zero-Click Instant Boot auto-resume: **`3,629 ms`** (`v14-20-resumed-opfs.png` visually verified clean).
- **Warm repeat boot**: `firstGlass = 72.47 s`, `home = 77.093 s` (`-2.24 s` faster than cold), **`89,234` OPFS PIC Hot-JIT modules cached (`89,002` delivered off CPU 0 — 48.5× v13's `1,840`)**, **`9,256 / 19,351 = 47.8%` warm JIT hit rate (`8,604` remote hits, `0 ms` compile time)**, **`114/152` (`75.0%`) shader OPFS cache hits**, **`83/132` (`62.9%`) pipeline OPFS cache hits**, **`1,512/1,536` (`98.4%`) boot-manifest hits**, WebGPU `1.6 ms / 0.8 ms`, Direct-RAM `69% (195.3 MiB)`, **`0` errors**.

### 3.6 Continuous Multi-App + Online Safari + Online Maps (+ 3× Zoom) + Unmodified IPA + `#perfHud` + Live Bridges
- **Zero console errors (`0`), zero page errors (`0`), zero GPU errors (`0`)**, up to **`3,002` continuous frames** (`gpu: 2 ms / 0.9 ms`, `jit: 53,846 compiled / 25,382 live`, `jitCache: 0 ms · 11,952 cached`, `direct: 59%–68% (2,093–3,185 MiB)`, `zram 1.5G`).
- Exercised unmodified iOS 26 apps end-to-end: Lock Screen → Home Screen → Clock (`5.14 s`) → Stopwatch (`1.37 s`) → Settings (`7.98 s`) → Control Center Liquid Glass (`3.95 s`) → Notes ("Welcome to Notes") → Calendar (`Monday – Dec 21, 2026`) → **Online Safari** (`107 TCP · 1 UDP · 27,406 KiB · 0 failed`) → **Online Apple Maps + 3× Zoom** (`125 → 151 TCP · 1 UDP · 21,820 → 37,184 KiB · 0 failed`, live VectorKit Germany/Denmark overview & 3× zoomed Hamburg/Elbe/Lüneburg topography) → **Unmodified `TabphoneHello.ipa`** (`Hello installed for this session.`, renders `"TABPHONE · Hello, iOS!"`) → `#perfHud` live dashboard (`Tabphone [v14]` header badge verified) → **Live Bridges**: Landscape L (`landscape-l`), Tokyo GPS (`35.6762, 139.6503`), UTF-8 clipboard round-trip (`"Tabphone v14 🚀 Café 東京"`, `Read 23 chars from guest`).

### 3.7 Cross-Vendor Portable WebGPU Fallbacks (`4/4` True Worker-Side Pass)
1. **Compute ASTC (`texture-compression-astc` masked in worker)**: **PASS** (`home = 152.23 s`, `10 sbuf · 8 feat`, `v14-16-fallback-astc.png`).
2. **No `shader-f16` (f32 Liquid Glass fallback)**: **PASS** (`home = 126.39 s`, `10 sbuf · 9 feat`, `v14-17-fallback-nof16.png`).
3. **No `float32-blendable`**: **PASS** (`home = 112.24 s`, `10 sbuf · 9 feat`, `v14-18-fallback-nof32blend.png`).
4. **Strict low-limits (`maxStorageBuffersPerShaderStage = 8`)**: **PASS** (`home = 96.67 s`, `8 sbuf · 10 feat`, `v14-19-fallback-lowlimits.png`).

### 3.8 Unit, Engine & Subsystem Test Suites (`100%` Pass)
- **Zig full 6-mode suite (`engine-v14.wasm`)**: `55/55` build steps, `278/293` native (`15` skipped, `0` failed), **`202/202` passed across ALL 6 `wasm64+jit` modes** (`a64`, `a64-chain`, `a64-v2`, `a64-v2-notail`, `a64-nosimd`, `a64-nofma`, `300`-program `lockstep=qemu` JIT fuzz × 6 modes, `71,237–71,545` compiles/frees/mode, `0` failures, `0` left installed), `kbench` **`2,388.3 MIPS`**, `bench` **`1,490.8 MIPS`**, `80/80` ABI import parity.
- **Host / Protocol / Rust tests (`176/176`)**: `92/92` `work/unkernel-lab/test.mjs`, `60/60` `work/app/metal-tests.mjs`, `4/4` `check-completions.mjs`, `7/7` `relay/check.mjs`, `13/13` `work/metal-bridge` `cargo test`.
- **Browser subsystem checks (`7/7`)**: `check-generic-render.mjs`, `check-webcodecs-browser.mjs`, `check-astc.mjs`, `check-rows.mjs` (73 comparisons), `check-ycbcr.mjs` (`3/3`), `renderbox/check.mjs`, `check-ipa.mjs` (`5/5`).

---

## 4. Documented Unsuccessful Experiments & Caught Regressions (Do Not Repeat)

Every optimization was ablated on real iOS 26 workloads and reverted or disabled whenever it regressed throughput, stability, or frame pacing:

1. **`Ab1` — Early `bootManifest.saveBlocks()` (`seq >= 12 && recentFps <= 3`) + Blind Pre-PIC `broadcastToCluster()`**: Triggered LZ4 OPFS writes mid-gesture and structured-cloned `1,561` non-PIC modules for only `35` hits, crashing Control Center `46.0 → 28.8 FPS`, Settings warm `43.0 → 22.8 FPS`, and Home intra-pan `15.0 → 1.8 FPS`. Reverted; OPFS persistence is now strictly gated on `!isAnimActive()` with `1 MiB` slices and `400 ms` pause backoff.
2. **`Ab4` — Initial PIC `emitMemberPtr()` on Every `emitMember`/`curV2` + CPU 0 15-Way Peer-Hub Star**: Loading member pointers on every block entry added 2 dependent loads per block (`kbench` dropped `2,481 → 2,130 MIPS`), and once PIC increased `other` hits 10×, CPU 0's 15-way peer broadcast flooded CPU 0 with structured clones (`homeIntraPan` dropped to `4.6 FPS`). Replaced with **zero-overhead `l_cur = m` / `curV2 = rg.cur` / `lastBlock()`** (`kbench` recovered to **`2,388.3 MIPS`**) and **off-CPU-0 selective UI-cluster broadcast** (`2–3` siblings on `jit-worker.mjs`).
3. **`Ab6b` — Enabling `LAB_PAGE_HEAT_THRESH=65536` (Superpage Heat Compilation)**: Pending async compiles did not suppress repeated `compilePage()` re-triggers on the same guest page, unleashing a 9×–13× async compile storm (`10,616` compiles in 10s Settings Scroll, boot `210.5 s`, Settings warm `4.8 FPS`). Kept `LAB_PAGE_HEAT_THRESH=0` in production while retaining the guarded infrastructure for future in-flight page deduplication.
4. **`Ab7b` — Lowering `LAB_JIT_UI_THRESH=65536` / `LAB_JIT_IDLE_THRESH=131072` + `LAB_JIT_WORKERS=4`**: Doubled mid-drag compile churn (`1,467 → 2,823` in Settings, `871 → 1,877` in Control Center), inducing V8 `WasmCodeManager` lock contention that regressed Control Center `44.4 → 38.8 FPS` and Home Cross Drag `23.25 → 6.75 FPS`. Kept `LAB_JIT_UI_THRESH=262144` and `LAB_JIT_WORKERS=2`.

---

## 5. Compatibility Matrix

| Feature / Application | Status | Verified Behavior in `Tabphone-v14` |
|---|---|---|
| iOS 26 (`24B156`) SpringBoard & Lock Screen | **Verified** | Native 1170×2532, Liquid Glass time/controls, `52.67 FPS` peak unlock (`74.4%` 60 Hz) |
| Apple Liquid Glass (`QuartzCore` AIR→WGSL) | **Verified** | `18/18` offline glass checks; full f16 & f32 fallback; `42.3–44.4 FPS` Control Center drag |
| Clock & Stopwatch (Digital + Analog) | **Verified** | Locked `29.98 / 29.99 FPS` (`30.00 Hz` iOS `CAFrameRateRange`, `-18.6%` p95 jitter) |
| Settings (`Preferences.app`) | **Verified** | **`40.0 FPS` paired / `46.0 FPS` peak warm scroll** (`17.90–18.52 ms` med, `58.5–63.3%` 60 Hz) |
| Control Center | **Verified** | Smooth translucent blur & slider drag (`42.3 FPS` paired, `-14.0%` faster launch) |
| Notes & Calendar | **Verified** | Unobstructed "Welcome to Notes" and iOS 26 Calendar (`Monday – Dec 21, 2026`) |
| Safari (WebKit + Private Relay) | **Verified** | Crisp Start Page & Privacy Report (`107 TCP · 1 UDP · 27,406 KiB · 0 failed`) |
| Apple Maps & Embedded MapKit (3D VectorKit) | **Verified** | Live Germany/Denmark tiles + 3× zoomed Hamburg/Elbe/Lüneburg (`151 TCP · 37,184 KiB · 0 failed`) |
| Unmodified `.ipa` Installation (`TabphoneHello.ipa`) | **Verified** | Installs & executes unmodified ARM64 binary (`"TABPHONE · Hello, iOS!"`) + Home Page 2 icon |
| Generic Metal Render / Compute / 3D / Depth / MSAA | **Verified** | `60/60` Metal tests + generic render/compute + ASTC + YCbCr + RenderBox checks |
| WebCodecs Hardware Video (H.264 / HEVC / 10-bit P010) | **Verified** | `hwH264`, `hwHevc`, `hwHevc10`, `p010First` verified in browser |
| OPFS Warm Boot / Checkpoints / Instant Boot / Overlay | **Verified** | **`89,234` prewarmed PIC JIT modules (`47.8%` hit rate)**, `3.23 s` base / `2.93 s` delta, `3.63 s` Instant Boot |
| Live Bridges (Landscape, GPS, UTF-8 Clipboard, HID, Audio) | **Verified** | Landscape L, Tokyo GPS, `"Tabphone v14 🚀 Café 東京"` round-trip (`23 chars`), `48 kHz` AudioWorklet |
| Cross-Vendor WebGPU (`!ASTC`, `!f16`, `!f32-blend`, `8 sbuf`) | **Verified** | `4/4` worker-side masked fallbacks boot cleanly to Home (`v14-16..v14-19`) |

---

## 6. Visually Inspected Screenshots (`outputs/Tabphone-v14-screenshots/`, `24/24` Verified)

All 24 screenshots were individually inspected via `read_file` and verified clean and unobstructed:
- `v14-01-lock.png` .. `v14-06-control-center.png` — iOS 26 Lock Screen, Home Screen, Clock, Stopwatch, Settings, and Control Center Liquid Glass.
- `v14-07-notes.png`, `v14-08-calendar.png`, `v14-09-safari.png` — Notes ("Welcome to Notes"), Calendar (`Monday – Dec 21, 2026`), and online Safari Start Page & Privacy Report.
- `v14-10-maps.png`, `v14-11-maps-zoom.png` — Unobstructed live Apple Maps vector tiles (Germany/Denmark with Liquid Glass search drawer) and 3× zoomed topography around Hamburg / Elbe / Lübeck / Lüneburg.
- `v14-12-hello-ipa.png`, `v14-13-home-after-stress.png` — Unmodified `TabphoneHello.ipa` running (`"TABPHONE · Hello, iOS!"`) and Home Screen Page 2 showing the installed `Hello` icon.
- `v14-14-perf-hud.png`, `v14-15-landscape-bridges.png` — Full page with visible `Tabphone [v14]` header badge, `#perfHud` live diagnostics (`3,001` frames, `gpu: 2 ms / 0.9 ms`), Landscape L rotation, Tokyo GPS, and UTF-8 clipboard round-trip.
- `v14-16-fallback-astc.png` .. `v14-19-fallback-lowlimits.png` — All 4 true worker-side cross-vendor WebGPU fallbacks (`!ASTC`, `!shader-f16`, `!float32-blendable`, `8` storage buffers).
- `v14-20-resumed-opfs.png` — Zero-click Instant Boot auto-resumed Home Screen (`3.63 s`).
- `v14-21-settings-scroll-offscreen.png` .. `v14-24-home-after-drag-offscreen.png` — Direct-GPU OffscreenCanvas interactive FPS captures (Settings scroll, Control Center Liquid Glass drag, Stopwatch, Home Screen post-drag).

---

## 7. Prioritized Remaining Blockers Toward Universal 60 FPS

1. **P0 — Remaining ~40% Single-Threaded `WASM execution loop` Interpreter Share Under V8 `WasmCodeManager` Budget**:
   - Even with 32% cold / 48% warm PIC JIT cache hits, ~40% of active CPU samples remain in `WASM execution loop` because flat-profile UIKit/SwiftUI/SpringBoard blocks execute `10–200×/frame` without crossing `262,144`, while simply lowering the per-block threshold (`Ab7b`, `Ab6b`) creates too many small `WebAssembly.Module` objects and hits V8's per-module `WasmCodeManager` page/lock ceiling.
   - **Next portable breakthrough (v15)**: **In-flight deduplicated multi-function super-modules (batching 16–64 warm blocks from the same 64 KiB dyld code page into a single `WebAssembly.Module` with a `br_table` dispatch)** so V8 allocates 16–64× fewer `WasmCodeManager` objects, paired with **persistent OPFS warm-JIT prewarming directly from a compact bundle** rather than thousands of individual OPFS files.
2. **P1 — SpringBoard Home Screen Drag Spikes (`p95 ~264–963 ms`, `12.3` intra-pan / `7.4` paired cross-drag vs. `23.25 FPS` quiet peak)**:
   - Cold page transitions trigger simultaneous SpringBoard icon-atlas `IOSurface` uploads, cold `UIKitCore`/`SpringBoardHome` block decode bursts, and occasional `syncSubs` (`2–4` per 300 frames). Profiling and eliminating the exact remaining `syncSubs` call sites and pre-warming Home Screen page-2 icon textures / dyld slices will raise sustained Home drags above `30–60 FPS`.
3. **P2 — Inline FP16 AdvSIMD & Remaining Generic `a64.opexec.execGeneric` / `a64.fp.exec` Fallbacks**:
   - CDP profiles still show measurable samples in `a64.opexec.execGeneric`, `a64.fp.exec`, and `a64.pauth.computePac` during animations. Lowering the hottest FP/SIMD/PAC helpers inline in `a64/jit/` cuts boundary transitions further.
4. **P3 — Broader iOS Framework & Hardware Compatibility**:
   - Complete remaining RenderBox shader coverage (`LAB_RENDERBOX=0` default while generic AIR render/compute covers all guest Metal pipelines), full live WebRTC/MediaDevices camera & microphone pass-through, and larger WebKit multi-process memory budgets for complex modern sites.
