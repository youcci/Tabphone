## Normal-clock ARM64 experiment

Use Node 24 for the TypeScript imports. First build both regular guests as above. In the lab directory, build the additional 0.3.1 guest and run the checks.

```sh
LAB_FAST=1 LAB_GUEST_VERSION=0.3.1 bash build-ikernel.sh
clang++ -std=c++20 -Itmp/carryseed-new/kernel cache-test.cpp -o tmp/check-cache
tmp/check-cache
node --test test.mjs
LAB_FAST=1 LAB_GUEST_VERSION=0.3.1 LAB_CPUS=4 LAB_SYSTEM_MIB=3840 LAB_JIT_BUDGET=65536 node server.mjs --open
```

The optional **Open Tabphone ARM64 Lab.command** launches this experiment with the normal clock. Keep Chrome in front. Wait for the date, flashlight and camera before swiping. Some app icons can remain gray while the icon service runs. The workspace guest, Vetro and the ⅛ clock launcher remain available.

- The accelerated system guest uses the LSE atomics advertised by kwemu. During launchd startup the loader applies Carryseed's existing plain instruction forms to private shared-cache mappings. Only small headerless executable stub mappings with an exact stub pair and selected hot libraries' instruction sections are eligible. The corecrypto image is excluded. No changes are written to the selected disk images. The compiled guest only runs inside the virtual machine.
- The scheduler hints run at guest process startup. This avoids periodically enumerating processes and gives the compositor, widgets and apps a head start. Timers, watchdogs and screen content remain under iOS control. The panel queue keeps press and release events in order and coalesces backlogged moves.
- `LAB_CPUS` accepts four or eight system workers. The browser comparison always uses one CPU per guest and the regular ikernel. Extra workers have independent code caches and require more host memory.
- `LAB_JIT_BUDGET` selects 131072 (upstream), 65536 or 32768 retired instructions for promotion. The browser expands the multi-core kernel before tuning, verifies SHA-256 and adjusts the four fixed-size immediates for initialization, reset and adaptive cost. The upstream cost adjustment still applies. Unknown builds fail validation. The original bundle stays intact. The optional budget applies to unkernel only.

To compare the JIT setting alone, run the following command. Each pair uses fresh one-core browser guests and the regular 0.3.1 ikernel. The order alternates, and the measurements include the cost of checking and loading the kernel.

```sh
LAB_GUEST_VERSION=0.3.1 LAB_JIT_BUDGET=65536 node benchmark.mjs 4 tmp/jit-pairs.json --jit
```

### Profiling a full boot

Run one system test at a time. Use a separate capture directory for each run. Profile snapshots are cumulative. The 50 Hz sampler has one tick bit per CPU. Missed ticks and dropped events are separate counters. The instruction counter samples every 5,000,003 retired instructions. Raw local logs may contain guest paths and process identifiers.

```sh
export LAB_PROFILE=1 LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1
bash build-ikernel.sh
LAB_CAPTURES=tmp/baseline BOOT_MS=880000 node check-ui.mjs --boot --allow-grid --clock
export LAB_FAST=1 LAB_JIT_BUDGET=65536
bash build-ikernel.sh
LAB_CPUS=4 LAB_CAPTURES=tmp/four BOOT_MS=880000 node check-ui.mjs --boot --allow-grid --interactions
LAB_CPUS=8 LAB_CAPTURES=tmp/eight BOOT_MS=880000 node check-ui.mjs --boot --allow-grid --interactions
```

The test records the live WebGPU shader, Lock Screen, Home grid and wallpaper separately. The optional interaction sequence opens Clock, selects Stopwatch and swipes up to return. It retries the Clock tap once only if Home is still visible after 45 seconds. The measurement includes the first attempt. Omit `--allow-grid` to require the wallpaper. The guest watchdog logs distinguish delayed launches from delayed scene creation.

