# Carryseed in Chromium with unkernel and Vetro

**The eight-worker ARM64 experiment reached the [full-color Home Screen](Tabphone-ARM64-launcher-Home.png) at normal clock speed in 3 minutes 1 second.** [World Clock](Tabphone-ARM64-launcher-Clock.png) opened in 8.0 seconds and swiping back from Stopwatch took 2.2 seconds. A separate profiled boot reached Home in 4 minutes 29 seconds. See the [normal-clock report and limitations](Tabphone-ARM64.md) for both tests. The earlier unkernel and Vetro tests below use different configurations.

## Try it locally

Close Carryseed to keep the disk stable. Double-click one of the launchers below. Leave its Terminal window open. Drag **Image**, **rootfs.img** and **data.img** together from Finder into Chrome and click **Start**. The launchers expect the sibling work folder from this workspace. Stop discards writes. The lab has no resume or saved checkpoints.

- **[Open Tabphone ARM64 Lab.command](Open%20Tabphone%20ARM64%20Lab.command)** starts the eight-worker 0.3.1 experiment with 3.75 GiB and normal guest time. Wait for the date, flashlight and camera before clicking **Swipe up**. Keep the tab in front. The wallpaper can take several attempts to load.
- **[Open Tabphone Glass Lab.command](Open%20Tabphone%20Glass%20Lab.command)** selects the working 0.3.1 system setup with four cores, 3.75 GiB of RAM and the guest clock at one-eighth speed. Allow around ten minutes for boot on this Mac. If the display sleeps, use **Power**. Wait for the wallpaper, click **Swipe up** once and give it time to settle. Click Clock once to open it. Guest time will lag behind real time.
- **[Open Tabphone Lab.command](Open%20Tabphone%20Lab.command)** uses normal timing. Choose **Workspace** or **0.3.1** under **Carryseed guest kernel** and use **Compare with Vetro** for a fresh pair. The [example](Tabphone-unkernel-comparison.png) shows an independent 0.3.1 run with other guests active. Its numbers differ from the medians below. Experimental system boot in this launcher can leave the wallpaper black.

Browser execution includes the guest, JIT, virtual Metal device, shader translation and WebGPU rendering. Node serves static files from a random loopback URL and supplies the isolation headers for shared memory. The disk images are browser file handles. Node has no upload or remote execution endpoint. No native Mac Metal helper runs the guest's commands.

## Six pairs of fresh browser guests

| Task | unkernel | Vetro | Lower median time |
| --- | ---: | ---: | --- |
| Linux shell ready | 74.2 ms | 1,381.2 ms | unkernel by 18.60× |
| First iOS `df` | 247.9 ms | 1,726.2 ms | unkernel by 6.96× |
| Warm `df` | 40.3 ms | 306.3 ms | unkernel by 7.61× |
| Warm `vm_stat` | 37.4 ms | 302.5 ms | unkernel by 8.10× |
| Foundation, threads, dispatch and timers | 1,279.8 ms | 788.3 ms | Vetro by 1.62× |
| Guest Metal test, 28 command buffers | 2,846.0 ms | 5,816.7 ms | unkernel by 2.04× |

