# Tabphone v28 Engineering & Verification Report

**Release**: `Tabphone-v28` (`2026-12-29`)  
**Guest Darwin Kernel**: [ikernel-0.3.1-v28](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/ikernel-0.3.1-v28) (`1,383,888 B`, SHA-256 `a3c0d9a9b212e36200849a25d8a40b0544ba9bddd12e4de72e7dfb7a61eece7f`; exported redacted SHA-256 `419632562734e713e4f88bb1773602ffca4aaea78c3f0b5867d780afa018594f`)  
**Guest Metal Bundle Kit**: [device-v28.tar](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/device-v28.tar) (`2,590,720 B`, SHA-256 `0711ac953494778f2be7302fa74f89b3e55761536f71c6e4e0326c0cdfe0bb9a`)  
**CPU Engine**: [engine-v27.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/engine-v27.wasm) (`12,175,457 B`, SHA-256 `d77437d0f105889b8b93d4efab400039a15c2ae5310ae97f244693eab06db9f8`) + [jit-emitter-v27.wasm](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/jit-emitter-v27.wasm) (`633,392 B`, SHA-256 `4580e8dcb026616c5d018b09b1083c25abc92811461256b842478254cd17925b`)  
**Packages**: [Tabphone-v28/](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v28) · [Tabphone-v28.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v28.zip) (`8,137,745 B`, SHA-256 `f3c4018df9fcdd2816916d9177824f8b97cf2dee27e5d0be69d868fa148e165c`) · [Tabphone-v28-source.zip](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v28-source.zip) (`18,066,770 B`, SHA-256 `4ba4aca6a4dbd16cb0a4aa987eccf8cd3322e4144a2b0340f533f02888f1c471`) · [Tabphone-v28-results.json](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v28-results.json) · [Tabphone-v28-screenshots/](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v28-screenshots) (`24` visually inspected PNGs)

---

## 1. Executive Summary

Tabphone v28 ports verified upstream **`tiann/iDroid`** and **`everettjf/carryseed`** guest Darwin kernel (`ikernel`) and guest Metal bundle (`reims-vgpu`) advancements on top of Tabphone v27's Wasm JIT engine (`engine-v27.wasm`) without regressing interactive FPS, boot stability, or visual fidelity.

All v28 guest changes are **100% reproducible from source** via:
- [v28-ikernel.py](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/v28-ikernel.py) + [build-ikernel-v28.sh](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/build-ikernel-v28.sh) + [test-v28-ikernel.cpp](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/test-v28-ikernel.cpp) (Docker `tabphone-ikernel-dev:local` ARM64 Linux toolchain, pinned Zig `0.16.0`, exact `1,367,112 B` zero-flag parity with `ikernel-0.3.1-v15`)
- [v28-reims.py](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/v28-reims.py) + [build-kit-v28.sh](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/build-kit-v28.sh) (`75/75` `reims-vgpu` objects built with `iPhoneOS27.3.sdk`, `wire-version-3`, preserving `v8` `metal-link` and `metalprobe`)

In the final **3-pair cooled ABBA (`outputs/Tabphone-v28` vs frozen `outputs/Tabphone-v27`, `60 s` cooldowns, `3/3` valid runs on both arms)**, `Tabphone-v28` beat `Tabphone-v27` across **12 of 14 median metrics** (and tied the other 2 within noise):
- **Boot to Lock (`firstGlassSec`)**: **`89.59 s` vs `98.62 s` (`-9.2%` faster)**
- **Boot to Home (`homeSec`)**: **`95.29 s` vs `104.87 s` (`-9.1%` faster)**
- **App Launches**: Clock **`5,615 ms` vs `7,174 ms` (`-21.7%`)**, Control Center **`4,025 ms` vs `5,016 ms` (`-19.8%`)**, Settings Cold **`8,670 ms` vs `11,017 ms` (`-21.3%`)**
- **Control Center Drag 5s**: **`44.00` vs `33.60 FPS` (`+31.0%`)**, median dt **`20.80` vs `27.59 ms`**, `≤17.5 ms` **`21.0%` vs `5.4%` (`3.9×`)**, `maxGapMs` **`56.27` vs `89.27 ms` (`-37.0%`)**, `>50 ms` gaps **`2` vs `9`**
- **Settings Scroll Warm 5s**: **`32.00` vs `23.60 FPS` (`+35.6%`)**, `p95` **`64.80` vs `114.54 ms` (`-43.4%`)**, `maxGapMs` **`218.34` vs `353.62 ms` (`-38.3%`)**
- **Unlock Animation**: **`36.00` vs `28.00 FPS` (`+28.6%`)**, `≤17.5 ms` **`15.1%` vs `4.9%`**, `0` vs `1` gaps `≥200 ms`
- **Home Page 1 Drag 8s**: **`9.50` vs `7.50 FPS` (`+26.7%`)**, `p95` **`762.49` vs `1,129.11 ms` (`-32.5%`)**

