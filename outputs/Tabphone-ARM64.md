# Tabphone ARM64 trial at normal guest speed

The new [ARM64 launcher](Open%20Tabphone%20ARM64%20Lab.command) runs the system in Chromium with unkernel, Carryseed 0.3.1, the ARM64-to-WASM translator, Metal command translation and WebGPU. The three input files stay local. The guest uses 3.75 GiB of RAM and a normal monotonic clock. The older [Glass Lab](Open%20Tabphone%20Glass%20Lab.command) still runs the diagnostic ⅛ clock. Neither version provides real-time interaction.

## Two successful eight-worker boots

Both runs used the real guest clock. The browser drew the wallpaper, Calendar, Weather, Search and dock, then opened World Clock with one tap. The tests verified the Stopwatch screen and the Home grid after a swipe. Both runs preserved the input file sizes and modification times.

| Milestone | [Launcher run](Tabphone-ARM64-launcher.json) | [Profiled run](Tabphone-ARM64-profiles.json) |
| --- | ---: | ---: |
| Lock Screen and swipe | [151.2 s](Tabphone-ARM64-launcher-Lock.png) | [258.5 s](Tabphone-ARM64-Lock.png) |
| Full-color Home Screen from Start | [180.7 s](Tabphone-ARM64-launcher-Home.png) | [269.0 s](Tabphone-ARM64-Home.png) |
| Unlock to recognized Home grid | 29.4 s | 10.5 s |
| Tap to World Clock | [8.0 s](Tabphone-ARM64-launcher-Clock.png) | [9.3 s](Tabphone-ARM64-Clock.png) |
| Tap to Stopwatch | [2.1 s](Tabphone-ARM64-launcher-Stopwatch.png) | [2.1 s](Tabphone-ARM64-Stopwatch.png) |
| Swipe to Home | [2.2 s](Tabphone-ARM64-launcher-Return.png) | [1.7 s](Tabphone-ARM64-Return.png) |

These are elapsed times until the test recognized visible landmarks. Boot checks run about every three seconds, Clock checks every second and subsequent interactions every 350 ms, plus capture overhead. The test pauses eight seconds after it recognizes Home before tapping Clock. The Clock launch timing starts at the tap.

The unprofiled Lock Screen started with a black background. Two CollectionsPoster processes ended before the wallpaper appeared. The profiled guest logged separate launch and scene timeouts before a later attempt succeeded. Weather rendered its “Weather Unavailable” state. Both trials showed an early chronod breakpoint. Some services still miss deadlines, so a black background or incomplete widgets remain possible.

The browser logged actual translated QuartzCore draws including `glass_background_cr_lph`, `glass_background_sdf_cr_lph` and `glass_foreground_sdf_lph`. No Metal pipeline rejection or WebGPU error was observed in the successful runs. The test covers Home and Clock. Other apps and glass materials remain unverified.

## Try it locally

Close the native Carryseed app so the inputs stay stable. Double-click [Open Tabphone ARM64 Lab.command](Open%20Tabphone%20ARM64%20Lab.command) and leave its Terminal window open. Drag **Image**, **rootfs.img** and **data.img** together from Finder into Chrome, then click **Start**. Keep the tab in front. Wait for the date, flashlight and camera before clicking **Swipe up**. Give the icons and wallpaper time to fill in. **Stop** discards the in-memory disk changes.

## What changed

The baseline spent much of its sampled user time in Carryseed's signal entry and instruction emulation. The machine that prepared this disk supports more ARM64 operations than kwemu. Repeating the signal round trip for common shared-library calls left less time for apps.

The accelerated guest reuses Carryseed's instruction translations during startup. The loader prepares selected code sections in the private shared cache once, before launchd forks. It reported 2,002 translated library instructions, in addition to the separate stub pass. The original disk files remain unchanged. The build also uses inline LSE atomics and assigns Linux scheduling priorities inside the guest when a service starts. The browser now bounds queued pointer moves and keeps taps in order.

## Boot observations

The instrumented baseline hit SpringBoard's backlight watchdog and remained on a spinner. I stopped it after about 11 minutes. The old automated unlock attempted to swipe on that spinner. The revised test detects the date, flashlight and camera even when the wallpaper is black. An [earlier uninstrumented run](Tabphone-unkernel.md#full-system-check) recorded icons after 731 seconds with no wallpaper.

The accelerated four-worker guest reached the [Lock Screen](Tabphone-ARM64-4-Lock.png) after 293.6 seconds and the [Home icon grid](Tabphone-ARM64-4-Home.png) after 369.7 seconds. The wallpaper stayed black. A single tap did not produce a visible Clock screen within 180 seconds. This test preceded the input queue change.

## Interpreting the profiles

[Sample counts and interaction measurements](Tabphone-ARM64-profiles.json) were collected from a 50 Hz sampler and a second sample every 5,000,003 retired ARM64 instructions. The figures below are cumulative for the first two minutes. The compatibility-layer share counts samples in the entire ikernel executable, including its libraries and trap handlers, as a fraction of guest user-mode samples. The denominator excludes Linux kernel time. MIPS estimates measure aggregate emulated throughput across all workers, including the cost of emulating compatibility routines.

| Build | Workers | Approximate aggregate MIPS | User time in ikernel |
| --- | ---: | ---: | ---: |
| Baseline | 4 | 452 | 30.3% |
| Accelerated | 4 | 539 | 11.3% |
| Accelerated | 8 | 709 | 11.6% |

Host load and swapping varied. An initial overlapping test stalled under memory pressure and was discarded. Final full-system runs were sequential. The input changes and host load also varied between runs. These are single boot observations, so the timings cannot isolate the effect of worker count.

The original 0.3.1 logs only showed signal 9. Inside the instrumented guest, runningboardd logged a 20-second process-launch deadline for CollectionsPoster followed by a 10-second scene-creation deadline. The widget watchdog is separate. A chronod breakpoint also recurred. The build keeps these deadlines intact.

## Isolating earlier JIT compilation

[Four alternating pairs](Tabphone-ARM64-jit.json) in Chromium 160 on the same M4 Max used one unkernel worker, 2 GiB and the identical regular 0.3.1 guest. This isolates promotion at 65,536 retired instructions versus 131,072. The threshold still adapts if compilation becomes expensive. The first pair was unusually slow. The table shows medians of all four pairs.

| Task | Stock threshold | Earlier compilation |
| --- | ---: | ---: |
| Linux shell | 65.3 ms | 74.3 ms |
| First iOS df | 201.6 ms | 219.6 ms |
| Warm df | 36.2 ms | 35.5 ms |
| Warm vm_stat | 31.9 ms | 32.5 ms |
| Foundation including timers | 1,270.7 ms | 1,269.4 ms |
| Metal workload | 2,799.3 ms | 2,717.2 ms |

Earlier promotion alone produced mixed results. The lab tests it as part of the experimental system preset. The standard launcher retains the upstream threshold. All eight comparison guests completed the same Metal sequence and matched all 18 QuartzCore glass readbacks. These checks cover translated shader variants and selected live surfaces. They cannot establish visual correctness across every iOS app.

Build and reproduction commands are in the [source archive](Tabphone-unkernel-source.zip) under `unkernel-lab/README.md`. This archive includes no Apple firmware, disk images or captured screens.
