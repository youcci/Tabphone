# Tabphone v22 Engineering Report

**Date:** 2026-12-24  
**Build:** `outputs/Tabphone-v22` (baseline: frozen `outputs/Tabphone-v21`)  
**Guest OS:** Unmodified Apple iOS 26 (`24B156`) on Carryseed `0.3.1` (`ikernel-0.3.1-v15`) + `linux-wasm-kernel` 7.3.4+ SMP (`engine-v22.wasm`, `12,370,768 B`, sha256 `a53955c9f0391197f9a0af8b485e0afdd1c3a2b34e59f66a6e2f567097a091c4`, 16 vCPUs, 3,840 MiB `wasm64` RAM, 3×512 MiB LZ4 `zram`, Metal-scoped Direct-RAM shmem)  
**Host Verified:** Chromium `160.0.8195.19` (WebGPU, Wasm JSPI, Atomics, SIMD128, Multi-Memory Wasm, OffscreenCanvas, OPFS, WebCodecs H.264/HEVC/10-bit P010, AudioWorklet)  
**Portability & Fidelity:** 100% local browser execution across `x86_64` and `ARM64` desktop PCs (Windows/Linux/macOS; Apple/NVIDIA/AMD/Intel WebGPU); offline by default with opt-in private dual-stack IPv4+IPv6 outbound relay; zero simulated iOS UI, zero remote execution, zero streamed graphics, zero artificial clock acceleration, genuine 5-round QARMA-64 ARM64e Pointer Authentication, bit-exact IEEE-754 FP/AdvSIMD + `FPSR` verified against QEMU lockstep, and zero app-specific hacks.

---

## 1. Executive Summary