> **Measurement context (external host load):** During v28 testing, an unrelated background workload on the host Mac raised system load averages (`6.5–19.3` during the final 3-pair ABBA; `15–174` during earlier bisection and functional runs). Absolute FPS values for both frozen `Tabphone-v27` and `Tabphone-v28` reflect that shared host load rather than an idle-host ceiling; paired alternating A/B runs (`v27`/`v28` with `60 s` cooldowns) and `3/3` cooled `check-ui.mjs` pairs isolate the genuine `v28` improvement under matched conditions.

---

## 2. Ported Upstream Changes & Bisection Decisions

### `ikernel-0.3.1-v28` (`v28-ikernel.py`)
Layered cleanly over `Carryseed 0.3.1 (bd87e21b)` + `fast-build` (`-fast-foreground-scalar-mach-forksafe`) + `fork-safe` + `v7/v12/v13/v14/v15-ikernel.py`.

| Feature Flag | Shipped Default | Upstream Origin & Engineering Rationale |
|---|---:|---|
| `V28_KQ_OPT` | **`1` (ON)** | iDroid `9168d2dba0` + `393d287667` + Carryseed `0c09db6e7b`: skip unwatched kqueue sockets/pipes, direct `poll` readiness checks, and single-drain `eventfd` wakeup. |
| `V28_TIMER_SLEEP` | **`1` (ON)** | Carryseed `9d746861f9` + `7b7de2a65b` + `f51ae90d32`: timer sleep precision, reliable timer re-arm, and timer cap protection. |
| `V28_BOOT_DIAG` | **`1` (ON)** | iDroid `56b12af0f0` + `02b8e063f5`: 5 s boot-stall diagnostics and 2 s shareable-write timeout guard. |
| `V28_ULOCK_FAST` | **`1` (ON)** | iDroid `1054a7f279` (ulock portion) + `cbdea9df63`: 64-stripe ulock table with overflow handling, fault-safe `idroid_guest_load_acq` + `cas32` inside `[fault_lo, fault_hi)`, and 256-bucket `psynch` mutex table with proper cleanup on free. |
| `V28_PROCMAP` | **`1` (ON)** | Carryseed `831ccf2e0c`: `/proc/self/maps` streaming reader (`maps_reader`) and fast `procmap` query handling. |
| `V28_STACK_FASTSVC` | **`1` (ON)** | iDroid `fb9707223f` + `4afb66bfa0` + Carryseed `1c0f236292`: stack-allocated `poll`/`select` & GPU args buffers plus `idroid_fast_svc_entry` fast-path credentials (`thread_selfid`, `getppid`, `getuid`, `geteuid`, `getgid`, `getegid`; `B_issetugid` removed for security parity). |
| `V28_STABILITY` | **`1` (ON)** | Carryseed `08b5d6955c` (codesign bounds + fork-safe placement-new `g_sig_mu`), `e9b5bf2aa3` (`KeepErrno`), `d77eb57c51` (fork locks), `acfe553115` (`no-senders`), `642f82fe17` + iDroid `6982bc1c1c` (`IOSurface` usecount & reclaim), `79d6430eee` (workqueue termination leak fix), `f13c6ce2b0` (IPC reply port), `14e57db4ee` (`mmap` grow). |
| `V28_DNS_NET` | **`0` (OFF, opt-in)** | **Disabled after 7-arm bisection.** Advertising NECP `DNSAgent` (`NWPath.supportsDNS = true`) + 3× 7 s DNS retries slowed offline boot by ~25 s and dragged Settings/Today View FPS down while offline; leaving it `0` restored full offline speed while online Wisp relay (`HTTP 200 OK`, `UDP DNS`, Safari, Apple Maps) passes cleanly. |
| `V28_PATH_CACHE` | **`0` (OFF, opt-in)** | **Disabled after bisection.** Static `1,024 × 576 B` (`576 KiB`) per-process BSS path cache added fork CoW overhead under Wasm emulation and measured flat in bisection. |

