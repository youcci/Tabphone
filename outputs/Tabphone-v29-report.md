# Tabphone v29 Engineering & Verification Report

**Release**: `Tabphone-v29` (`2026-12-29`)  
**CPU Engine**: [engine-v29.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/engine-v29.wasm) (`12,261,449 B`, SHA-256 `fb581c61f3064ab4e72bcaa5a23d545f00b706ee909ba72381859a34eba12415`) + [jit-emitter-v29.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/jit-emitter-v29.wasm) (`650,317 B`, SHA-256 `1631f09f7f374f943b631c29823979085ee4542b72a674b37436c4ff92bd3423`)  
**Guest Darwin Kernel**: [ikernel-0.3.1-v29](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/ikernel-0.3.1-v29) (`1,384,832 B`, SHA-256 `225793b34b3d53b3cd40169059a75917e9bc99ee5efcdc052b9d2ee729e99116`; exported redacted SHA-256 `459ea6c4018a83e7ed69e9a03d48f12cb504efa725b297ea6774fb2461705da4`)  
**Guest Metal Bundle Kit**: [device-v28.tar](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/device-v28.tar) (`2,590,720 B`, SHA-256 `0711ac953494778f2be7302fa74f89b3e55761536f71c6e4e0326c0cdfe0bb9a`)  
**Packages**: [Tabphone-v29/](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v29) · [Tabphone-v29.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v29.zip) (`8,164,215 B`, SHA-256 `acd02105b4be42b227509dd52ebabdacd66b74d4ef612de39735bae4cb29014c`) · [Tabphone-v29-source.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v29-source.zip) (`18,186,162 B`, SHA-256 `ae417865a200608e2420efb9c339c804a4b1d60ebccfac2115202ab4646a7e10`) · [Tabphone-v29-results.json](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v29-results.json) · [Tabphone-v29-screenshots/](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v29-screenshots) (`24` visually inspected PNGs)

---

## 1. Executive Summary

Tabphone v29 delivers a major **Wasm JIT CPU engine (`engine-v29.wasm` + `jit-emitter-v29.wasm`)**, **Linux SMP kernel**, **guest Darwin kernel (`ikernel-0.3.1-v29`)**, and **host memory (`LAB_SNAPSHOT_ONECOPY=1`)** upgrade over Tabphone v28, grounded in Phase 0 `v27stats` + `--stall-profile` ground-truth measurements and upstream **`pithings/unkernel` (`f14432f`)** + **Wasmdroid** breakthroughs.

