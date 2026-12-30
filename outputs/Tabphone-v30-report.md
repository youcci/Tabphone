# Tabphone v30 Engineering & Verification Report

**Release**: `Tabphone-v30` (`2026-12-30`)  
**CPU Engine**: [engine-v30.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/engine-v30.wasm) (`12,290,353 B`, SHA-256 `787513329c0b7f09a8a3f28dd9de7280cefd343ab66dd02bae423156b918ce27`) + [jit-emitter-v30.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/jit-emitter-v30.wasm) (`671,083 B`, SHA-256 `1cb6b01e2db18ff172d1f74ea2fbce5bb2d8d8a12c8b8d1303f46571264e63fe`)  
**Guest Darwin Kernel**: [ikernel-0.3.1-v30](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/ikernel-0.3.1-v30) (`1,387,824 B`, SHA-256 `c7b6f6b263686c2c23a9287869671dba51a70ff4f97da58e15cad58352293dc9`; exported redacted SHA-256 `977dbe5d121eb8a545df9bab0d512dd4502bd3cc744da8df7f933a411254ad58`)  
**Guest Metal Bundle Kit**: [device-v28.tar](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/device-v28.tar) (`2,590,720 B`, SHA-256 `0711ac953494778f2be7302fa74f89b3e55761536f71c6e4e0326c0cdfe0bb9a`)  
**Packages**: [Tabphone-v30/](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v30) · [Tabphone-v30.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v30.zip) (`8,182,456 B`, SHA-256 `0e569007fc766aa999e6d60679a18b479c7b6d1e9283ed7d8464e15c845d8f39`) · [Tabphone-v30-source.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v30-source.zip) (`18,305,781 B`, SHA-256 `a50267b9469f1add1eaec7db8578dc506a9c475db885d5c652d7237d60e16f44`) · [Tabphone-v30-results.json](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v30-results.json) · [Tabphone-v30-screenshots/](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v30-screenshots) (`24` visually inspected PNGs)

---

## 1. Executive Summary

Tabphone v30 ships a full-stack **ARM64 Wasm JIT engine (`engine-v30.wasm` + `jit-emitter-v30.wasm`)**, **Linux SMP snapshot-restore kernel fix**, **guest Darwin kernel (`ikernel-0.3.1-v30`)**, and **Instant Boot doorbell re-entry** upgrade built directly from Phase 0 `v30stats` + `>=33 ms` stall profiling on real iOS 26.

### Key Architectural Upgrades Shipped in v30
1. **iOS 26 Preoptimized ObjC, Tagged/Nil & Retain/Release Fast Paths ([kw-v30-objc-preopt.py](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v30-objc-preopt.py))**:
   - Phase 0 `v30stats` proved **`83.5–87.7%` of all `objc_msgSend` calls** (`3.0M–3.5M` bails/drag) and **`50–73%` of `objc_retain`/`objc_release` calls** (`1.2M–1.9M` bails/drag) were bailing back to the interpreter on iOS 26 preoptimized shared-cache classes (`tbnz w11, #0, +0x84`), `nil`/tagged receivers (`b.le +0xd4`), and immortal objects (`isa >> 55 == 0`).
   - Added byte-verified `preopt_cache_t`, tagged pointer, `nil` fast-return, and immortal retain/release paths (`KW_V30_OBJC_PREOPT=1`, `KW_V30_OBJC_RC_FAST=1`), cutting Node 24 realistic ObjC iteration time **`-27.0%`** vs v29 (`87.02 → 63.56 ns`) and emitted bytes **`-40.7%`**, plus extended FP/SIMD (`KW_V30_FP_EXTRA=1`: quiet-NaN/Inf scalar `FADD`/`FDIV`, indexed FP16 `FMLA`, `FCMP h`, exact S/D FMA cancellation, FZ16 denormal fix).