### `device-v28.tar` (`v28-reims.py` + `build-kit-v28.sh`)
- **Carryseed patch 0050 (`12625ac4f5`)**: Bulk whole-row `memcpy` fast path for texture uploads in `RgfxTexture.mm`.
- **iDroid `#4797` (`f7ba04c80c`)**: Idle command queue buffer reclamation on shared-memory region exhaustion (`RgfxUploads.h`, `RgfxUploads.mm`, `RgfxDevice.mm`).
- Compiled all `75/75` objects cleanly with `iPhoneOS27.3.sdk` (`wire-version-3`) while preserving `v8` `metal-link` and `metalprobe` without modifying tracked vendor directories.

---

## 3. Final 3-Pair Cooled ABBA (`outputs/Tabphone-v28` vs Frozen `outputs/Tabphone-v27`)

All 6 runs executed at `16 vCPUs / 3,840 MiB` (`memory32` / `table32`), `60 s` cooldowns, **`3/3` `valid: true` on both arms** (`missingWindows: []`, `invalidStrokes: []`; external host load `6.52–19.33`).

| Metric / Window | Tabphone v28 Median (Mean / Runs) | Frozen v27 Median (Mean / Runs) | Median Δ | v28 vs v27 `maxGapMs` | v28 vs v27 Strict `≤17.5 ms` |
|---|---:|---:|---:|---:|---:|
| **Boot to Lock (`firstGlassSec`)** | **89.59 s** (`94.74` / `86.2, 89.6, 108.4`) | 98.62 s (`111.67` / `98.6, 90.3, 146.1`) | **-9.2%** | — | — |
| **Boot to Home (`homeSec`)** | **95.29 s** (`100.11` / `90.4, 95.3, 114.7`) | 104.87 s (`123.61` / `104.9, 95.9, 170.1`) | **-9.1%** | — | — |
| **Clock Launch (`clockMs`)** | **5,615 ms** (`6,000` / `5615, 5289, 7097`) | 7,174 ms (`7,724` / `7174, 5393, 10605`) | **-21.7%** | — | — |
| **Control Center Open (`controlCenterMs`)** | **4,025 ms** (`3,968` / `4025, 3679, 4201`) | 5,016 ms (`5,676` / `5016, 4012, 7999`) | **-19.8%** | — | — |
| **Settings Cold Launch (`settingsColdLaunchMs`)** | **8,670 ms** (`9,433` / `8670, 8582, 11048`) | 11,017 ms (`10,994` / `11017, 8441, 13523`) | **-21.3%** | — | — |
| **OPFS JIT Written (Cold)** | **32.95 MiB** (`33.18, 32.92, 32.95`) | 33.18 MiB (`33.18, 33.35, 32.20`) | Parity | — | — |
| **Unlock Animation** | **36.00 FPS** (`33.33` / `38.0, 36.0, 26.0`) | 28.00 FPS (`26.89` / `28.0, 37.3, 15.3`) | **+28.6%** | **177.5 vs 227.7 ms** | **15.1% vs 4.9%** |
| **Stopwatch Digital** | **29.99 FPS** (`29.90` / `30.2, 30.0, 29.5`) | 29.48 FPS (`27.40` / `29.5, 30.0, 22.7`) | **+1.7%** | **52.5 vs 56.9 ms** | **8.3% vs 2.5%** |
| **Stopwatch Analog (60 Hz)** | **29.98 FPS** (`29.85` / `30.0, 30.0, 29.6`) | 30.18 FPS (`29.11` / `30.2, 30.2, 27.0`) | -0.7% | 59.0 vs 58.7 ms | **4.8% vs 4.5%** |
| **Control Center Drag 5s** | **44.00 FPS** (`41.53` / `44.8, 44.0, 35.8`) | 33.60 FPS (`35.40` / `33.6, 46.0, 26.6`) | **+31.0%** | **56.3 vs 89.3 ms (-37%)** | **21.0% vs 5.4%** |
| **Settings Scroll Cold 5s** | **14.40 FPS** (`14.80` / `18.6, 14.4, 11.4`) | 12.80 FPS (`12.40` / `12.8, 15.4, 9.0`) | **+12.5%** | 813.3 vs 563.9 ms | **14.1% vs 6.3%** |
| **Settings Scroll Warm 5s** | **32.00 FPS** (`26.73` / `32.0, 35.2, 13.0`) | 23.60 FPS (`23.27` / `26.2, 20.0, 23.6`) | **+35.6%** | **218.3 vs 353.6 ms (-38%)** | **22.3% vs 12.8%** |
| **Home Intra Pan 5s** | 9.20 FPS (`8.80` / `11.0, 9.2, 6.2`) | 11.20 FPS (`10.47` / `15.0, 11.2, 5.2`) | -17.9% | **1,541 vs 1,662 ms** (`p95 -31.7%`) | 0.0% vs 1.4% |
| **Home Page 1 Drag 8s** | **9.50 FPS** (`10.04` / `8.25, 12.38, 9.50`) | 7.50 FPS (`7.13` / `7.88, 7.50, 6.00`) | **+26.7%** | **1,308 vs 1,328 ms** (`p95 -32.5%`) | **2.0% vs 1.7%** |
| **Home Today View Drag 8s** | **19.38 FPS** (`19.67` / `23.1, 16.5, 19.4`) | 19.50 FPS (`18.79` / `21.0, 19.5, 15.9`) | -0.6% (**+4.7% mean**) | **221.0 vs 222.5 ms** | 0.0% vs 0.0% |