[All 12 runs and binary hashes](Tabphone-unkernel-results.json) were collected in Chromium 160.0.8195.19 on an Apple M4 Max. The order alternated per pair. Each guest had one CPU and 2 GiB of RAM, a fresh overlay, identical prepared root and data images, and the same adapted Carryseed ikernel built from [8b8d85c](https://github.com/everettjf/carryseed/tree/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22). Vetro boots the local Linux Image. Unkernel uses the [Wasmdroid v10 kernel](https://github.com/Aditya1404Sal/wasmdroid/blob/2e83d866d3a5c948dceed47a72fcf9486005729f/site/android-kernel.sha256). The virtual disk reads and guest commands were timed inside a browser worker. Input sizes and modification times stayed unchanged.

The shell measurement starts with engine initialization after fetching the assets and reading the Linux Image. Warm measurements take the median of five additional runs per guest, then the median across guests. The Metal measurement includes installing the plug-in into a disposable overlay, starting the relay and process, compiling and running shaders, and checking readbacks. It measures the entire command through console delivery. Host load, kernel differences and virtual clocks affect these results. The numbers cannot predict ARM64 instruction throughput, animation FPS, or how soon a tap will open an app.

### Why the Foundation result reversed

A [separate two-pair diagnostic](Tabphone-unkernel-foundation.json) timestamped output from the unbuffered Foundation program. Unkernel reached its first asynchronous callback in 187 ms versus 762 ms for Vetro. The interval from the delayed callback to the third timer report took 1,012 ms on unkernel and 56 ms on Vetro. The test drives a run loop with a one-second deadline. The two virtual clocks advance differently while idle. Console batching also affects individual intervals. These observations explain why the full timer test favors Vetro despite the faster initial work on unkernel.

### Liquid Glass and Carryseed 0.3.1

Each guest executed 28 Metal command buffers, including 18 distinct background and foreground QuartzCore glass variants translated from the iOS library. The probe checks controlled input textures, shared surfaces and reads from copied buffers. The 18 reported pixel words matched on every run. The browser translator covers specific shader families. The test cannot establish pixel parity with an iPhone or coverage across all apps.

I also built [Carryseed 0.3.1](https://github.com/everettjf/carryseed/releases/tag/v0.3.1)'s guest ikernel separately with the same clock and floating-point adaptations. It passed [two more pairs](Tabphone-unkernel-0.3.1.json) with identical glass results. The Metal test medians were 3.34 s on unkernel and 7.73 s on Vetro. These extra runs overlapped a system boot. They establish compatibility for these commands. Differences between releases are too small relative to the variations in system load to draw a speed conclusion.

The [upstream Metal backend](https://github.com/everettjf/carryseed/blob/v0.3.1/docs/metal-backend-plan.md) removes Vulkan translation on macOS and calls a native Metal device. This project already uses a direct browser bridge and [WebGPU shader modules](https://www.w3.org/TR/webgpu/#dom-gpushadermoduledescriptor-code) take WGSL. The browser still needs translation. The new Unix transport retains the 176-byte request header and accepts the lab's existing 256 MiB device region. Its TCP-specific 1 GiB configuration is separate. The new VideoToolbox host calls have no implementation here. The improved IOSurface handling, two-plane textures, render-target swizzles and video-scaler selection are useful references for future WebGPU work.

## Earlier full-system checks

The four-worker system runs use the stock 1170 × 2532 display from build 24B156. They overlap other tests, use different amounts of guest RAM and have independent observation windows. [Selected boot and GPU events](Tabphone-unkernel-system.txt) exclude the startup shader probe.

**Workspace guest, 3 GiB.** The system reached the [Lock Screen](Tabphone-unkernel-Lock.png) with a live QuartzCore `glass_background_cr_lph` draw. The first observed glass frame was at 525 s, following an 848-operation Metal submission. The wallpaper remained black. Several widget and CollectionsPoster processes exited on signal 9, and chronod hit a breakpoint. I saw no rejected system Metal pipeline. The test originally waited for the wallpaper before swiping. It timed out after 650 s. No Home or Clock time was recorded for this run.

**0.3.1 guest, 3.75 GiB.** The [Lock Screen](Tabphone-unkernel-0.3.1-Lock.png) used `glass_background_cr_lph` at 638 s. I swiped up at 709 s. [The transition](Tabphone-unkernel-0.3.1-swipe.png) included `glass_foreground_sdf_lph` and `glass_background_cr_lph`. The [Home Screen grid and dock](Tabphone-unkernel-0.3.1-Home.png) appeared at roughly 731 s, with `glass_background_sdf_cr_lph` in use. The wallpaper was black, Weather had no forecast and the Calendar widget showed a stale date. The strict wallpaper check timed out at 740 s before it could launch Clock. These are elapsed times on the loaded test Mac, sampled every three seconds plus capture time. The 22 s between swipe and visible grid is a single observation.

The same CollectionsPoster and widget exits occurred while available guest memory was above 2 GiB. The logs show no failed JIT compilations or rejected Metal pipeline in this run. They do not identify which service requested each exit. The new guest by itself did not restore the wallpaper.

### 0.3.1 with the diagnostic clock

The [Glass Lab run](Tabphone-unkernel-diagnostic-Home.png) used the same four workers and 3.75 GiB with one guest second per eight wall seconds. This gives services extra wall time before their deadlines. It also delays timers and input pacing. The comparison worker stays on its normal clock. Unlike the two overlapping system tests, this run had no second full-system test running. The change in load means this single success cannot establish that the clock change alone fixed startup.

| Event | Observed wall time |
| --- | ---: |
| First recorded live glass draw during startup | 8 min 36 s |
| Swipe up on [full-color Lock Screen](Tabphone-unkernel-diagnostic-Lock.png) | 9 min 8 s after Start |
| [Home icons and dock](Tabphone-unkernel-diagnostic-Home.png) | 9 min 52 s after Start |
| Swipe to Home | about 44 s |
| Tap to [World Clock](Tabphone-unkernel-diagnostic-Clock.png) | 27.8 s |

The [unlock animation](Tabphone-unkernel-diagnostic-transition.png) used the guest foreground and background programs. The [settled Home Screen](Tabphone-unkernel-diagnostic-settled.png) shows the wallpaper through Search and the dock. Calendar updated to the 16th. Weather said Unavailable. The [Clock frame](Tabphone-unkernel-diagnostic-app.png) showed both cities and the four tabs. The run reported no Metal rejection, chronod breakpoint or widget termination. It passed the Clock screen check and input file checks. There was no test of Settings, Control Center or third-party apps on unkernel.

The original screen checker looked for red in an area that was dark burgundy on this wallpaper. Its log calls the timed swipe an attempt before wallpaper and marks the icon grid as wallpaper unverified. The screenshots show the wallpaper. A separate Chromium replay checked ten icon landmarks and three wallpaper patches in the captured Home frame. It accepted the settled full-color image and correctly distinguished the black Home Screen, boot logo, Lock Screens, transition and Clock. This check is now part of the lab tests.

For context, the [earlier Vetro release runs](Tabphone-performance.md#cold-boot-and-interaction) took 8 min 18 s to 9 min 59 s to show Home and 32.5 to 40.3 s to open Clock. Different guest clocks, unlock timing, system load and build versions prevent a direct UI speed ranking. The paired measurements above establish faster performance on particular workloads. A matched four-core interaction benchmark with working wallpaper on both engines remains open.

## Reproduction

The [source archive](Tabphone-unkernel-source.zip) contains the original Tabphone build sources, the lab, the guest kernel source subset and instructions in `unkernel-lab/README.md`. Pinned third-party dependencies are fetched at build time. The archive excludes firmware, user disks and checkpoints. The original Tabphone HTML and launcher are unchanged.
