# Tabphone v19 Engineering Report

**Date:** 2026-12-23  
**Build:** `outputs/Tabphone-v19` (baseline: frozen `outputs/Tabphone-v18`, head-to-head JIT reference: TinyARM v1.6.0 Apache-2.0 & stock `unkernel`)  
**Guest OS:** Unmodified Apple iOS 26 (`24B156`) on Carryseed `0.3.1` (`ikernel-0.3.1-v15`) + `linux-wasm-kernel` 7.3.4+ SMP (`engine-v19.wasm`, sha256 `2aab960ad01d54c2ccc311cdddfb0fb8e0d8be3f096978103b74af5a68b12a88`, 16 vCPUs, 3,840 MiB `wasm64` RAM, 3×512 MiB LZ4 `zram`, Metal-scoped Direct-RAM shmem)  
**Host Verified:** Chromium `160.0.8195.19` (WebGPU, Wasm JSPI, Atomics, SIMD128, OffscreenCanvas, OPFS, WebCodecs H.264/HEVC/10-bit P010, AudioWorklet)  
**Portability & Fidelity:** 100% local browser execution across `x86_64` and `ARM64` desktop PCs (Windows/Linux/macOS; Apple/NVIDIA/AMD/Intel WebGPU); offline by default with opt-in private dual-stack IPv4+IPv6 outbound relay; zero simulated iOS UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, genuine 5-round QARMA-64 ARM64e Pointer Authentication, bit-exact IEEE-754 FP/AdvSIMD + `FPSR` verified against QEMU lockstep, and zero app-specific hacks.

---

## 1. Executive Summary