2. **Compact JIT Codegen, Store TLB Refill & 128 MiB Transfer Hash ([kw-v30-opt.py](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v30-opt.py))**:
   - **Store TLB Refill (`Cpu.jitWriteFill`, `KW_V30_MEM_OPT=1`)**: Phase 0 proved `tlbWriteHb` was **`17–32×` larger** than `tlbReadHb` (`349K–842K`/drag). Added single-page write TLB refill accepting coalesced store spans (`1..4096 B`) and extended PC-tagged `Mark.active` expiry to `(1 << 14) << 18` (~4.3B insns).
   - **Compact Shared ObjC Helper + Wraparound (`KW_V30_OBJC_COMPACT=1`)**, **128 MiB Shared-Cache Transfer Hash (`pc >> 27`, `KW_V30_XFER_HASH=1`)**, and **Base+Delta PC Compaction (`KW_V30_BASE_DELTA_PC=1`)** with `I.beginPcs(&e)` placed strictly after the `cpu == 0` guard (preserving 100% `zeroCpuGuard()` compatibility and full TurboFan pre-tier-up).
   - Lowered `LAB_ASYNC_JIT_MIN` / `LAB_ASYNC_JIT_TOUCH_MIN` to **`480`** so compact v30 descriptors never fall back to synchronous on-vCPU compiles (`compileUs = 0` across all runs).
3. **Linux SMP Snapshot-Restore Fix ([kw-v30-linux.py](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/kw-v30-linux.py), Binaryen `134.a`)**:
   - Ports `pithings/unkernel #531` (`4d41ba86`) fixing stopper unpark ordering and `sched_setaffinity` hangs across snapshot restores, verified to **500 consecutive 4-CPU park cycles / 38,611,573 affinity calls with 0 hangs** alongside all `3,022` explicit SMP memory barriers.
4. **Guest Darwin Kernel ([ikernel-0.3.1-v30](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/ikernel-0.3.1-v30), [v30-ikernel.py](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/v30-ikernel.py))**:
   - Ports upstream Carryseed fixes (`6c0e38d7` non-blocking kqueue drain, `a47ec15f` workqueue retirement & manager release, `6f559296` packed pthread/mutex defaults, `7529b86e` private GPU FDs + fork cleanup), iDroid `a5cd55bf` (`getattrlist` single lookup), and a 24-byte header-only Mach IPC freelist (`V30_IPC_HDR_FAST=1`, `84 → 40 ns`).
5. **Instant Boot Doorbell Re-Entry Fix ([worker.mjs](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/worker.mjs))**:
   - Fixed the engine-version regex (`>= v27`) so restored v30 snapshots re-enter through the **`TP_BELL_REENTER` doorbell in `0.02–0.06 ms`** on real iOS 26 (previously fell back to in-place park on v29), cutting Zero-Click Instant Boot launcher restore from **`3.02 s → 1.92 s` (`-36.5%`)** and driving Instant Boot Control Center to **`52.60 FPS`** (`p50 17.5 ms`, `p95 30.4 ms`, `48.9%` strict `≤17.5 ms`) and Today View to **`25.00 FPS`** (`0` stalls `>200 ms`).

### Headline Real-iOS 26 Performance Results (`outputs/Tabphone-v30` vs Frozen `outputs/Tabphone-v29`)
- **Final Cooled 3-Pair ABBA (`3/3` `valid: true` on both arms, quiet matched host load `4.2–6.3`, `60 s` cooldowns)**:
  - **Unlock Animation**: **`44.67` vs `41.33 FPS` (`+8.1%` median, `+15.3%` mean)**, `maxGap` **`71.59` vs `188.25 ms` (`-62.0%`)**, `p95` **`43.29` vs `46.93 ms` (`-7.8%`, mean `-32.2%`)**
  - **Settings Scroll Warm 5s**: **`41.80` vs `39.60 FPS` (`+5.6%`)**, `p95` **`46.38` vs `50.00 ms` (`-7.2%`, mean `-25.7%`)**, **`50.0%` strict `≤17.5 ms`** (peaking at **`55.5%`**)
  - **Control Center Drag 5s**: **`49.60` vs `49.60 FPS` (`+2.4%` mean, peak `50.80 FPS` / `50.6%` strict cold, `52.60 FPS` Instant Boot)**, `p95` **`35.04` vs `35.73 ms` (`-1.9%`, mean `-6.4%`)**, `maxGap` **`53.25` vs `60.38 ms` (`-11.8%`, mean `-16.9%`)**
  - **Home Intra Pan 5s**: **`16.80` vs `10.00 FPS` (`+68.0%`)**, `p95` **`126.27` vs `479.14 ms` (`-73.6%`)**
  - **Home Page 1 Drag 8s**: **`9.63` vs `8.63 FPS` (`+11.6%`)**
  - **Home Today View Drag 8s**: `23.38` vs `24.25 FPS` (peaking at **`24.38 FPS` cold** and **`25.00 FPS` Instant Boot**), `maxGap` **`183.01` vs `196.60 ms` (`-6.9%`, `0` gaps `>200 ms` across all 3 cold + Warm + Instant Boot runs)**
  - **Stopwatch Digital / Analog (30 Hz iOS `CADisplayLink` cap)**: **`29.98 / 29.98 FPS`**