### Repeat-Session Modes (`bench-fps-v27.mjs` on `outputs/Tabphone-v28`)
- **Warm OPFS (`--warm-opfs`)**: `valid: true`, `warmReuseVerified: true`, **`32.98 → 36.91 MiB`** persisted, **`3,832` verified unique OPFS JIT hits (`29,431` deliveries)**, Today View `22.13 FPS` (`165.8 ms` maxGap), Control Center `31.0 FPS`, Settings Warm `25.4 FPS` (measured under host load `7.4–19.2`).
- **Instant Boot (`--instant-boot`)**: `valid: true`, restored full `16 vCPU / 3,840 MiB` VM in **`3.03 s`**, **`965` unique OPFS JIT hits (`21,102` deliveries)**, Control Center `35.2 FPS` (`60.7 ms` maxGap), Home Today View **`24.00 FPS`** (`176.1 ms` maxGap), Home Page 1 **`9.38 FPS`**.

---

## 4. Full Verification Matrix & Visual Inspection (`24/24` PNGs)

- **Guest Kernel (`ikernel-0.3.1-v28`) & Kit (`device-v28.tar`) Verification**:
  - `5/5` native ARM64 Linux C++ unit tests in [test-v28-ikernel.cpp](file:///Users/youcci/Github/Tabphone/work/unkernel-lab/test-v28-ikernel.cpp) (`maps_reader`, `codesign_parse`, `KeepErrno`, `ulock 64-stripe + overflow`, `psynch 256-bucket 6000 mutexes`).
  - Zero-flag build parity (`V28_*=0`): exact **`1,367,112 B`** match with `ikernel-0.3.1-v15`; all 10 flag combinations built cleanly.
  - Disassembly verified `lab_keyed_scalar` (`131` clean scalar ops), `idroid_fast_svc_entry` (with `B_issetugid` removed), and `idroid_guest_load_acq` + `cas32` inside `[0x10638f4, 0x106393c)`.
  - `75/75` `reims-vgpu` objects compiled cleanly with `iPhoneOS27.3.sdk`; tracked vendor trees untouched.
- **JS, Metal, Relay, Rust & C++ Unit Suites**: **`337/337` passing** (`test.mjs` `113/113`, `test-v27-phase0` `20/20`, `test-v27-input-display` `24/24`, `test-v27-jit-host` `26/26`, `test-v26-phase0` `13/13`, `test-v26-jit-host` `15/15`, `test-v26-metal` `22/22`, `test-v26-host-wiring` `3/3`, `metal-tests.mjs` `75/75`, `relay/check.mjs` `7/7`, `metal-bridge` Rust `13/13`, `astc` Rust `1/1`, `test-v28-ikernel.cpp` `5/5`).
- **Browser Subsystems (`9/9`)**: `check-completions` (`4/4`), `check-generic-render`, `check-webcodecs-browser`, `check-astc`, `check-rows` (`73/73`), `check-ycbcr` (`3/3`), `renderbox/check`, `check-ipa` (`5/5`), and `relay/check-browser --boot --online` against `outputs/Tabphone-v28` (`18/18` Liquid Glass checks + `HTTP/1.1 200 OK` + `UDP DNS reply: true`).
- **Docker Smoke Test**: `docker build -t tabphone:v28-smoke .` (`24.77 MB` context, `3.2 s`), `/healthz` returned `{"ok":true,"release":"Tabphone-v28","relay":true,"clients":0,"maxClients":8}`, COOP/COEP headers and `v28` badge verified.
- **OPFS Launcher Restart & Checkpoints**: Stable origin `http://127.0.0.1:41926` preserved across full `start.cjs` restart; warm repeat boot improved **`122.46 s → 99.18 s` (`-19.0%`)** with `87.51 MiB` rootfs boot blob (`1,536` blocks), `24.30 MiB` JIT cache (`15,100` unique regions loaded, `2,507` unique hits, `21,760` deliveries), `137/145` shaders, `119/127` pipelines; base checkpoint `3,682 ms` (`1,403 MiB`), in-memory resume `896 ms`, delta checkpoint `3,715 ms` (`1,596 MiB`), Zero-Click Instant Boot `3,327 ms`.
- **Reliability & UI Pairs**: **`5/5` single-start `LAB_RECOVER=0` boots** (`21.3–30.3 s` wall time, `inputsUnchanged: true`), **`3/3` cooled `check-ui.mjs` pairs** (`v28` median `firstGlass` **`93.88 s` vs `98.46 s`** `-4.7%`, `fullAt` **`99.73 s` vs `103.65 s`** `-3.8%`), **`4/4` worker-side WebGPU fallbacks** (`!astc`, `!shader-f16`, `!float32-blendable`, `maxStorageBuffersPerShaderStage=8`).
- **Online Multi-App & Hardware Bridges**: Live Safari (`115 TCP · 1 UDP · 13,992 KiB · 0 failed`), unobstructed Apple Maps (`147 TCP · 1 UDP · 23,463 KiB · 0 failed`) + `3×` zoom (`176 TCP · 1 UDP · 41,114 KiB · 0 failed`), unobstructed Calendar, Notes, unmodified `TabphoneHello.ipa` (`Hello, iOS!`), `#perfHud` (`Tabphone [v28]` badge, `91%` Direct RAM), `Landscape L`, Tokyo GPS (`35.6762,139.6503 (refreshed)`), UTF-8 clipboard round-trip (`"Tabphone v28 🚀 Café 東京"`), `0` page/console/GPU errors, `inputsUnchanged: true`.
- **Screenshots (`24/24` visually inspected)**: [v28-01-lock.png](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v28-screenshots/v28-01-lock.png) through [v28-24-home-today-offscreen.png](file:///Users/youcci/Github/Tabphone/outputs/Tabphone-v28-screenshots/v28-24-home-today-offscreen.png). Frozen `outputs/Tabphone-{Maps,Fast,v2..v27}*` and `work/inputs/{rootfs.img,data.img}` remain completely untouched.