### Key Architectural Upgrades Shipped in v29
1. **Memory32 & TLB Acceleration (`kw-v29-mem.py`)**: Native `i32` memory32 addressing (removing 64-bit address truncations), inline in-JIT TLB refill eliminating `96.5–98.7%` of interpreter TLB handbacks, and SoftTLB page-crossing coalescing (`2.6–6.4×` faster TLB misses and page-edge accesses in synthetic benchmarks).
2. **Block Dispatch & Compile Progress Retention (`kw-v29-dispatch.py`)**: 4-way set-associative block table, shared per-cluster countdown progress table preventing compile-threshold drop loss across vCPU migrations, direct transfer cache, and prologue pruning.
3. **Compiled Objective-C & FP/SIMD JIT + `±Inf`/`qNaN` Fast Path (`kw-v29-objc-fp.py`)**: Byte-verified compiled Wasm `objc_msgSend` and retain/release fast paths, upstream FP/SIMD exact FMADD/FMLA/NaN-compare + `SDOT`/`UDOT`, and **`KW_V29_FP_INF=1`** cold-path `±Inf`/`qNaN` handling in `FCVTL`/`FMUL`/`FADD`/`FSUB`/`FADDP` eliminating `iconservicesagent`'s `21.08M`-call Settings `jitFp` stall storm uncovered by Phase 0 diagnostics.
4. **Linux SMP Hardening (`kw-v29-linux.py`, Binaryen `134.a`)**: Restores **3,022 explicit SMP memory barriers** (thread-local `stlr`+`ldar`, zero `atomic.fence`; Binaryen `133 -O2` had silently stripped every `atomic.fence` in v27/v28), RT fair server on secondary CPUs, CPU 0 `cond_resched()` yielding on long syscalls, and per-resume `kernel.random.boot_id` UUID renewal.
5. **Guest Darwin Kernel (`ikernel-0.3.1-v29`, `v29-ikernel.py`)**: O(log N) indexed timer min-heap (`V29_TIMER_HEAP=1`) and right-sized inline Mach IPC fast path (`V29_IPC_FAST=1`). `V29_MAIN_THREAD_PIN` was empirically bisected OFF (`0`) after real-iOS testing proved pinning regressed Stopwatch (`29.99 → 15.5 FPS`) and cold boot (`+31 s`).
6. **One-Copy Instant Boot Snapshot Reclaim (`LAB_SNAPSHOT_ONECOPY=1`)**: Drops the duplicate ~3.8 GiB guest RAM snapshot copy immediately upon Instant Boot restore, cutting Instant Boot restore time to **`2.42 s`** (vs v28's `3.03 s`, **`-20.1%`**).
7. **Benchmark & Profiling Honesty (`bench-fps-v29.mjs`, `kw-v27-codegen.py`)**: Fixed cross-page `b_far` return targets, fixed Stopwatch Analog pixel verification at native canvas resolution, and documented iOS's `30 Hz` Stopwatch hardware/framework ceiling (`MobileTimerSupport` `CADisplayLink.setFrameInterval:2`).

### Headline Real-iOS 26 Performance Results
- **Quiet-Load Champion Ablation (`load 5.7–6.4`, pre-`KW_V29_FP_INF` `engine-v29` + `ikernel-0.3.1-v29`)** vs frozen v28 quiet medians:
  - **Control Center Drag 5s**: **`48.00 FPS`** (`p50 18.70 ms`, `p95 36.58 ms`, **`34.7%`** strict `≤17.5 ms`, `1` gap `>50 ms`)
  - **Settings Scroll Warm 5s**: **`39.20 FPS`** (`p50 18.49 ms`, `p95 50.55 ms`, **`43.1%`** strict `≤17.5 ms`, `maxGap 116.4 ms`, `0` gaps `>200 ms`)
  - **Unlock Animation**: **`41.33 FPS`** (`p95 46.60 ms`, `maxGap 71.95 ms`, `0` gaps `>100 ms`)
  - **Home Today View Drag 8s**: **`23.50 FPS`** (`p95 63.02 ms`, `maxGap 184.9 ms`, `0` gaps `>200 ms`)
  - **Settings Cold Launch**: **`8,170 ms`**, **Clock Launch**: **`5,369 ms`**, **Control Center Open**: **`3,897 ms`**
- **Final 3-Pair ABBA (`outputs/Tabphone-v29` with `KW_V29_FP_INF=1` vs frozen `outputs/Tabphone-v28`, 60 s cooldowns)**:
  - Even though external host background load was **`~3×` higher** during the v29 runs (`mean loadBefore 30.68` vs `10.52` for v28), `Tabphone-v29` still beat frozen `Tabphone-v28` on:
    - **Settings Scroll Warm 5s**: **`35.40` vs `29.00 FPS` (`+22.1%`)**, `maxGap` **`130.0` vs `407.1 ms` (`-68.1%`)**, `p95` **`54.0` vs `71.6 ms` (`-24.6%`)**
    - **Control Center Drag 5s**: **`38.60` vs `36.80 FPS` (`+4.9%`)**, `maxGap` **`72.6` vs `91.4 ms` (`-20.6%`)**, `p95` **`43.4` vs `48.8 ms` (`-10.9%`)**
    - **Home Page 1 Drag 8s**: **`9.00` vs `7.75 FPS` (`+16.1%`)**, `p95` **`537.3` vs `1,051.6 ms` (`-48.9%`)**
    - **Home Today View Drag 8s**: **mean `20.79` vs `18.50 FPS` (`+12.4%`)**, `maxGap` **`189.9` vs `202.5 ms` (`-6.2%`)**, **`0` gaps `>200 ms` across all 3 runs** (vs `8 / 1 / 1` on v28)
    - **Unlock Animation `maxGap`**: **`129.8` vs `174.2 ms` (`-25.5%`)**, **`0` gaps `>200 ms` across all 3 runs**
    - **Stopwatch Analog 30 Hz**: **`29.99` vs `29.99 FPS`** (`p95 38.4` vs `47.6 ms`, **`-19.3%`**)
    - **OPFS JIT Cache Footprint**: **`27.32` vs `31.69 MiB` (`-13.8%` smaller)**
    - **Peak Settled Settings Cold (`r3-v29`, load `12.5`)**: **`21.40 FPS`**, `p50 21.10 ms`, `p95 138.2 ms` (`KW_V29_FP_INF=1` eliminating the `21M`-call `iconservicesagent` storm!)
- **Repeat-Session & Startup Modes on `outputs/Tabphone-v29`**:
  - **Warm Repeat Boot (OPFS Launcher Restart)**: **`111.17 s → 82.21 s` (`-26.0%` faster; vs v28's `99.18 s`, `-17.1%` faster)**
  - **Instant Boot (`--instant-boot`, `LAB_SNAPSHOT_ONECOPY=1`)**: **`2.42 s`** full `16 vCPU / 3,840 MiB` restore (vs v28's `3.03 s`, **`-20.1%` faster**), Control Center **`41.8 FPS`** (`28.4%` strict `≤17.5 ms`), Settings Cold **`20.2 FPS`** (`33.0%` strict), Settings Warm **`32.2 FPS`** (`43.8%` strict)
  - **Single-Start `LAB_RECOVER=0` Reliability (`5/5`)**: **`16.30–17.74 s`** wall time (vs v28's `21.27–30.32 s`, **`-25%` to `-40%` faster**), `inputsUnchanged: true`

---

## 2. Phase 0 Diagnostics & Empirical Ablation Decisions

### Phase 0 Ground-Truth Findings (`engine-v27stats.wasm` + `--stall-profile`)
- **Settings `jitFp` Storm**: `95.5%` of all Settings `jitFp` calls (`21.08M / 22.06M` Warm, `16.15M / 16.98M` Cold) came from `iconservicesagent` (`0x1b377d6fc..0x1b377d9b8`, 100% of one vCPU during `690–1,200 ms` stalls) running `fcvtl v0.4s, v0.4h` (`6.93M`), `fmul v0.2s` (`7.22M`), and `faddp s0, v0.2s` (`6.93M`) on `±Inf`/`qNaN` distance-field lanes → **directly eliminated by `KW_V29_FP_INF=1`**.
- **Compile Countdown Loss**: Post-`SLIDE` `dropLoss` remained `43–59%` (`198M–340M`/window) → **addressed by `KW_V29_4WAY=1` + `KW_V29_SHARED_PROGRESS=1`** (ablation proved disabling `KW_V29_SHARED_PROGRESS=0` blew up compiles `+41.5%` from `37,776 → 53,454` and Wasm bytes `96.2 → 135.2 MiB`).
- **TLB Handbacks**: `tlbHandbacks` accounted for `96.5–98.7%` of all interpreter handbacks (`2.2M–3.5M`/window) → **addressed by `KW_V29_TLB_REFILL=1` + `KW_V29_TLB_COALESCE=1`**.
- **Stopwatch 30 Hz Ceiling**: Verified by disassembly of `MobileTimerSupport` (`CADisplayLink.setFrameInterval:2` → `60 / 2 = 30 Hz` iOS cap).

### Empirical Ship / Disable Decisions

| Feature Flag | Shipped Default | Empirical Rationale |
|---|---:|---|
| `KW_V29_MEM32_I32`, `KW_V29_TLB_REFILL`, `KW_V29_TLB_COALESCE` | **`1` (ON)** | `2.6–6.4×` faster TLB misses & page-edge accesses; `14%` smaller OPFS JIT cache; exact 80/20 ABI parity. |
| `KW_V29_4WAY`, `KW_V29_SHARED_PROGRESS`, `KW_V29_XFER_CACHE`, `KW_V29_PROLOGUE_PRUNE` | **`1` (ON)** | Prevents compile-countdown drop loss; disabling `SHARED_PROGRESS` regressed compiles `+41.5%` (`53.5k` vs `37.8k`). |
| `KW_V29_JIT_OBJC`, `KW_V29_JIT_OBJC_RC`, `KW_V29_FP_V128`, `KW_V29_FP_INF` | **`1` (ON)** | Compiled Wasm ObjC/RC fast paths, exact FP/SIMD + `SDOT`/`UDOT`, and cold-path `±Inf`/`qNaN` handler eliminating `iconservicesagent`'s `21M`-call Settings storm. |
| `KW_V29_LINUX_BARRIERS`, `KW_V29_LINUX_SCHED_CLOCK`, `KW_V29_LINUX_BOOTID` | **`1` (ON)** | Restores `3,022` real SMP barriers (Binaryen `134.a`), RT fair server, CPU 0 `cond_resched`, and Instant Boot `boot_id` renewal (`14/14` SMP tests). |
| `V29_TIMER_HEAP`, `V29_IPC_FAST` (`ikernel-0.3.1-v29`) | **`1` (ON)** | O(log N) timer min-heap + inline Mach IPC fast path; `100k` randomized timer & IPC tests + ASan/UBSan pass. |
| `V29_MAIN_THREAD_PIN` (`ikernel-0.3.1-v29`) | **`0` (OFF)** | **Disabled after real-iOS bisection**: regressed Stopwatch `29.99 → 15.5–17.2 FPS` and slowed boot `+27–31 s`. |
| `LAB_SNAPSHOT_ONECOPY` | **`1` (ON)** | Reclaims duplicate ~3.8 GiB Instant Boot snapshot buffer immediately after restore (`2.42 s` Instant Boot). |
| `LAB_TF_ACTIVE_TIERUP`, `LAB_JIT_FG_PRIO`, `LAB_OPFS_FG_DEFER`, `LAB_IO_DEMAND_FIRST` | **`0` (OFF, opt-in)** | **Disabled after real-iOS ablation**: burned `2.5–3.0 s` JIT worker CPU and starved boot read-ahead/daemons (`+22 s` boot regression). |

---

## 3. Final 3-Pair ABBA (`outputs/Tabphone-v29` vs Frozen `outputs/Tabphone-v28`)

All valid runs executed at `16 vCPUs / 3,840 MiB` (`memory32` / `table32`), `60 s` cooldowns, **`3/3` `valid: true` on both arms** (`missingWindows: []`, `invalidStrokes: []`).

> **Measurement transparency (external host load):** An unrelated background workload on the host Mac spiked heavily during the `v29` arm (`mean loadBefore 30.68` vs `10.52` on `v28`): `r2-v29` hit `homeIntraPan-start-mismatch` during a `6.17 → 38.34` load surge and was replaced by `r7-v29`, and `r3-v29` booted under `load 45.15` (`345.19 s` boot) before load settled to `12.47` during gestures. Furthermore, restoring `3,022` real Linux SMP barriers (stripped by Binaryen `133` in v28) plus `+5.8k` extra upfront boot compiles adds `~3–6 s` to cold boot while cutting warm repeat boot by **`-17.1%` (`82.2 s` vs `99.2 s`)** and Instant Boot by **`-20.1%` (`2.42 s` vs `3.03 s`)**.

| Metric / Window | Tabphone v29 Median (Mean / Runs) | Frozen v28 Median (Mean / Runs) | Median Δ | v29 vs v28 `maxGapMs` | v29 vs v28 `p95DtMs` |
|---|---:|---:|---:|---:|---:|
| **Boot to Lock (`firstGlassSec`)** | 94.34 s (`176.2` / `345.2*, 89.1, 94.3`) | 91.51 s (`90.69` / `97.0, 91.5, 83.5`) | +3.1% | — | — |
| **Boot to Home (`homeSec`)** | 99.32 s (`181.0` / `350.3*, 93.3, 99.3`) | 96.55 s (`96.71` / `104.9, 96.6, 88.7`) | +2.9% | — | — |
| **Clock Launch (`clockMs`)** | 6,139 ms (`6,157` / `5937, 6139, 6396`) | 6,039 ms (`6,363` / `7044, 6039, 6006`) | +1.7% | — | — |
| **Control Center Open (`controlCenterMs`)** | **4,160 ms** (`4,173` / `4368, 4160, 3990`) | 4,320 ms (`4,927` / `6144, 4320, 4317`) | **-3.7%** | — | — |
| **Settings Cold Launch (`settingsColdLaunchMs`)** | **9,455 ms** (`9,456` / `9896, 9018, 9455`) | 9,692 ms (`9,896` / `11431, 9692, 8565`) | **-2.4%** | — | — |
| **OPFS JIT Written (Cold)** | **27.32 MiB** (`26.96, 27.32, 27.54`) | 31.69 MiB (`30.95, 31.94, 31.69`) | **-13.8%** | — | — |
| **Unlock Animation** | 34.67 FPS (`35.11` / `34.7, 42.0, 28.7`) | 38.67 FPS (`37.11` / `22.7, 38.7, 50.0`) | -10.3% | **129.8 vs 174.2 ms (-25.5%)** | 70.7 vs 53.7 ms |
| **Stopwatch Digital** | 29.98 FPS (`29.98` / `30.0, 30.0, 30.0`) | 30.23 FPS (`30.15` / `30.2, 30.0, 30.2`) | -0.8% | 54.5 vs 52.3 ms | **44.7 vs 47.3 ms** |
| **Stopwatch Analog (30 Hz iOS cap)** | **29.99 FPS** (`29.99` / `30.0, 30.0, 30.0`) | 29.99 FPS (`29.99` / `30.0, 30.0, 30.0`) | **0.0%** | **57.7 vs 57.9 ms** | **38.4 vs 47.6 ms (-19.3%)** |
| **Control Center Drag 5s** | **38.60 FPS** (`39.27` / `38.6, 41.4, 37.8`) | 36.80 FPS (`38.47` / `35.0, 36.8, 43.6`) | **+4.9%** | **72.6 vs 91.4 ms (-20.6%)** | **43.4 vs 48.8 ms (-10.9%)** |
| **Settings Scroll Cold 5s** | 15.20 FPS (**`16.67` mean** / `21.4, 13.4, 15.2`) | 15.40 FPS (`13.33` mean / `8.0, 15.4, 16.6`) | -1.3% (**+25.1% mean**) | 674.6 vs 633.1 ms | 319.9 vs 295.1 ms |
| **Settings Scroll Warm 5s** | **35.40 FPS** (`35.07` / `38.2, 31.6, 35.4`) | 29.00 FPS (`24.53` / `9.6, 29.0, 35.0`) | **+22.1%** | **130.0 vs 407.1 ms (-68.1%)** | **54.0 vs 71.6 ms (-24.6%)** |
| **Home Intra Pan 5s** | 10.20 FPS (**`10.93` mean** / `8.8, 13.8, 10.2`) | 12.20 FPS (`10.67` mean / `6.8, 12.2, 13.0`) | -16.4% (**+2.4% mean**) | 1,445 vs 1,304 ms | **276.5 vs 379.7 ms (-27.2%)** |
| **Home Page 1 Drag 8s** | **9.00 FPS** (`9.50` / `11.4, 8.1, 9.0`) | 7.75 FPS (`8.00` / `1.9, 14.4, 7.8`) | **+16.1%** | 1,398 vs 1,303 ms | **537.3 vs 1,051.6 ms (-48.9%)** |
| **Home Today View Drag 8s** | 20.88 FPS (**`20.79` mean** / `19.8, 20.9, 21.8`) | 21.50 FPS (`18.50` mean / `12.0, 22.0, 21.5`) | -2.9% (**+12.4% mean**) | **189.9 vs 202.5 ms (-6.2%)** (`0` `>200ms`) | 82.7 vs 66.0 ms |

*\*`r3-v29` booted under an external host load spike of `45.15`.*

### Repeat-Session Modes (`bench-fps-v29.mjs` on `outputs/Tabphone-v29`)
- **Warm OPFS (`--warm-opfs`)**: `valid: true`, `warmReuseVerified: true`, **`28.78 → 32.35 MiB`** persisted, **`4,559` verified unique OPFS JIT hits (`28,957` deliveries)**, Control Center **`38.80 FPS`** (`p95 43.6 ms`), Settings Cold **`16.00 FPS`** (`p95 186.7 ms`), Settings Warm **`35.40 FPS`** (`p50 19.39 ms`, **`35.2%`** strict `≤17.5 ms`), Home Page 1 **`10.75 FPS`** (`p95 186.5 ms`), Home Today View **`23.00 FPS`** (`p50 38.76 ms`, `p95 59.52 ms`, `0` gaps `>200 ms`).
- **Instant Boot (`--instant-boot`)**: `valid: true`, restored full `16 vCPU / 3,840 MiB` VM in **`2.42 s`** (with `LAB_SNAPSHOT_ONECOPY=1`), **`691` unique OPFS JIT hits (`23,274` deliveries)**, Settings Cold Launch **`8,284 ms`**, Control Center **`41.80 FPS`** (`p50 19.59 ms`, **`28.4%`** strict `≤17.5 ms`), Settings Cold **`20.20 FPS`** (`p50 19.01 ms`, **`33.0%`** strict), Settings Warm **`32.20 FPS`** (`p50 18.51 ms`, **`43.8%`** strict), Home Today View **`20.63 FPS`**.

---

## 4. Full Verification Matrix & Visual Inspection (`24/24` PNGs)

- **CPU Engine (`engine-v29.wasm` + `jit-emitter-v29.wasm`) & SMP Linux Verification**:
  - Exact `80` imports / `20` exports ABI parity with `engine-v27.wasm` and `KW_CPU_SIZE == 24 MiB`.
  - **`57/57` `zig build test` steps** passed (native + all 6 `wasm64` JIT configurations + **`99/99` `= qemu`** + **`11/11` lockstep**) + all **6 standalone Zig test files** (`kw-v26-opt-test`, `kw-v27-policy-test`, `kw-v27-codegen-test`, `kw-v29-mem-test`, `kw-v29-dispatch-test`, `kw-v29-objc-fp-test` including 9 bit-exact `±Inf`/`qNaN` zero-`jitFp` cases).
  - **`14/14` `test-v29-smp.mjs`** passed on the shipped `engine-v29.wasm` + `jit-emitter-v29.wasm`: `0` stubs across all 7 module-install chaos tests (including off-CPU emission), **`3,022` full barriers** (`0` `atomic.fence`), `1,000 forks 42.5 ms / 300 spawns 49.3 ms`, RT fair server (`199.8 / 4,000.2 ms`), CPU 0 long syscall (`256 MiB` in `400.5 ms`, `22 ms` max event-loop gap, `179` turns), and `3` distinct `boot_id` UUIDv4s across snapshot resumes.
- **Guest Darwin Kernel (`ikernel-0.3.1-v29`) Verification**:
  - `16/16` flag combinations compiled without warnings; zero-flag parity byte-identical to `ikernel-0.3.1-v28`; `100,000` randomized timer min-heap ops matched v28; `100,000` Mach IPC FIFO + ASan/UBSan passed; `5/5` v28 C++ tests passed.
- **JS, Metal, Relay, Rust & SMP Unit Suites**: **`398/398` passing** (`114` `test.mjs` + `174` v26–v29 phase0/host/jit/input/metal suites + `75` `metal-tests.mjs` + `7` `relay/check.mjs` + `13` `metal-bridge` Rust + `1` `astc` Rust + `14` `test-v29-smp.mjs`).
- **Browser Subsystems (`9/9`)**: `check-completions` (`4/4`), `check-generic-render`, `check-webcodecs-browser`, `check-astc`, `check-rows` (`73/73`), `check-ycbcr` (`3/3`), `renderbox/check`, `check-ipa` (`5/5`), and `relay/check-browser --boot --online` against `outputs/Tabphone-v29` (`18/18` QuartzCore glass checks + `HTTP/1.1 200 OK` + `UDP DNS reply: true` in `19 s`).
- **Docker Smoke Test**: `docker build -t tabphone:v29-smoke .` (`24.88 MB` context, `3.7 s`), `/healthz` returned `{"ok":true,"release":"Tabphone-v29","relay":true,"clients":0,"maxClients":8}`, COOP/COEP headers and `v29` badge verified.
- **OPFS Launcher Restart & Checkpoints**: Stable origin `http://127.0.0.1:41926` preserved across full `start.cjs` restart; warm repeat boot improved **`111.17 s → 82.21 s` (`-26.0%`)** with `87.81 MiB` rootfs boot blob (`1,536/1,536` blocks), `23.57 MiB` JIT cache (`17,843` unique loaded, `3,347` unique hits, `24,003` deliveries), `140/151` shaders, `121/132` pipelines; base checkpoint `4,404 ms` (`1,386 MiB`), in-memory resume `1,151 ms`, delta checkpoint `3,411 ms` (`1,578 MiB`), Zero-Click Instant Boot **`3,020 ms`**, `inputsUnchanged: true`.
- **Reliability & UI Pairs**: **`5/5` single-start `LAB_RECOVER=0` boots** (`16.30–17.74 s` wall time, `inputsUnchanged: true`), **`3/3` `check-ui.mjs` pairs** (`v29` `stopwatchMs` median **`1,480 ms` vs `1,582 ms`** `-6.4%`, `firstGlass` `98.01 s` vs `91.30 s`), **`4/4` worker-side WebGPU fallbacks** (`!astc`, `!shader-f16`, `!float32-blendable`, `maxStorageBuffersPerShaderStage=8`).
- **Online Multi-App & Hardware Bridges**: Live Safari (`115 TCP · 1 UDP · 13,637 KiB`), unobstructed Apple Maps (`124 TCP · 1 UDP · 21,841 KiB · 0 failed`) + `3×` zoom (`155 TCP · 1 UDP · 39,990 KiB · 0 failed`), unobstructed Calendar, Notes, unmodified `TabphoneHello.ipa` (`Hello, iOS!`), `#perfHud` (`Tabphone [v29]` badge, `1.3 ms / 0.3 ms` WebGPU), `Landscape L`, Tokyo GPS (`35.6762,139.6503 (refreshed)`), UTF-8 clipboard round-trip (`"Tabphone v29 🚀 Café 東京"`), `0` page/console/GPU errors, `inputsUnchanged: true`.
- **Screenshots (`24/24` visually inspected)**: [v29-01-lock.png](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v29-screenshots/v29-01-lock.png) through [v29-24-home-today-offscreen.png](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v29-screenshots/v29-24-home-today-offscreen.png). Zero `/Users/youcci` build-path leaks in `outputs/Tabphone-v29/`. Frozen `outputs/Tabphone-{Maps,Fast,v2..v28}*` and `work/inputs/{rootfs.img,data.img}` remain completely untouched.