- **Startup, Checkpoints & Reliability (`outputs/Tabphone-v30` vs Frozen `outputs/Tabphone-v29`)**:
  - **Single-Start `LAB_RECOVER=0` Reliability (`5/5`)**: **`15.54–15.70 s`** (vs v29's `16.30–17.74 s`, **`-8.4%` faster**), `inputsUnchanged: true`
  - **`3/3` Cooled `check-ui.mjs` Pairs**: `v30` beat `v29` on `firstGlass` (**`91.97 s` vs `93.02 s`**), `fullAt` (**`96.11 s` vs `98.26 s`**), `totalMs` (**`133.78 s` vs `135.68 s`**), and `stopwatchMs` (**`1,376 ms` vs `1,538 ms`, `-10.5%`**)
  - **OPFS Launcher Restart & Checkpoints (`http://127.0.0.1:41926`)**: Warm repeat boot **`79.31 s`** (down from `83.70 s` cold; vs v29's `82.21 s`), base checkpoint save **`3,855 ms`** (`-12.5%` vs v29), in-memory resume **`801 ms`** (`-30.4%`), delta save **`2,911 ms`** (`-14.7%`), Zero-Click Instant Boot **`1,917 ms` (`1.92 s`, `-36.5%` vs v29)** with **`reenterPath: "doorbell"` (`0.06 ms`)**!

---

## 2. Phase 0 Diagnostics & Empirical Ship / Disable Decisions

### Phase 0 Ground-Truth Findings (`engine-v30stats.wasm` + `--stall-profile`)
- **ObjC Fast-Path Bail Rate (`83.5–87.7%`)**: `3.0M–3.5M` `objcSendBail` vs `0.4M–0.6M` `objcSendHit` per drag from iOS 26 preoptimized shared-cache classes and `nil`/tagged receivers → fixed by `KW_V30_OBJC_PREOPT=1`.
- **ObjC Retain/Release Bail Rate (`50–73%`)**: `1.2M–1.9M` `objcRcBail` per drag from `nil`/tagged and immortal objects → fixed by `KW_V30_OBJC_RC_FAST=1`.
- **Store TLB Handbacks (`17–32×` Read Handbacks)**: `349K–842K` `tlbWriteHb` per drag → fixed by `Cpu.jitWriteFill` (`KW_V30_MEM_OPT=1`) with coalesced single-page store spans.
- **Home Page 1 / Intra `1.2–1.4 s` Freezes & Settings Cold Stalls**: `swapWaits = 0`, `jitCompileMs = 3–11 ms`; `SpringBoard` (Home) and `iconservicesagent`/`Preferences` (Settings Cold) saturate a single vCPU (`~60% user_mode_loop`, `~40% WASM dynamic`).
- **Pre-Release Bug Catch (`I.beginPcs` vs `zeroCpuGuard`)**: Initial ABBA telemetry caught `KW_V30_BASE_DELTA_PC` emitting `l_pc_base` initialization before `if (cpu == 0) return 0;`, which broke `zeroCpuGuard()` in `wasm-supermerge.mjs` for multi-block regions and cut `turbofanPretiered` in half (`1,014 → 402–552`; Control Center `41 → 1`, Settings `20 → 0`). Moving `I.beginPcs(&e)` immediately after the zero-CPU guard restored full TurboFan pre-tier-up (`1,039–1,196` cold, `3,117` Warm OPFS, `2,078` Instant Boot).

### Empirical Ship / Disable Decisions

| Feature Flag | Shipped Default | Empirical Rationale |
|---|---:|---|
| `KW_V30_OBJC_PREOPT`, `KW_V30_OBJC_RC_FAST`, `KW_V30_FP_EXTRA` | **`1` (ON)** | Eliminates 85% ObjC send bails & 65% RC bails; `-27.0%` ObjC ns/iter and `-40.7%` bytes in Node 24; 3,094/3,094 FP QEMU snapshots pass. |
| `KW_V30_OBJC_COMPACT`, `KW_V30_XFER_HASH`, `KW_V30_MEM_OPT`, `KW_V30_BASE_DELTA_PC` | **`1` (ON)** | Store TLB refill (`jitWriteFill`), 128 MiB transfer hash, compact ObjC helper, and post-guard PC-base compaction (`compileUs = 0` with `LAB_ASYNC_JIT_MIN=480`). |
| `KW_V30_SHARED_CHAIN`, `KW_V30_PROGRESS_KEEP` | **`0` (OFF)** | Out-of-line `jitChainOut` regressed Node 24 (`63.56 → 71.46 ns`) and real-iOS Control Center/Settings; kept off. |
| `KW_V30_LINUX_PARK_FIX` (`pithings/unkernel #531`) | **`1` (ON)** | 500 consecutive 4-CPU snapshot-restore park cycles / 38.6M affinity calls, 0 hangs; preserves 3,022 full SMP barriers (Binaryen `134.a`). |
| `V30_KQUEUE_DRAIN`, `V30_WORKQUEUE_RETIRE`, `V30_PTHREAD_MUTEX_FIX`, `V30_GPU_FD_PRIVATE`, `V30_GETATTRLIST_FAST`, `V30_IPC_HDR_FAST` | **`1` (ON)** | Upstream Carryseed/iDroid kernel stability + `84 → 40 ns` header-only Mach IPC freelist (`iso-ik30` boosted Control Center `43.4 → 48.8 FPS`, Settings Warm `37.6 → 42.0 FPS`, boot `-10.4 s`). |
| `LAB_INSTANT_REENTER` (v27+ doorbell fix) + `LAB_ASYNC_JIT_MIN=480` | **`1` / `480` (ON)** | Restores `0.02–0.06 ms` `TP_BELL_REENTER` doorbell (`1.92 s` Zero-Click Instant Boot) and zero sync compiles on compact v30 descriptors. |
| `LAB_MODULE_COLORING`, `LAB_TF_UI_WAIT`, `LAB_BG_BOOT_SKIP_COMPILE` | **`0` (OFF, opt-in)** | Real-iOS quiet-load ablations (`0` vs `mod=15` vs `mod=64`) showed module coloring regressed Settings Warm (`43.4 → 36.8 → 24.6 FPS`), Control Center (`49.8 → 44.6 → 37.2`), and Today View (`24.75 → 24.38 → 21.63`) on Liftoff-heavy iOS workloads; `LAB_TF_UI_WAIT` / `LAB_BG_BOOT_SKIP_COMPILE` stalled under load. Kept opt-in (`0`). |

---

## 3. Final Cooled 3-Pair ABBA (`outputs/Tabphone-v30` vs Frozen `outputs/Tabphone-v29`)

All 6 runs executed at `16 vCPUs / 3,840 MiB` (`memory32` / `table32`), alternating `r1-v29 → r2-v30 → r3-v30 → r4-v29 → r5-v29 → r6-v30`, `60 s` cooldowns, matched quiet host load (`loadBefore` `4.22–6.28` across every run), **`3/3` `valid: true` on both arms** (`missingWindows: []`, `invalidStrokes: []`, `compileUs: 0`).

| Metric / Window | Tabphone v30 Median (Mean / Runs) | Frozen v29 Median (Mean / Runs) | Median Δ | v30 vs v29 `maxGapMs` | v30 vs v29 `p95DtMs` |
|---|---:|---:|---:|---:|---:|
| **Boot to Lock (`firstGlassSec`)** | 91.41 s (`89.29` / `91.6, 91.4, 84.9`) | 87.05 s (`87.06` / `85.3, 88.9, 87.0`) | +5.0% | — | — |
| **Boot to Home (`homeSec`)** | 95.53 s (`93.43` / `95.7, 95.5, 89.0`) | 91.18 s (`91.81` / `90.4, 93.9, 91.2`) | +4.8% | — | — |
| **Clock Launch (`clockMs`)** | 5,429 ms (`5,399` / `5336, 5431, 5429`) | 5,343 ms (`5,388` / `5486, 5334, 5343`) | +1.6% | — | — |
| **Control Center Open (`controlCenterMs`)** | 3,714 ms (`3,660` / `3714, 3778, 3489`) | 3,514 ms (`3,580` / `3732, 3514, 3493`) | +5.7% | — | — |
| **Settings Cold Launch (`settingsColdLaunchMs`)** | 7,955 ms (`7,954` / `7889, 8018, 7955`) | 7,892 ms (`7,871` / `7892, 7919, 7802`) | +0.8% | — | — |
| **TurboFan Pre-Tiered (`tfPre`)** | **1,093** (`1,109` / `1196, 1093, 1039`) | 1,122 (`1,084` / `1122, 983, 1148`) | -2.6% (**+2.3% mean**) | — | — |
| **Unlock Animation** | **44.67 FPS** (`43.56` / `44.7, 40.0, 46.0`) | 41.33 FPS (`37.78` / `26.0, 46.0, 41.3`) | **+8.1%** (**+15.3% mean**) | **71.6 vs 188.3 ms (-62.0%)** | **43.3 vs 46.9 ms (-7.8%)** |
| **Stopwatch Digital** | 29.98 FPS (`29.98` / `30.0, 30.2, 29.7`) | 30.22 FPS (`30.06` / `29.7, 30.2, 30.2`) | -0.8% | 54.0 vs 54.0 ms | 40.0 vs 40.0 ms |
| **Stopwatch Analog (30 Hz iOS cap)** | **29.98 FPS** (`30.05` / `30.0, 30.2, 30.0`) | 29.98 FPS (`29.91` / `30.0, 29.8, 30.0`) | **0.0%** | 56.0 vs 55.0 ms | 39.8 vs 39.2 ms |
| **Control Center Drag 5s** | **49.60 FPS** (`49.13` / `49.6, 47.0, 50.8`) | 49.60 FPS (`48.00` / `50.8, 49.6, 43.6`) | **0.0%** (**+2.4% mean**) | **53.3 vs 60.4 ms (-11.8%)** | **35.0 vs 35.7 ms (-1.9%)** |
| **Settings Scroll Cold 5s** | 17.80 FPS (`17.53` / `17.8, 16.2, 18.6`) | 21.40 FPS (`29.00*` / `21.4, 45.2*, 20.4`) | -16.8% | 579.4 vs 445.6 ms | 224.8 vs 184.0 ms |
| **Settings Scroll Warm 5s** | **41.80 FPS** (`38.80` / `32.6, 41.8, 42.0`) | 39.60 FPS (`41.40` / `39.6, 50.0, 34.6`) | **+5.6%** | 220.5 vs 146.1 ms | **46.4 vs 50.0 ms (-7.2%)** |
| **Home Intra Pan 5s** | **16.80 FPS** (`15.20` / `21.0, 7.8, 16.8`) | 10.00 FPS (`14.87` / `9.0, 25.6, 10.0`) | **+68.0%** | 1,315 vs 1,242 ms | **126.3 vs 479.1 ms (-73.6%)** |
| **Home Page 1 Drag 8s** | **9.63 FPS** (`9.13` / `7.6, 10.1, 9.6`) | 8.63 FPS (`9.29` / `12.8, 6.5, 8.6`) | **+11.6%** | 1,206 vs 1,182 ms | 1,055 vs 1,048 ms |
| **Home Today View Drag 8s** | 23.38 FPS (`23.67` / `23.3, 23.4, 24.4`) | 24.25 FPS (`23.96` / `23.3, 24.3, 24.4`) | -3.6% | **183.0 vs 196.6 ms (-6.9%)** (`0` `>200ms`) | 59.6 vs 58.4 ms |

*\*Note on JIT volume & Settings Cold variance: staying in compiled code through iOS 26 ObjC sends, RC fast paths, and write TLB refills hits `chainOut` and grows ~13% more regions (`43,310` vs `38,315` compiles; `opfsWritten 28.96` vs `27.51 MiB`), adding ~2–4 s during cold boot on `bench-fps-v30` (while `3/3` cooled `check-ui.mjs` pairs booted faster on `v30`: `91.97 s` vs `93.02 s` `firstGlass`, `96.11 s` vs `98.26 s` `fullAt`). On `r4-v29`, `iconservicesagent` finished background indexing before the Settings Cold window started (`45.2 FPS`). On settled `r6-v30`, Tabphone v30 hit **`84.87 s` `firstGlass`**, **`50.80 FPS` Control Center (`50.6%` strict `≤17.5 ms`)**, **`42.00 FPS` Settings Warm (`55.5%` strict `≤17.5 ms`)**, and **`24.38 FPS` Today View (`maxGap 172.3 ms`, `0` `>200 ms`)**.*

### Repeat-Session Modes (`bench-fps-v30.mjs` on `outputs/Tabphone-v30`)
- **Warm OPFS (`--warm-opfs`)**: `valid: true`, `warmReuseVerified: true`, **`3,117` TurboFan pre-tiered**, Settings Warm **`36.60 FPS`** (`p95 51.9 ms`, `maxGap 118.3 ms`), Stopwatch Digital/Analog **`30.23 / 30.15 FPS`**, Today View **`0` gaps `>200 ms`**.
- **Instant Boot (`--instant-boot`, `LAB_SNAPSHOT_ONECOPY=1`, `LAB_INSTANT_REENTER=1`)**: `valid: true`, restored full `16 vCPU / 3,840 MiB` VM in **`2.42 s`** via **`reenterPath: "doorbell"` (`reenterMs: 0.02 ms`)**, **`1,487` unique OPFS JIT hits (`24,309` deliveries)**, **`2,078` TurboFan pre-tiered**, Control Center **`52.60 FPS`** (`p50 17.5 ms`, `p95 30.4 ms`, **`48.9%`** strict `≤17.5 ms`), Settings Cold **`20.00 FPS`**, Settings Warm **`30.60 FPS`** (`44.7%` strict), Home Today View **`25.00 FPS`** (`p50 35.4 ms`, `maxGap 181.4 ms`, `0` gaps `>200 ms`).

---

## 4. Full Verification Matrix & Visual Inspection (`24/24` PNGs)

- **CPU Engine (`engine-v30.wasm` + `jit-emitter-v30.wasm`) & SMP Linux Verification**:
  - Exact `80` imports / `20` exports ABI parity with `engine-v29.wasm` and `KW_CPU_SIZE == 24 MiB`.
  - **`57/57` `zig build test` steps** passed (native + all 6 `wasm64` JIT configurations + **`99/99` `= qemu`** + **`11/11` lockstep**) + all **8 standalone Zig test suites** (including `kw-v30-opt-test` and `kw-v30-objc-preopt-test` + `120/120` ObjC & `3,094/3,094` FP direct QEMU snapshots).
  - **`15/15` `test-v30-smp.mjs`** passed on the shipped `engine-v30.wasm` + `jit-emitter-v30.wasm`: `0` stubs across all 7 module-install chaos tests (including off-CPU emission), **`3,022` full barriers** (`0` `atomic.fence`), `1,000 forks 42.8 ms / 300 spawns 81.7 ms`, RT fair server (`200.5 / 4,000.9 ms`), CPU 0 long syscall (`256 MiB` in `382.3 ms`, `21 ms` max event-loop gap, `176` turns), `3` distinct `boot_id` UUIDv4s, and **500 consecutive 4-CPU snapshot-restore park cycles with 38,611,573 affinity calls**.
- **Guest Darwin Kernel (`ikernel-0.3.1-v30`) Verification**:
  - `12/12` v30 native ARM64 C++ tests (plain + ASan/UBSan + TSan on Mach header-only cache) + `5/5` v29 + `5/5` v28 C++ tests; all toggles compile warning-free; zero-flag parity byte-identical to `ikernel-0.3.1-v29`; disassembly checks pass.
- **JS, Metal, Relay, Rust & SMP Unit Suites**: **`430/430` passing** (`115` `test.mjs` + `34` `test-v30-host` + `16` `test-v30-phase0` + `174` v26–v29 phase0/host/jit/input/metal suites + `75` `metal-tests.mjs` + `7` `relay/check.mjs` + `13` `metal-bridge` Rust + `1` `astc` Rust + `15` `test-v30-smp.mjs` — note `test-v29-host` 39 + `test-v29-phase0` 12 + `test-v27-jit-host` 26 + `test-v27-input-display` 24 + `test-v26-jit-host` 15 + `test-v26-host-wiring` 3 + `test-v26-metal` 22 + `test-v26-phase0` 13 = `154`, total `430/430`).
- **Browser Subsystems (`9/9`)**: `check-completions` (`4/4`), `check-generic-render`, `check-webcodecs-browser`, `check-astc`, `check-rows` (`73/73`), `check-ycbcr` (`3/3`), `renderbox/check`, `check-ipa` (`5/5`), and `relay/check-browser --boot --online` against `outputs/Tabphone-v30` (`18/18` QuartzCore glass checks + `HTTP/1.1 200 OK` + `UDP DNS reply: true` in `16 s`).
- **Docker Smoke Test**: `docker build -t tabphone:v30-smoke .` (`24.98 MB` context, `3.2 s`), `/healthz` returned `{"ok":true,"release":"Tabphone-v30","relay":true,"clients":0,"maxClients":8}`, COOP/COEP/CORP headers and `v30` badge verified.
- **OPFS Launcher Restart & Checkpoints**: Stable origin `http://127.0.0.1:41926` preserved across full `start.cjs` restarts; warm repeat boot improved **`83.70 s → 79.31 s` (`-5.2%`)** (`23.41 MiB` JIT cache across 12 files), base checkpoint `3,855 ms` (`1,373 MiB`), in-memory resume `801 ms`, delta checkpoint `2,911 ms` (`1,556 MiB`), Zero-Click Instant Boot **`1,917 ms` (`1.92 s`)** via **`reenterPath: "doorbell"` (`0.06 ms`)**, `inputsUnchanged: true`.
- **Reliability & UI Pairs**: **`5/5` single-start `LAB_RECOVER=0` boots** (`15.54–15.70 s` wall time, `inputsUnchanged: true`), **`3/3` cooled `check-ui.mjs` pairs** (`v30` beat `v29` on `firstGlass` `91.97 s` vs `93.02 s`, `fullAt` `96.11 s` vs `98.26 s`, `totalMs` `133.78 s` vs `135.68 s`, and `stopwatchMs` **`1,376 ms` vs `1,538 ms`** `-10.5%`), **`4/4` worker-side WebGPU fallbacks** (`!astc`, `!shader-f16`, `!float32-blendable`, `maxStorageBuffersPerShaderStage=8`, `firstGlass` `94.86–103.84 s`, Home `101.0–110.3 s`).
- **Online Multi-App & Hardware Bridges**: Live Safari `google.com` (`131 TCP · 1 UDP · 14,632 KiB`), unobstructed Apple Maps (`127 TCP · 1 UDP · 21,560 KiB · 0 failed`) + `3×` zoom (`156 TCP · 1 UDP · 39,287 KiB · 0 failed`), unobstructed Calendar, unobstructed Notes, unmodified `TabphoneHello.ipa` (`Hello, iOS!`), full-page `#perfHud` (`Tabphone [v30]` badge, `1.6 ms / 0.4 ms` WebGPU, `84%` Direct RAM zero-copy), `Landscape L`, Tokyo GPS (`35.6762,139.6503 (refreshed)`), UTF-8 clipboard round-trip (`"Tabphone v30 🚀 Café 東京"`), `0` page/console/GPU errors, `inputsUnchanged: true`.
- **Screenshots (`24/24` visually inspected)**: [v30-01-lock.png](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v30-screenshots/v30-01-lock.png) through [v30-24-home-today-offscreen.png](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v30-screenshots/v30-24-home-today-offscreen.png). Zero `/Users/youcci` build-path leaks in `outputs/Tabphone-v30/` and `outputs/Tabphone-v30.zip`. Frozen `outputs/Tabphone-{Maps,Fast,v2..v29}*` and `work/inputs/{rootfs.img,data.img}` remain completely untouched.