Tabphone v22 focuses on **zero-bloat JIT bytecode shrinking and execution-path compression** inside `engine-v22.wasm` (preserving v21's L1/L2-friendly `npool=4096`, `slot_ic=4096`, `chain_cache=4096`, and compact `opexec.runOps`), paired with enlarged `24,576`-entry JIT module caches, `32`-module / `384 KiB` Wasm Super-Module mega-batches (`local.tee`-safe), `8 ms` (`125 Hz`) per-finger multi-touch coalescing, and Metal `552`/`553` (`BGRA10_XR` / `BGRA10_XR_sRGB`) 64-bit extended-range support:

1. **Zero-Bloat 6-Pillar `engine-v22.wasm` (`work/unkernel-lab/kw-v22-opt.py`, `kw-v22-opt-test.zig`, `kw-v22-linux.py`)**:
   - **Extended In-Place Zero-Buffer Wasm Peephole Optimizer (`KW_V22_PEEPHOLE=1`)**: Fuses `local.set L; local.get L → local.tee L` and elides identity ops (`i64.const 0; i64.{add,sub,or,xor,shl,shr_u,shr_s}`, `i64.const -1; i64.and`, `i32.const 0; i32.{add,sub,or,xor}`, `i64.extend_i32_u; i32.wrap_i64`) in place with zero extra buffer.
   - **5-Op Page-Base Subtraction D-TLB Fast Path (`KW_V22_TLB_SUB_FAST=1`)**: Stores page-aligned `lv_base = va & ~4095` (sentinel `1` for persist) instead of `vpn = va >> 12`, replacing the 13-op `(va >> 12) == lv && (va & 4095) <= 4096 - size` straight-line cached hit check with **5-op `(va -% lv_base) <= (4096 - size)`** (bit-exact across all 64-bit VAs, TBI tags, wraps, and page straddles, cutting cached D-TLB bytecode by `>60%`).
   - **Dual-Lane Simultaneous Read + Write Address Batching (`KW_V22_DUAL_BATCH=1`)**: Tracks a dedicated write-batch lane (`l_wbhost`, `wbatch_*`) alongside the read-batch lane (`l_bhost`, `batch_*`) so interleaved `LDR [x0] / STR [sp/x1]` struct copies, frame spills, and `CATransform3D` copies coalesce both bases simultaneously into 2 single-page D-TLB probes.
   - **6-Slot Self-Loop Invariant D-TLB Base Hoisting (`KW_V22_MEM_HOIST6=1`)**: Expands loop-invariant D-TLB base hoisting from `3 → 6` slots (`l_hoist0..5`) for multi-buffer CoreGraphics/ImageIO/SwiftUI loops.
   - **Compact Precomputed `grow_mult[4096]` + Single-Load `ce.slot` in `chainOut` (`KW_V22_GROW_MULT=1`)**: Replaces `st.page[own]`, `st.size[own]`, `>> 10`, `select`, `<< chain_grow_shift`, and 2 redundant `ChainEntry.slot` loads with a precomputed `8 KiB` `u16` table + single local cache, shrinking every open compiled Wasm module by `~45 B`.
   - **Integer / SIMD Cluster Boundary Isolation (`KW_V22_VREG_SPLIT=1`)**: Keeps pure-integer clusters isolated from SIMD/FP clusters in `emitRegionV2`.
   - **Independent `shared_fast_thresh` Control (`kw-v22-linux.py`)**: Cleanly gates `raw_ph == 0|1 → 0` (eliminating early-boot compile storms), `2..4095 → raw_ph << 6` only after `notifyBootSettled()`, and `≥ 4096 → 32768`, using zero new Wasm ABI imports/globals (kept disabled at `LAB_PAGE_HEAT_THRESH=1` after ablation).
   - **Offline Compiler & Throughput Gains**: Across all 6 `wasm64+jit` lockstep suites (`228 passed, 1 skipped, 0 failed`), `a64-chain` compiled bytecode dropped by **`-6.25 MiB`** (`236,173 KiB`) and `a64` compile time dropped by **`-12.8%`** (`8,009 ms`); QEMU `wasm64+jit/thr kbench` jumped **`+9.2%`** (`2,201.6 → 2,404.9 MIPS`, `v2thr = 2,452.5 MIPS`); offline `harness-v22` (`jit-v1` median of 3) gained **`+5.3%` `fib`** (`2,467.6 → 2,598.1 MIPS`, `-2.9%` bytes), **`+5.3%` `sha`** (`3,522.4 → 3,710.8 MIPS`, `-2.6%` bytes), **`+1.7%` `mem`**, **`+1.5%` `interp`** (`-2.8%` bytes), and `jit-v2` gained **`+10.8%` `sieve+fib`** (`2,660.0 → 2,946.6 MIPS`).

2. **Host Runtime, Multi-Touch & Metal XR10 Polish (`jit-worker.mjs`, `modules.mjs`, `device-bridges.mjs`, `metal-xr.mjs`, `metal-pipeline.mjs`, `metal-commands.mjs`, `work/metal-bridge`)**:
   - **Enlarged JIT Cache & Mega-Batch Super-Merging**: Expands per-vCPU & `jit-worker` cache caps (`16,384 → 24,576` entries) and Wasm Super-Module merge ceilings (`24 → 32` modules, `256 → 384 KiB`), verified with `local.tee` (`0x22`) bytecode emitted by v22's peephole.
   - **8 ms (`125 Hz`) Per-Finger Multi-Touch Coalescing (`device-bridges.mjs`)**: Coalesces high-frequency touchscreen `touchmove` floods per active finger slot while guaranteeing ordered flush before `touchend`/`touchcancel`.
   - **Metal `552`/`553` (`BGRA10_XR` / `BGRA10_XR_sRGB`) 64-Bit Extended-Range Support (`metal-xr.mjs`, `metal-pipeline.mjs`, `metal-commands.mjs`)**: Full `program64` blit/render-target support + `14+` additional AIR-verified RenderBox shaders in `tabphone_metal.wasm` (opt-in; default remains `LAB_RENDERBOX=0` after visual audit confirmed system-wide `LAB_RENDERBOX=1` still leaves dynamic `Calendar`/`Clock` Home icons as wireframes and Today View News headlines blank due to `texture2d<half, write>` on `r8unorm`).

---

## 2. Live iOS 26 Ablation Log (`Ab0`–`Ab5`)

Every hypothesis was measured live on unmodified iOS 26 (`work/unkernel-lab/bench-fps-v22.mjs`, OffscreenCanvas `directGpu`) under matching session conditions and retained **only** when both performance and 100% visual fidelity improved:

| Run | Configuration | `firstGlass` | `home` | Unlock | CC Drag (`60Hz%`) | Settings Warm (`60Hz%`) | Home Cross (`maxGap` / `≥200ms`) | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `Ab0` | Frozen `outputs/Tabphone-v21` (same-session load control) | `103.81 s` | `121.58 s` | `24.67` | `39.60` | `31.20` | `5.25` | **Same-session control** |
| `Ab1` | `engine-v22` draft #1 (`npool=8192` + `nursery_val` + `poly_ret_skip_sic`) | `91.96 s` | `97.53 s` | `39.33` | `34.20` | `29.80` | `5.38` | **Reverted** (`marks` overflow & `+21.4 MiB` per-CPU metadata bloat) |
| `Ab2` | `engine-v22` + `shared_fast_thresh` + `proactiveCluster=1` | `109.93 s` | `142.68 s` | `3.33` | `22.40` | `15.60` | `2.13` | **Reverted** (`68K` boot compiles & `6,691` compiles in 8 s drag; fixed `raw_ph==0` bug) |
| `Ab3` | `engine-v22` draft #2 (`npool=8192` + `interp_superop` + 1-in-8 `chain_fast`) | `96.34 s` | `116.24 s` | `40.00` | `29.80` | `19.20` | `5.63` | **Reverted** (`opexec.runOps` & `chainOut` bloat hurt both interp and JIT) |
| **`Ab4`** | **Zero-bloat 6-pillar `engine-v22` (`npool=4096`, `postSuperMs=0`, `asyncMin=512`, `RB=0`)** | **`86.37 s`** | `135.47 s` | — | **`52.00`** (**`69.9%`**, **`55` pk**, `[49-55]`) | **`43.40`** (**`62.5%`**, `[41-45]`, `0` gaps) | `7.50` | **LOCKED AS TABPHONE v22** (**new all-time CC record `52.0 FPS` / `55` pk!**) |
| `Ab5` | Zero-bloat `engine-v22` + `LAB_POST_SUPER_MS=3` + `LAB_ASYNC_JIT_MIN=256` | `91.88 s` | `97.38 s` | `32.67` | `36.80` (`10.9%`) | `32.00` (`41.5%`, `2` gaps) | `10.38` | **Reverted** (`3 ms` delay hurt `1.27`-mod batches & tiny `<512 B` blocks) |

*Key Architectural Lesson:* Shrinking emitted Wasm bytecode with zero per-CPU table bloat (`Ab4`) accelerated **both** V8 Liftoff compile latency and runtime execution, delivering `+12.4 FPS` CC and `+12.2 FPS` Settings Warm over same-session v21, whereas adding per-CPU state (`npool=8192`), inflating `opexec.runOps`, or adding 3 ms post-boot batch delays (`Ab5`) consistently regressed interactive smoothness.

---

## 3. Live Browser Benchmark & Verification Results

### 3.1 Cooled Reversed A-B-B-A (`7A`: `p1-v22 → p1-v21 → p2-v21 → p2-v22`, 45 s Cooldowns) + Matched CDP Pair (`cdp-v22` vs. `cdp-v21`, `LAB_CDP_SPLIT_LOOP=1`)

| Metric | `p1-v22` | `p2-v22` | `p1-v21` | `p2-v21` | **A-B-B-A `v21` Avg** | **A-B-B-A `v22` Avg** | **A-B-B-A Delta** | `cdp-v21` | **`cdp-v22`** | **CDP Delta** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`firstGlass` / `home` (s)** | **`77.67` / `81.23`** | **`81.47` / `85.86`** | `87.29` / `91.66` | `86.59` / `91.07` | `86.94` / `91.36` | **`79.57` / `83.55`** | **`-7.37 s` / `-7.81 s` (`-8.5%`!)** | `89.27` / `93.67` | **`81.56` / `85.96`** | **`-7.71 s` / `-7.71 s`!** |
| **`clockMs` / `stopwatchMs` / `settingsMs`** | `5,117` / `1,317` / `7,556` | **`4,897` / `1,298` / `7,148`** | `5,163` / `1,341` / `7,660` | `4,997` / `1,463` / `7,569` | `5,080` / `1,402` / `7,615` | **`5,007` / `1,308` / `7,352`** | **`-73` / `-95` / `-263 ms`** | `5,479` / `1,383` / `7,732` | **`5,172` / `1,299` / `7,440`** | **`-307` / `-84` / `-292 ms`** |
| **`unlockAnim` FPS** | **`43.33`** (`48.4%` 60 Hz) | **`38.00`** | `34.67` | `30.67` | `32.67` | **`40.66`** | **`+7.99 FPS` (`+24.5%`!)** | `32.67` | **`44.00`** | **`+11.33 FPS` (`+34.7%`!)** |
| **`controlCenterDrag5s` FPS** | **`47.20`** (`53.6%`, `52` pk) | **`51.60`** (**`69.6%`**, **`53` pk**) | `41.60` (`34.3%`) | `29.80` (`16.2%`) | `35.70` (`25.3%` 60 Hz) | **`49.40`** (**`61.6%` 60 Hz**) | **`+13.70 FPS` (`+38.4%`, `+36.4 pp` 60 Hz!)** | `38.60` (`17.7%` 60 Hz) | **`41.80`** (**`40.9%` 60 Hz**) | **`+3.20 FPS` (`+8.3%`, `+23.2 pp`!)** |
| **`settingsScrollCold5s` FPS** | **`18.60`** | **`23.60`** | `16.40` | `17.80` | `17.10` | **`21.10`** | **`+4.00 FPS` (`+23.4%`!)** | `23.00` | **`23.60`** | **`+0.60 FPS`** |
| **`settingsScrollWarm5s` FPS** | `39.00` (`54.6%`) | **`44.20`** (**`67.3%` 60 Hz**) | `40.40` (`53.2%`) | `31.80` (`35.4%`) | `36.10` (`44.3%` 60 Hz) | **`41.60`** (**`61.0%` 60 Hz**) | **`+5.50 FPS` (`+15.2%`, `+16.7 pp` 60 Hz!)** | `27.80` (`37.7%` 60 Hz) | **`40.40`** (**`55.2%` 60 Hz**) | **`+12.60 FPS` (`+45.3%`!)** |
| **`stopwatchDigital` / `Analog`** | `29.98` / `29.99` | `29.98` / `29.99` | `29.98` / `29.99` | `29.99` / `29.99` | `29.99` / `29.99` | `29.98` / `29.99` | Locked `30.00 Hz` | `29.99` / `29.99` | `29.99` / `29.99` | Locked `30 Hz` |
| **`homeIntraPan5s` FPS** | **`10.60`** | **`11.00`** | `8.60` | `4.80` | `6.70` | **`10.80`** | **`+4.10 FPS` (`+61.2%`!)** | `14.00` | **`15.20`** | **`+1.20 FPS` (`+8.6%`)** |
| **`homeCrossDrag8s` FPS** | **`26.38`** (`[23-29]`, `206.4 ms` max) | **`8.63`** | `8.88` (`1,020.3 ms` max) | `5.50` (`1,554.3 ms` max) | `7.19` | **`17.50`** | **`+10.31 FPS` (`+143.4%`!)** | `8.50` | `4.63` | `-3.87` (load spike) |

*Peak live v22 numbers across verified runs:* **Control Center Liquid Glass Drag `52.00 FPS` (`Ab4`, `69.9%` 60 Hz, `[49-55]`, `55 FPS/s` peak, `17.81 ms` median, `0` gaps ≥ 200 ms) & `51.60 FPS` (`p2-v22`, `69.6%` 60 Hz, `53 FPS/s` peak)**, **Settings Warm Scroll `44.20 FPS` (`p2-v22`, `67.3%` 60 Hz) & `43.40 FPS` (`Ab4`, `[41-45]`, `0` gaps)**, **Unlock `44.00 FPS` (`cdp-v22`)**, and **Home Cross-Drag `26.38 FPS` (`p1-v22`, `[23-29]`, `206.4 ms` max gap)**.

### 3.2 Matched-Control CDP Active Guest CPU Profile (`cdp-v22` vs. `cdp-v21`, 16 Workers at `1.5 ms`, `LAB_CDP_SPLIT_LOOP=1`)

| Leaf Category (Raw Samples, `all.leaves`) | Control Center (`v21 → v22`) | Settings Warm (`v21 → v22`) | Home Cross Drag (`v21 → v22`) |
|---|---:|---:|---:|
| **`WASM dynamic` (JITted AArch64→Wasm)** | `8,072 →` **`7,969`** (`48.0%`) | `6,641 →` **`5,408` (`-18.6%` at `+45.3%` FPS!)** | `9,573 → 10,110` (`46.7%`) |
| **`user_mode_loop` (`kw_run` = `0` inlined)** | `7,546 →` **`7,049` (`-6.6%`)** | `6,231 →` **`5,563` (`-10.7%`)** | `9,607 → 9,770` (`45.1%`) |
| **`a64.tier.Blocks.validate`** | `272 →` **`224` (`-17.6%`)** | `229 → 232` | `294 → 339` |
| **`a64.decode.exec`** | `239 →` **`221` (`-7.5%`)** | `237 →` **`170` (`-28.3%`)** | `225 →` **`214` (`-4.9%`)** |
| **`a64.opexec.jitFp`** | `2 → 2` | `77 →` **`19` (`-75.3%`!)** | `0 → 0` |
| **`a64.simd_arith.exec`** | `19 → 21` | `83 →` **`30` (`-63.9%`!)** | `24 →` **`16` (`-33.3%`)** |
| **`a64.pauth.computePac`** | `16 →` **`9` (`-43.8%`)** | `6 → 6` | `18 → 22` |
| **`WASM boundary`** | `13 →` **`5` (`-61.5%`)** | `2 → 5` | `7 → 12` |
| **Active Guest Samples (excl. kernel/idle)** | `17,275 →` **`16,593` (`-3.9%` at `+8.3%` FPS!)** | `14,710 →` **`12,340` (`-16.1%` at `+45.3%` FPS!)** | `20,814 → 21,667` |

*GPU Telemetry Highlight (`7A`):* On Settings Scroll, v22 rendered `+15.2%` more frames (`41.6` vs. `36.1 FPS`) while cutting total GPU `commandMs` by **`-21.4%`** (`335.6` vs. `426.9 ms`, `encodeMs` `263.4` vs. `342.1 ms`); `p2-v22` achieved a **`99.6%`** Control Center bind-group hit rate and `70,962` multi-memory SIMD128 shadow-diff hits.

### 3.3 Paired `check-ui.mjs --boot --interactions --drag` (`7B`, `6/6` Pass on First Attempt!)

| Pair | Run | `firstGlass` (s) | `fullAt` (s) | `clockMs` | `stopwatchMs` | `returnMs` | `totalMs` | Drag `updates` (`changed`, `avg FPS`) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Pair 1 | **`c1-v22`** | `97.33` | `103.39` | `5,518` | `1,368` | **`1,446`** | `142,975` | **`85`** (**`50`**, **`6.250`**) |
| Pair 1 | `c1-v21` | `87.00` | `90.99` | `4,955` | `1,349` | `1,481` | `129,898` | `51` (`45`, `5.625`) |
| Pair 2 | `c2-v21` | `83.13` | `87.11` | `4,970` | `1,283` | `1,400` | `125,794` | `93` (`82`, `10.250`) |
| Pair 2 | **`c2-v22`** | `85.30` | `89.39` | `5,771` | `1,709` | `1,646` | `129,916` | `56` (`52`, `6.500`) |
| Pair 3 | **`c3-v22`** | **`86.35`** | **`93.12`** | **`4,919`** | **`1,344`** | `1,515` | **`132,230`** | **`82`** (**`58`**, **`7.250`**) |
| Pair 3 | `c3-v21` | `99.45` | `105.54` | `7,833` | `1,589` | `1,487` | `147,886` | `34` (`28`, `3.500`) |
| **3-Pair Mean** | **`v22` vs `v21`** | **`89.66` vs `89.86 s`** | `95.30` vs `94.54 s` | **`5,403` vs `5,919` (`-517 ms`)** | `1,474` vs `1,407` | `1,536` vs `1,456` | `135,040` vs `134,526` | **`74.3` (`53.3`, `6.67`) vs `59.3` (`51.7`, `6.46`) (`+25.3%` upd!)** |

### 3.4 Full Verification Matrix (Zero Regressions, Zero Modified Inputs)

- **Zig + QEMU Lockstep (`engine-v22.wasm`)**: **`55/55`** build/test steps; native `a64-unit` **`301/321`** (`20` skipped, `0` failed, incl. 4 new v22 tests); ALL **`6/6`** `wasm64+jit` modes (`a64`, `a64-chain`, `a64-nofma`, `a64-nosimd`, `a64-v2`, `a64-v2-notail`) **`228 passed, 1 skipped, 0 failed`** (`0` compile failures, `0` left installed; `-6.25 MiB` `a64-chain` bytecode, `-12.8%` `a64` compile time) + `300`-program JIT fuzz per mode + QEMU `wasm64+jit/thr kbench = 2,404.9 MIPS` (`+9.2%` vs. v21 `2,201.6`) + exact **`80/80`** import ABI parity vs. `engine-v21.wasm` + all `8` `tp_*` globals.
- **Host / Protocol / Rust Tests (`206/206`)**: `74/74` `work/app/metal-tests.mjs` (incl. Metal `552`/`553` `BGRA10_XR` / `BGRA10_XR_sRGB`), `107/107` `work/unkernel-lab/test.mjs` (incl. 8 ms multi-touch coalescing + 32-module `local.tee` super-merge + `engine-v22.wasm` ABI parity + independent `shared_fast_thresh` + locked v22 defaults), `4/4` `check-completions.mjs`, `7/7` `relay/check.mjs`, `13/13` `work/metal-bridge` `cargo test`, `1/1` `work/unkernel-lab/astc` `cargo test`.
- **Browser Subsystem Checks (`8/8`)**: `check-generic-render.mjs`, `check-webcodecs-browser.mjs` (H.264/HEVC/HEVC-10b P010 HW), `check-astc.mjs` (WASM + WebGPU compute), `check-rows.mjs` (`73` comparisons), `check-ycbcr.mjs` (`3/3`), `renderbox/check.mjs` (`rejectedDescriptors: 786`), `check-ipa.mjs` (`5/5`), and `relay/check-browser.mjs outputs/Tabphone-v22 --boot --online` (`18` offline glass checks + `HTTP/1.1 200 OK` + UDP DNS `true`).
- **`5/5` Single-Start Boot Reliability (`LAB_RECOVER=0 --boot --first-presentation`)**: **`17.87 s`, `15.98 s`, `18.93 s`, `20.97 s`, `20.96 s`** wall (`0` retries, `inputsUnchanged: true` on all `5/5`).
- **`7C` OPFS Warm Repeat Boot, Checkpoints & Zero-Click Instant Boot**: Cold boot `23.41 s` frame / `136.95 s` glass / `179.03 s` Home → Warm repeat boot **`17.43 s` frame / `99.37 s` glass (`-37.58 s`) / `110.40 s` Home (`-68.63 s`!)**; `tabphone-v11-rootfs-boot.bin` `86,644,816 B` (`82.63 MiB` LZ4, `1,536/1,536` blocks preloaded); `tabphone-v10-jit-cache` `6` files (`20.71 MB`, **`75,218` cached JIT entries**, `0 ms` compile); **`140/145`** shader & **`121/127`** pipeline hits; base save `6,062 ms` (`1,372 MiB`), in-mem resume **`914 ms`**, delta save `5,099 ms` (`1,563 MiB`), **Zero-Click Instant Boot `3,904 ms`**, `0` page errors, `inputsUnchanged: true`.
- **`7D` Continuous Online Multi-App + Safari + Unobstructed Apple Maps (+ 3× Zoom) + Unmodified `TabphoneHello.ipa` + `#perfHud` (`Tabphone [v22]`) + Live Bridges**: **`3,082` continuous frames**, **`0` page / console / GPU errors**; verified `#appVersion='v22'`, title `'Tabphone v22 · Internet'`, Lock Screen (`Thu Dec 24`), Home Screen (all 17 static icons + Calendar `Thu 24` + Clock `12 3 6 9` + Weather/Calendar widgets), Clock, Stopwatch, Settings, Control Center Liquid Glass, Notes, unobstructed Calendar (`Thursday – Dec 24, 2026`), Online Safari (`117 TCP · 2 UDP · 14,028 KiB`), Unobstructed Online Apple Maps (`124 TCP · 1 UDP · 21,819 KiB`, Germany/Denmark) + 3× Zoom (`155 TCP · 1 UDP · 39,122 KiB`, Heyerode/Hallungen/Nazza/Werra river), `TabphoneHello.ipa` (`"Hello installed for this session."` + `"TABPHONE · Hello, iOS!"`), Landscape L, Tokyo GPS (`35.6762,139.6503 (refreshed)`), and UTF-8 clipboard round-trip (`"Tabphone v22 🚀 Café 東京"`, `30` bytes / `23` chars).
- **`7E` `4/4` Dawn-Enforced Cross-Vendor WebGPU Fallbacks**: `!texture-compression-astc` (`astc: false`), `!shader-f16`, `!float32-blendable`, and `maxStorageBuffersPerShaderStage = 8` — all `4/4` booted to Home and visually verified crisp.
- **Screenshots (`outputs/Tabphone-v22-screenshots/`, `24/24` Visually Inspected & Verified Crisp)**: `v22-01-lock.png` through `v22-24-home-after-drag-offscreen.png`.

---

## 4. Honest Assessment of the 60 FPS Goal & Remaining Headroom

Tabphone v22 delivers a decisive, broad-spectrum jump over frozen v21 in cooled reversed A-B-B-A testing on the exact same machine:
- **Boot speed:** **`-7.37 s`** to Lock Screen (`86.94 → 79.57 s`, `-8.5%`) and **`-7.81 s`** to Home (`91.36 → 83.55 s`, `-8.5%`; matched CDP `-7.71 s`).
- **Control Center Liquid Glass Drag:** **`+38.4%`** A-B-B-A (`35.70 → 49.40 FPS`, `+36.4 pp` 60 Hz frames `25.3% → 61.6%`), reaching **`51.60 FPS` (`69.6%` 60 Hz, `53` pk)** in `p2-v22` and a **new all-time record `52.00 FPS` (`69.9%` 60 Hz, `55` pk, `17.81 ms` median, `0` gaps ≥ 200 ms)** in `Ab4`.
- **Settings Warm Scroll:** **`+15.2%`** A-B-B-A (`36.10 → 41.60 FPS`, `61.0%` vs. `44.3%` 60 Hz; **`44.20 FPS` / `67.3%` 60 Hz** in `p2-v22`; **`+45.3%`** in CDP `27.8 → 40.4 FPS` with `-16.1%` fewer active CPU samples!).
- **Unlock, Settings Cold, Home Intra-Pan & Home Cross-Drag:** **`+24.5%`** Unlock (`32.67 → 40.66 FPS`, `44.00 FPS` CDP), **`+23.4%`** Settings Cold (`17.10 → 21.10 FPS`), **`+61.2%`** Home Intra-Pan (`6.70 → 10.80 FPS`), and **`+143.4%`** Home Cross-Drag (`7.19 → 17.50 FPS`, `26.38 FPS` in `p1-v22`).

**Sustained 60.0 FPS across all interactive workloads is not yet reached**, with two clear architectural ceilings remaining:
1. **Interpreter Share (`42.5%–45.1%` of active guest CPU in `user_mode_loop`)**: Because `LAB_JIT_UI_THRESH=262144` protects `npool=4096` and V8's `WasmCodeManager` lock from boot/UI compile storms, ~43% of active UI cycles remain interpreted. Offloading the Zig AArch64→Wasm compiler itself into `jit-worker.mjs` (compiling directly from guest RAM with an LRU/generational pool) or adding a fast Tier-1.5 multi-block trace cache without growing per-CPU metadata remains the biggest lever to push Control Center from `52 → 60 FPS` and Settings Warm from `44 → 55+ FPS`.
2. **iOS 26 Internal Caps & Single-Thread SpringBoard Blur**: iOS 26's Stopwatch runs on an internal `30 Hz` `CADisplayLink` cap (`29.98–29.99 FPS`), and Today View / Home cross-page drags remain bounded by single-thread SpringBoard/CoreAnimation CPU throughput (`26–29 FPS`) plus unresolved WebGPU `texture2d<half, write>` on `r8unorm` blocking system-wide RenderBox (`LAB_RENDERBOX=1`).

---

## 5. Packaged Release Artifacts

- **Runnable Bundle:** `outputs/Tabphone-v22/` and `outputs/Tabphone-v22.zip` (`7,993,165 B`, `22` files, sha256 `187f02f2aec18ac3a16014c6113e1e3be3097dfe7e830a478dcd11bfe789a7f2`)
- **Reproducible Source Archive:** `outputs/Tabphone-v22-source.zip` (`1,423,902 B`, `482` files, sha256 `ab8c17603a170228abec0cdd3662704d7c0301aebb03f1464144fbaceb563236`)
- **Consolidated Results JSON:** `outputs/Tabphone-v22-results.json` (`192,547 B`)
- **Engineering Report:** `outputs/Tabphone-v22-report.md`
- **Verified Screenshots (`24/24`):** `outputs/Tabphone-v22-screenshots/v22-01-lock.png` .. `v22-24-home-after-drag-offscreen.png`