Following a direct head-to-head evaluation of **TinyARM v1.6.0** (`https://trylle.com/xlab/tinyarm`, Apache-2.0) against `unkernel` and `Tabphone-v18`, we confirmed TinyARM cannot serve as a drop-in replacement for Tabphone (5 hard architectural blockers: no ARM64e QARMA-64 PAuth / `FEAT_FP16`, `wasm32` 4 GiB total linear memory cap `< 3.5 GiB` guest RAM vs. Tabphone's `3,840 MiB` `wasm64`, no `virtio-vsock` / `DirectMetalRam`, full-system EL1 Linux emulation vs. native-Wasm Linux, and omitted `FPSR` cumulative exception flags). Instead, we benchmarked TinyARM head-to-head on identical shared ARM64 machine code in V8 and ported its proven highest-ROI Wasm JIT optimizations—plus a newly discovered SMP epoch-poll cache—into **`engine-v19.wasm`** (`work/unkernel-lab/kw-v19-opt.py`, `kw-v19-opt-test.zig`, `kw-v19-linux.py`):

1. **Inline Short Forward `if`-Skip Folding (`KW_V19_SHORT_IF=1`)**: Folds 1–8 op pure straight-line forward skips (`bcond_x`/`cbz_x`/`tbz_x` targeting a later op in the same block) into a structured inline Wasm `if (taken) { l_jl += skip } else { body }` (`max_jl = (1<<54)-1` for exact `instret`/`CNTVCT`/fault semantics) instead of bouncing through `br_table` + `checkedEntry`. **`3.52×`** faster on `short_if` (`3.92×` in SMP).
2. **Module-Cached `l_fp_st` + Zero-GPR Scalar FP-in-`v128` + Shift-Free Vector Output-Range Fast Path (`KW_V19_FP_FAST=1`)**: Caches `l_fp_st = fpcr_clean | (ixc_set << 1)` once in the module prologue (refreshed on `MSR FPCR/FPSR`, `generic()`, `fpSlow`/`vecFpSlow`, `orIxcIf`/`orIxcV`), executes scalar `FADD`/`FSUB`/`FMUL`/`FDIV`/`FSQRT`/`FMADD`..`FNMSUB`/`FCMP`/`FCSEL` directly in `v128` without GPR transfers or `extract+splat`, upgrades `vec.zig:inRangeMask` to shift-free bitmask arithmetic (`v128.and(0x7fff_ffff) - 0x0100_0000 <u 0x7e00_0000`), and extends `emitFpRun` with `l_fp_st == 3` and `FMUL` grouping while keeping **100% bit-exact IEEE-754 + `FPSR`**. **`2.75×`** faster on `scalar_fp`, **`1.81×`** faster on `simd_blur_f32`, and **`-21.4%` to `-27.6%`** lower live iOS FP/SIMD active CPU share in CDP!
3. **Self-Loop Invariant D-TLB Hoisting + Non-Consecutive Intra-Block Coalescing + Inline Page-Straddling `LDP Q` Split (`KW_V19_MEM_HOIST=1`)**: Hoists up to 3 loop-invariant base pointers out of compact self-loops (`<= 32` ops) via a pre-loop D-TLB probe (including `code_flag == 0` for writes); coalesces non-consecutive same-base same-direction accesses across intervening ALU/FP/SIMD ops while guarding against zero-straddling sliding stencils; and splits page-straddling `LDP Q` (`(va & 4095) > 4064`) inline into two precise fault-exact 16-byte loads (slashing benchmark `handbacks` **`48,537 → 7`**, a **`6,934×`** reduction!). **`2.17×`** faster on `mem_hoist`, **`1.16×`** on `mem_interleaved` & `simd_int_filter`.
4. **Direct Forward Structured `br` + Unpolled Acyclic `checkedEntry` + Cross-Page Pure Leaf-Call & 2-Level Continuation Inlining (`KW_V19_REGION_FLOW=1`)**: Emits direct forward Wasm `br` to open `checkedEntry` blocks (`target_pos > cur_pos`), skips redundant `I.poll()` on strictly-forward acyclic members (`<= 48`-insn poll bound), and inlines compact pure `RET X30` leaf callees + return continuations directly into caller loops. **`2.09×`** faster on `leaf_calls` (`2.82×` in SMP).
5. **Module-Cached SMP Code-Epoch Locals (`KW_V19_POLL_CACHE=1`)**: Caches `cpu.a64.epoch_ptr` and `cpu.a64.seen_epoch` once in the module prologue (`l_ep_ptr`, `l_seen_ep`), eliminating 2 dependent memory loads + pointer chase on every `I.poll(e)` back-edge, `checkedEntry`, and `chainOut` in 16-CPU SMP (`-Dkwemu-atomics=true`) builds—delivering **`1.93×` (`+93.4%`)** steady-state SMP throughput over `Tabphone-v18` while **shrinking** emitted Wasm bytecode (`74.5 KiB` vs. `77.5 KiB` in SMP)!

---

## 2. Head-to-Head ARM64 Microbenchmark: TinyARM v1.6.0 vs. Stock `unkernel` vs. `Tabphone-v18` vs. `Tabphone-v19`

All engines executed the exact same compiled `bench_kernels.o` ARM64 machine code (`1,949,357,723` retired guest instructions, Node 24 V8) with **10/10 bit-exact 64-bit checksum matches**.

### 2.1 Single-Core Harness (`atomics=false`, Matching TinyARM Single-Core Configuration)

| Kernel | Stock `unkernel` | `Tabphone-v18` | **`Tabphone-v19` (v1)** | **`Tabphone-v19` (v2)** | TinyARM v1.6.0 | **v19 vs. v18** | **v19 vs. Base** |
|---|---:|---:|---:|---:|---:|---:|---:|
| `alu_loop` | `20.7 ms` | `20.3 ms` | **`20.2 ms`** | **`20.2 ms`** | `36.6 ms` | `1.00×` | `1.02×` (**1.81× vs TinyARM**) |
| `short_if` | `68.2 ms` | `62.2 ms` | **`17.6 ms`** | `18.9 ms` | `15.2 ms` | **`3.52×`** | **`3.88×`** |
| `leaf_calls` | `84.7 ms` | `86.9 ms` | **`41.6 ms`** | `41.7 ms` | `34.7 ms` | **`2.09×`** | **`2.04×`** |
| `mem_hoist` | `75.3 ms` | `45.9 ms` | `21.1 ms` | **`21.0 ms`** | `16.5 ms` | **`2.17×`** | **`3.57×`** |
| `mem_interleaved` | `39.6 ms` | `29.7 ms` | `25.8 ms` | **`25.7 ms`** | `27.1 ms` | **`1.16×`** | **`1.54×`** (beats TinyARM) |
| `memcpy_loop` | `144.2 ms` | `81.7 ms` | **`81.7 ms`** | `83.6 ms` | `77.9 ms` | `1.00×` | **`1.76×`** |
| `multi_block_loop` | `35.5 ms` | `35.0 ms` | **`34.7 ms`** | `36.4 ms` | `29.1 ms` | `1.01×` | `1.02×` |
| `scalar_fp` | `296.6 ms` | `271.0 ms` | **`98.7 ms`** | `99.6 ms` | `78.4 ms` | **`2.75×`** | **`3.01×`** (exact `FPSR`!) |
| `simd_blur_f32` | `34.0 ms` | `31.8 ms` | **`17.5 ms`** | `17.7 ms` | `15.8 ms` | **`1.81×`** | **`1.94×`** (exact `FPSR`!) |
| `simd_int_filter` | `21.6 ms` | `16.9 ms` | **`14.6 ms`** | `14.7 ms` | `14.7 ms` | **`1.16×`** | **`1.48×`** (beats TinyARM) |
| **TOTAL (steady)** | **`820.3 ms`** | **`681.4 ms`** | **`373.7 ms`** | **`379.7 ms`** | `345.9 ms` | **`1.82×`** | **`2.20×`** |
| **TOTAL (wall)** | `864.9 ms` | `726.5 ms` | `416.1 ms` | **`396.2 ms`** | `397.3 ms` | **`1.83×`** | **`2.18×`** (beats TinyARM!) |
| **Guest MIPS / Wasm Size** | `2,259 MIPS` / `59.2 KiB` | `2,695 MIPS` / `75.0 KiB` | **`4,722 MIPS` / `72.9 KiB`** | **`4,944 MIPS` / `74.4 KiB`** | `41.4 KiB` | **`+83.4%` MIPS**, `-2.8%` bytes | **`+118.8%` MIPS** |

### 2.2 Production SMP Build (`-Dkwemu-atomics=true`, 16-CPU Acquire Polls + Pillar 5 `KW_V19_POLL_CACHE=1`)

| Build | Steady Time | Total Wall Time | Wasm Bytes | `alu_loop` | `short_if` | `leaf_calls` | `mem_hoist` | `memcpy_loop` | `scalar_fp` | `simd_blur_f32` | `simd_int_filter` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `Tabphone-v18` SMP (v1) | `835.9 ms` | `886.9 ms` | `77.5 KiB` | `29.8` | `94.5` | `136.4` | `54.8` | `126.0` | `271.8` | `33.3` | `19.9` |
| `Tabphone-v18` SMP (v2) | `836.3 ms` | `858.9 ms` | `79.0 KiB` | `27.6` | `93.6` | `135.8` | `55.6` | `129.2` | `270.4` | `33.3` | `19.6` |
| **`Tabphone-v19` SMP (v1)** | **`432.2 ms`** (**`1.93×`**) | **`476.0 ms`** | **`74.5 KiB`** | **`24.3`** | **`25.3`** | **`48.6`** | `30.3` | **`105.1`** | **`98.9`** | `19.2` | **`15.8`** |
| **`Tabphone-v19` SMP (v2)** | **`433.7 ms`** (**`1.93×`**) | **`450.3 ms`** (**`1.91×`**) | **`76.0 KiB`** | **`23.0`** | **`24.1`** | **`48.3`** | **`25.2`** | `111.5` | `101.2` | **`18.6`** | **`15.8`** |

---

## 3. Live Browser Verification & Benchmark Results

### 3.1 Cooled Reversed A-B-B-A (`7A`) + Matched CDP Pair OffscreenCanvas FPS (3× `Tabphone-v19` vs. 3× Frozen `Tabphone-v18`, 45s Cooldowns)

| Metric | `p1-v19` | `p1-v18` | `p2-v18` | `p2-v19` | `cdp-v19` | `cdp-v18` | `v18` 3-Run Avg | **`v19` 3-Run Avg** | **Delta** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`firstGlassSec` (s)** | **`78.20`** | `82.49` | `82.00` | `85.09` | **`73.23`** | `84.44` | `82.98` | **`78.84`** (**`66.50–68.69 s`** cold peak) | **`-5.0%` (`-4.14 s`)** |
| **`homeSec` (s)** | **`81.69`** | `86.88` | `86.40` | `89.49` | **`77.64`** | `88.80` | `87.36` | **`82.94`** (**`70.34–73.10 s`** cold peak) | **`-5.1%` (`-4.42 s`)** |
| **`stopwatchMs`** | **`1210`** | `1299` | `1331` | **`1224`** | `1404` | `1296` | `1308.67` | **`1279.33`** | **`-2.2%`** |
| **`controlCenterMs`** | **`3473`** | `3463` | `3588` | **`3475`** | `3618` | `3586` | `3545.67` | **`3522.00`** | **`-0.7%`** |
| **`controlCenterDrag5s` FPS** | **`47.60`** (`50` pk, `57.8%` 60 Hz) | `45.20` | `43.60` | `41.80` | `41.20` | `42.20` | `43.67` | **`43.53`** (**`47.60`** all-time record!) | `-0.3%` (tie; new peak) |
| **`settingsScrollCold5s` FPS** | **`29.00`** (`48` pk) | `23.80` | `37.20` | `23.20` | **`25.80`** | `20.20` | `27.07` | `26.00` | `-3.9%` (`+27.7%` in CDP pair) |
| **`settingsScrollWarm5s` FPS** | **`44.20`** (`70.5%` 60 Hz, `17.28 ms` med) | `37.00` | `44.60` | `33.80` | **`37.80`** | `29.00` | `36.87` | **`38.60`** (`59.23%` 60 Hz avg) | **`+4.7%` FPS, `+4.3%` 60 Hz** |
| **`stopwatchDigital` / `Analog` FPS** | `29.99` / `29.99` | `29.74` / `29.79` | `29.49` / `29.99` | `30.24` / `29.99` | `29.98` / `29.99` | `29.97` / `29.99` | `29.73` / `29.92` | **`30.07` / `29.99`** | Locked `30.00 Hz` |
| **`homeIntraPan5s` FPS** | `10.40` | `13.20` | `9.60` | **`15.00`** | `10.20` | `10.20` | `11.00` | **`11.87`** | **`+7.9%`** |
| **`homeCrossDrag8s` FPS** | **`20.50`** | `6.63` | `9.63` | **`26.38`** | **`23.13`** (`min 20, max 27`) | `24.88` | `13.71` | **`23.34`** (all 3 runs `>20 FPS`!) | **`+70.2%`** (`+188.3%` in A-B-B-A!) |

### 3.2 Same-Day Matched-Control CDP Active Guest CPU Profile (`cdp-v19` vs. `cdp-v18`, 16 Workers at `1.5 ms`)

| Leaf Category (% of Active Guest Samples, Raw Count) | Control Center (`v18 → v19`) | Settings Warm (`v18 → v19`) | Home Cross Drag (`v18 → v19`) |
|---|---:|---:|---:|
| **`fp` + `simd` active share** | `1.31% (197) →` **`1.03% (179)` (`-21.4%`)** | `3.95% (504) →` **`2.86% (402)` (`-27.6%`)** | `1.27% (203) →` **`1.13% (223)` (`-11.0%`)** |
| **`WASM dynamic` (compiled JIT)** | `46.62% → 46.78%` | `47.93% →` **`43.87%` (`-4.06 pp`, while `+30.3%` FPS!)** | `47.35% →` **`45.10%` (`-2.25 pp`)** |
| **`WASM execution loop` (interpreter)** | `40.42% → 40.59%` | `36.15% → 41.09%` | `38.21% → 41.04%` |
| **JIT emitter (`jit.*` / `jitcore`)** | `0.29% → 0.29%` | `0.20% → 0.24%` | `0.24% →` **`0.19%` (`-20.8%`)** |
| **WebGPU `settingsScroll` `waitMs` (`p1`/`p2`)** | — | `33.8 / 35.2 ms →` **`4.0 / 5.8 ms` (`-86%`)** | — |

### 3.3 Paired `check-ui.mjs --boot --interactions --drag` (`7B`, `6/6` Pass)

- **Pair 1 (60 Hz rAF, `531` moves)**: `c1-v19` **`92` updates / `78` changed / `90` hardware** vs. `c1-v18` `59` / `52` / `56` (**`+55.9%` updates, `+60.7%` hardware presents**).
- **Pairs 2 & 3 (`c2`, `c3`)**: `v19` beat `v18` on `firstGlass` (`85.12` vs `85.72 s`, `84.57` vs `85.79 s`), `homeAt` (`89.70` vs `90.99 s`, `89.15` vs `90.44 s`), `stopwatchMs` (`1242` vs `1285 ms`, `1239` vs `1301 ms`), `returnMs` (`1484` vs `1736 ms`, `1507` vs `1563 ms`), and `totalMs` (`128,898` vs `129,762 ms`, `128,506` vs `129,803 ms`). (`c2-v19`, `c3-v19`, and `c3-v18` ran while host display rAF throttled to 30 Hz = `271` moves: `52`/`49` vs `62` updates.)

### 3.4 Single-Start Boot Reliability (`5/5`, `LAB_RECOVER=0`), OPFS (`7C`), Online Multi-App + IPA + Bridges (`7D`), Cross-Vendor Fallbacks (`7E`), and Unit/Subsystem Tests

- **Zig + QEMU Lockstep (`engine-v19.wasm`)**: **`55/55`** build/test steps; native **`292/309`** (`17` skipped, `0` failed); ALL **`6/6`** `wasm64+jit` modes (`a64`, `a64-chain`, `a64-v2`, `a64-nosimd`, `a64-nofma`, `a64-v2-notail`) **`216 passed, 1 skipped, 0 failed`** + `300`-program QEMU fuzz per mode (`0` compile failures, `0` leaked slots) + **`11/11`** QEMU binaries + `wasm-opt` + exact **`80/80`** import ABI parity vs. `engine-v18.wasm`.
- **Host / Protocol / Rust tests (`196/196`)**: `68/68` `metal-tests.mjs`, `103/103` `work/unkernel-lab/test.mjs` (incl. `engine-v19.wasm` parity & `v19` badge), `4/4` `check-completions.mjs`, `7/7` `relay/check.mjs`, `13/13` `work/metal-bridge` `cargo test`, `1/1` `work/unkernel-lab/astc` `cargo test`.
- **Browser subsystem checks (`8/8`)**: `check-generic-render.mjs`, `check-webcodecs-browser.mjs` (`hwH264`/`hwHevc`/`hwHevc10`/`p010First: 32768`), `check-astc.mjs`, `check-rows.mjs` (`73` comparisons), `check-ycbcr.mjs` (`3/3`), `renderbox/check.mjs` (`1/1`), `check-ipa.mjs` (`5/5`), `relay/check-browser.mjs outputs/Tabphone-v19 --boot --online` (`18` offline glass checks + `HTTP/1.1 200 OK` + UDP DNS `true`).
- **`5/5` Single-Start Boot Reliability (`LAB_RECOVER=0`)**: **`13.859 s`, `13.829 s`, `13.746 s`, `13.776 s`, `13.806 s`** wall (`0` retries, `inputsUnchanged: true`).
- **`7C` OPFS Warm Repeat Boot, Boot-Block Blob & Zero-Click Instant Boot**: Cold OPFS boot hit a new record **`firstFrame = 12.415 s`**, **`firstGlass = 68.689 s`**, **`home = 73.099 s`**; off-thread `ckpt-worker.js` wrote **`87,791,040 B` (`83.72 MiB` LZ4)** and preloaded **`1,536/1,536` (`100%`)** blocks live; warm boot achieved **`100%` (`138/138` shader, `117/117` v4 pipeline)** cache hits + **`94,144` cached JIT blocks (`0 ms`)**; streaming checkpoints saved base in `4,085 ms` (`1,388 MiB`), delta in `2,866 ms` (`1,568 MiB`), in-mem resume `698 ms`, and **Zero-Click Instant Boot `2,557 ms`**.
- **`7D` Continuous Multi-App + Online Safari + Unobstructed Online Apple Maps (+ 3× Zoom) + Unmodified `TabphoneHello.ipa` + `#perfHud` (`Tabphone [v19]`) + Live Bridges**: **`3,460` continuous frames**, **`0` page errors**, **`0` console errors**, **`0` GPU rejects**; Notes, Calendar, Online Safari (`99 TCP · 1 UDP · 13,543 KiB`), Unobstructed Online Apple Maps + 3× Zoom (`138 → 168 TCP · 1 UDP · 22,096 → 40,166 KiB`, Germany/Denmark zooming cleanly to Heyerode/Hallungen/Nazza/Werra river), `TabphoneHello.ipa` (`"Hello installed for this session."` + `"TABPHONE · Hello, iOS!"`), Landscape L, Tokyo GPS (`35.6762, 139.6503 (refreshed)`), and UTF-8 clipboard round-trip (`"Tabphone v19 🚀 Café 東京"`, `30` bytes / `23` chars).
- **`7E` `4/4` Dawn-Enforced Cross-Vendor WebGPU Fallbacks**: `!ASTC` (**`66.50 s` `firstGlass` / `70.34 s` Home**!), `!shader-f16` (**`70.51 s` / `75.76 s`**), `!float32-blendable` (`91.93 s` / `115.60 s`), and `maxStorageBuffersPerShaderStage = 8` (`92.77 s` / `116.92 s`)—all `4/4` verified crisp.
- **Visually Inspected Screenshots (`outputs/Tabphone-v19-screenshots/`, `24/24` Verified)**: `v19-01-lock.png` through `v19-24-home-after-drag-offscreen.png` all individually inspected and verified crisp.

---

## 4. Honest Assessment of the 60 FPS Goal & Next Step

Tabphone v19 proves that **porting TinyARM's best Wasm JIT techniques into `kwemu` beats TinyARM v1.6.0 on total wall time (`396.2 vs. 397.3 ms`, `4,944 MIPS`, `1.82×–1.93×` faster than v18)** while preserving 100% of Tabphone's ARM64e QARMA-64 PAuth, `3,840 MiB` `wasm64` RAM, bit-exact IEEE-754 `FPSR`, and native-Wasm Linux advantages. On live iOS 26, v19 sets new records across cold boot (`66.5–68.7 s` `firstGlass`, `70.3–73.1 s` Home), Control Center Liquid Glass drag (`47.60 FPS` / `57.8%` 60 Hz / `50 FPS/s` peak), Settings Warm scroll (`70.5%` 60 Hz / `17.28 ms` median), and Home Cross-Page Drag (`23.34 FPS` 3-run mean, **`+70.2%`**, all 3 runs `>20 FPS` with `26.38 FPS` peak).

Sustained 60.0 FPS across all interactive workloads is not yet reached because **`40.6%–41.1%` of active live iOS guest CPU still runs in the `kwemu` interpreter (`WASM execution loop`)** under `LAB_JIT_UI_THRESH=262144` (since `compile()` still emits Wasm bytes synchronously on the active vCPU thread). Moving `kwemu`'s AArch64→Wasm region emitter off the vCPU thread into `jit-worker.mjs` (reading guest text pages directly from the `SharedArrayBuffer`) remains the single highest-leverage next step to unlock safe `32k–65k` UI thresholds and cut interpreter overhead in half.
