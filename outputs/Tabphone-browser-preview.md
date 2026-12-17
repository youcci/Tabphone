# Tabphone browser preview

For the simpler two-disk launcher, use the [visitor website and hosting guide](Tabphone-website.md). The archive below retains the lab comparison tools.

[Static website](Tabphone-browser-preview.zip) · [Source and build guide](Tabphone-unkernel-source.zip)

This private preview runs the ARM64 guest and the Metal translator on the visitor’s machine. It uses browser workers, WebAssembly and WebGPU. The site host serves files. Neither disk goes to the host. The site has not been published.

For the latest experiments on this prepared Mac, use [Open Tabphone WebGPU Lab.command](Open%20Tabphone%20WebGPU%20Lab.command). See [how to run it](#running-the-lab-on-this-mac), [live startup and gesture results](#live-recovery-tests), [why ARM64 code stays in the interpreter](#why-arm64-code-stays-in-the-interpreter), the [Carryseed comparison](Tabphone-carryseed-055.md) and [lab source](Tabphone-lab-source.zip). The experimental changes are separate from the visitor download.

## What visitors need

Use a recent 64-bit desktop Chromium browser with hardware WebGPU, WebAssembly JSPI, shared memory and enough available RAM for the guest, graphics and disk overlays. The guest reserves 3.75 GiB. Saving a checkpoint temporarily requires a second guest memory allocation.

Choose **rootfs.img** and **data.img** together. These must be compatible prepared Carryseed images. This preview was tested with build 24B156. The images must stay unchanged during the run. The separate comparison mode also needs **Image**. The download includes no iOS firmware or user data.

Click **Start** and keep the tab visible. Once the Lock Screen shows the date, flashlight and camera, click **Swipe up**. It may take minutes for app icons and wallpaper to load. **Save & pause** stores one session in memory. **Resume** reconnects the running guest. Closing, reloading or stopping the tab discards it. **Save local log** exports recent diagnostic text to the visitor’s own machine. It can contain private information.

## Hosting

Serve the unzipped files together from a single HTTPS origin. A local loopback origin also works during development. Keep the two disk images outside the web root. The host needs to serve JavaScript with a JavaScript MIME type and apply the response headers in `_headers` to the page and workers. Hosts that ignore this file need equivalent configuration. The opener policy must be `same-origin` and the embedder policy must be `require-corp`. Do not open index.html as a file.

No compiler, Node server, browser extension or desktop application is needed on the visitor’s computer. The source archive includes build steps for the developer. Before public distribution, review all component licences, corresponding source and notices, and permission to distribute any system images separately.

## Verification

The current archive is 12,197,413 bytes with SHA-256 `c1f4c607b316eed70f1762b75ef51f88958eb22d1d82ec55d5d2a4cfc79db0b1`. Its 17 runtime files matched the source build byte for byte with the prepared binaries. The archive also contains hosting headers and component notices. [Both browser checks](Tabphone-preview-checks.txt) passed 18 guest glass readbacks and connected to the display. They used Chromium 160 on ARM64 and [Chrome 159 under x86-64 translation](Tabphone-preview-renderer.txt) on the same M4 Max Mac with 64 GB of RAM. Both browsers made only local GET requests. Neither changed the input file sizes or modification times. A physical x86 PC remains untested.

The updated preview writes an eight-byte padding record when the Metal completion queue wraps with exactly eight bytes remaining. The previous writer sometimes left that space empty. Carryseed could then wait indefinitely for a valid header. A new test fails against the old package at byte 248 of a 256-byte queue and passes at every legal alignment with this version. This resolves a reproducible display stall. The separate historical QuartzCore process exit has no conclusive diagnosis.

## Long ARM64 run with the queue fix

A [13 minute 28 second run](Tabphone-queue-profile.json) reached [Home with wallpaper](Tabphone-queue-Home.png) in 115.03 seconds. Clock opened in 5.98 seconds. A same-tab checkpoint restored Clock and switched to Stopwatch in 2.87 seconds, including the tap. The run opened [Control Center over Settings](Tabphone-queue-Control-Center.png) and finished on [Home](Tabphone-queue-Return.png). It submitted 3,428 canvas updates and passed ten eight-byte completion records. The [timing log](Tabphone-queue-timings.json) includes the command-line options, binary hashes and input file integrity check.

| Repeated interaction | Successful attempts | Median elapsed time |
| --- | ---: | ---: |
| Reopen Clock | 28 | 2.68 s |
| Reopen Settings | 25 | 2.50 s |
| Swipe Home | 55 | 2.47 s |

These values include time until the screen checker recognizes the target. An update immediately after input can also be from a previous animation. The best five-second window averaged 13.2 canvas updates per second and the peak one-second count was 26. The test requested 60 Hz. It did not sustain 30 fps. This diagnostic run used the same binary assets and queue fix as the website, with counters enabled and hardware ASTC disabled. Parts of it overlapped other browser checks, so it is a stability test. The [JIT layout comparison](Tabphone-jit-layouts.json) had mixed results in three pairs. The website retains the original region layout.

To repeat the long run, use the exported environment in the final section and run `LAB_TELEMETRY=1 LAB_NO_ASTC=1 LAB_CAPTURES=tmp/soak node check-ui.mjs --boot --interactions --app-resume --cycle-clock --soak` on a fresh output directory. Then run `node report.mjs tmp/soak`.

## Additional CPU tests

The separate [experimental source](Tabphone-experimental-source.zip) adds word-at-a-time JIT cache checks. A [Chromium cache test](Tabphone-cache-check.json) ran 8,192 lookups per round on 64 cached modules of about 8 KiB. Median time fell from 148.58 ms to 58.23 ms over six measured rounds. This measures a hot cache only. The optional ARM64 half-precision bridge also matched 786,432 register and flag comparisons against native ARM64 instructions on this Mac.

The [combined trial](Tabphone-half-profile.json) used `LAB_HALF=1`, `LAB_WORDS=1` and `LAB_TELEMETRY=1` plus normal hardware ASTC. Its [Home grid](Tabphone-half-Home.png) appeared at 148.51 seconds without wallpaper after the wallpaper process stopped three times with signal 9. Clock opened in 8.05 seconds and restoring the session through the Stopwatch tap took 2.66 seconds. [The run](Tabphone-half-timings.json) completed Clock, Settings, Control Center and return gestures. The guest installed 1,421 half sites. The website preview leaves both options off. The difference in host load and graphics configuration prevents attributing the slower launch to either switch.

## Gesture and launch timing

The [experimental source](Tabphone-experimental-source.zip) contains the tests and instrumentation for these separate builds. Each row represents one fresh ARM64 Chromium session using eight CPUs, a normal clock, a 60 Hz display request, a 65,536-instruction JIT threshold, hardware ASTC and word-based cache checks. Each session checked the guest glass shaders, opened Clock, switched to Stopwatch, reopened Clock four times, opened Settings, pulled down Control Center and returned Home. None modified the sizes or modification times of the input images.

| Trial | Home with wallpaper | First Clock | Median Clock reopen | Median swipe Home | Best 5 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Instrumented baseline](Tabphone-timeline-baseline.json) | 117.92 s | 6.12 s | 1.67 s | 1.81 s | 13.4 updates/s |
| [Metal resource batches](Tabphone-metal-batches.json) | 114.33 s | 6.33 s | 1.62 s | 1.65 s | 14.2 updates/s |
| [Batches and ARM64 clock entry](Tabphone-mach-clock.json) | 142.76 s | 6.29 s | 1.67 s | 1.67 s | 13.6 updates/s |

The table measures time to screen recognition in the interaction test. The browser also tagged the arriving frames independently. Over five returns from Stopwatch, the median time to the first matching Home frame was 1,542 ms before batching and 1,472 ms with batching. The median number of Metal messages in those intervals fell from 1,129 to 780. The browser took a median 0.52 ms from receiving a frame to submitting it to the canvas in the batched run. This excludes physical scanout.

Carryseed's SubmitBatch command lets the browser accept several resource operations in order in one request. The last telemetry sample in the batched run counted 16,187 operations in 3,491 batches. The additional clock experiment passed its 64 in-guest comparisons, but did not improve launch time consistently. A wallpaper process exited with signal 9 during that boot. The wallpaper was visible by the Home check. Workload and timing vary, and these single runs do not establish a general speedup. The website preview remains unchanged.

## Where launch time goes

Two more diagnostic runs sampled each virtual CPU up to 100 times a second. The browser counted samples in roughly 50 ms intervals. For each of four warm launches, it found the longest gap between input and the first matching Stopwatch frame, including the intervals between updates. The median of those gaps was 1.93 s with a 65,536-instruction JIT threshold. During those gaps SpringBoard occupied about 1.8 of the 3.55 active virtual CPUs, while backboardd used 0.2. The JIT spent a median of 86 ms compiling across workers during those same pauses. Time spent executing guest code is separate from compilation time.

- The [65,536-instruction run](Tabphone-cpu-65536.json) used the experimental toolbar swipe timing. It reached Home with wallpaper in 151.18 s. The first Clock launch took 11.59 s. After Settings reopened, the final swipe produced 35 subsequent canvas updates but stayed in Settings. That action timed out and is excluded from the CPU summaries. This is a partial run.
- The [32,768-instruction run](Tabphone-cpu-32768.json) restored the normal input timing. It reached the grid at 169.84 s without a confirmed wallpaper and opened Clock in 14.29 s. Reopens took a median of 2.62 s and returns took 2.18 s. All interactions completed. The fraction of pre-input user samples in compiled code rose from 45.1% to 50.8%, with a median of 964 compilations during the longest warm-launch pauses, up from 322. The smaller threshold is left off.

Both runs used Metal batching. CPU sampling adds overhead. The runs also differ in load and input pacing. These observations cannot establish the cause of the missed swipe or isolate a change in real-world speed.

## Disk and compositing experiments

The [parallel read test](Tabphone-parallel-io.json) served a separate static site with up to 32 simultaneous file reads per disk. It reached [Home](Tabphone-io-home.png) with wallpaper in 145.18 s and opened Clock in 6.29 s. A save took 386 ms and restoration took 1.20 s. Including a tap, [Stopwatch](Tabphone-io-resumed.png) appeared 2.78 s after resume began. The test also reached [Control Center](Tabphone-io-panel.png). Median times were 1.68 s to reopen Clock and 1.97 s to return Home. The best five seconds averaged 11.8 updates/s. Parallel reads remain optional.

A [Core Animation scheduling test](Tabphone-ca-scheduling.json) removed the guest override for asynchronous layer draws. The grid appeared in 151.21 s and wallpaper in 158.28 s. The wallpaper process received signal 9 twice. Clock took 10.92 s to open, with median reopens of 1.91 s and returns of 1.85 s. The best five seconds averaged 12.0 updates/s. Concurrent build work makes this trial unsuitable for isolating the effect of scheduling.

## Rebuilt CPU engines

The [experimental source](Tabphone-experimental-source.zip) contains build instructions for two ARM64 emulator kernels. The second doubles the number of decoded blocks and compiled regions per CPU, costing 72 MiB more within the eight-core guest. The stable website above still uses the original kernel.

The expanded cache passed six WebAssembly test configurations with 184 passes and one skip each. Each configuration exercised compiled code in the last slot of the new cache and reset it. Zig reported 55 of 55 build steps successful and 239 of 250 tests passed with 11 skipped. Both static ARM64 browser builds requested the rebuilt engine, opened the display and passed all 18 glass checks. The larger cache also passed this initial browser check in x86-64 Chrome under Rosetta. These checks do not time the Home Screen or test all apps.

These full browser trials used separate static exports. Each started with fresh disk overlays and used a normal guest clock. Both reached Clock, Stopwatch, Settings and Control Center. Neither recorded failed JIT compilations at the periodic checks.

| Engine | First grid | First Clock | Median Clock reopen | Median return Home | Best 5 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Rebuilt baseline](Tabphone-engine-base.json) | 115.17 s | 6.09 s | 1.69 s | 1.78 s | 14.4 updates/s |
| [Larger cache](Tabphone-engine-wide.json) | 135.70 s | 8.44 s | 1.57 s | 1.91 s | 16.6 updates/s |

The baseline had wallpaper immediately and [on return](Tabphone-base-return.png). The larger cache had an [initially incomplete Home Screen](Tabphone-wide-initial.png). The wallpaper process received signal 9 three times. The wallpaper [appeared on return](Tabphone-wide-return.png). We could not time the first complete frame. The final samples showed 106,941 compilation attempts in 198 s for the baseline and 102,934 in 222 s for the larger cache. Lower compilation frequency did not translate into a faster overall test. Neither single run establishes causality.

## ARM64 instruction counters

The [instrumented baseline](Tabphone-kw-counters.json) recorded aggregate counts from all eight virtual CPUs at 200 ms intervals. It excludes partial intervals at either end of each action. Work includes background services. The profiler and concurrent build activity affected timings. The table covers successful transitions only.

| Interval | Guest instructions | Executed in compiled code | Revalidated blocks | New decodes |
| --- | ---: | ---: | ---: | ---: |
| Boot until unlock input | 152.82 billion | 74.78% | 842.86 million | 280.42 million |
| First Clock launch | 18.09 billion | 88.21% | 34.45 million | 15.29 million |
| Four Clock reopens | 11.80 billion | 80.44% | 45.00 million | 18.18 million |
| Five returns from Stopwatch | 8.92 billion | 70.92% | 49.94 million | 20.69 million |

Before unlock, 32,170 of 72,069 compiled region releases came from the storage ring dropping the oldest compiled blocks. Another 30,624 came from rebuilding regions to include more code. Only 2,457 were direct evictions to recover a compilation slot. These counts measure work and do not determine elapsed time.

After Settings reopened, the final toolbar swipe failed. All 14 writes completed within 413 ms. Nine later frames arrived without reaching Home in 90 s. This run did not complete. Its results cannot establish whether the guest consumed each write in time or why it remained in Settings.

## Checking consecutive ARM64 instructions

The emulator now has an optional `linear` build. The check for a previously decoded block reads consecutive instruction words in pairs. Blocks that followed a direct jump use the original per-instruction check. Six WebAssembly modes each passed 185 checks with one skip. Zig reported 55 of 55 build steps successful, 241 tests passed and 10 skipped. The new tests cover every instruction position at a page boundary and two jumps with cancelling offsets.

The first run produced no display frames. I stopped it after 132 seconds when reads and Metal requests had stopped advancing. The [fresh retry](Tabphone-engine-linear.json) reached [Home with wallpaper](Tabphone-linear-home.png) in 114.24 s, opened Clock in 5.97 s and reached [Control Center](Tabphone-linear-panel.png). Median times were 1.69 s to reopen Clock and 1.64 s to return Home. The best five seconds averaged 15.0 updates/s. The median arrival of the first matching Home frame from Stopwatch was 1.38 s. One successful retry does not establish a reliable speed improvement.

## Reserving more space for compiled code

A [separate eight-CPU trial](Tabphone-engine-ring.json) doubled only the ring holding compiled operations, adding 2 MiB per virtual CPU. It kept the original lookup tables, compilation slots and nursery. The engine passed six WebAssembly test modes with 183 passes and one skip each. Zig reported 55 of 55 build steps successful, 239 tests passed and 10 skipped.

The grid appeared after 154.73 s. Wallpaper was confirmed at 156.77 s after two wallpaper process stops. The cold Clock launch took 9.59 s. Median Clock reopens took 1.70 s and returns took 1.79 s. The fastest five seconds averaged 14.0 updates/s. The last sample counted 96,484 compilation attempts in 244 s versus 106,941 in 198 s for the baseline. Aggregate worker compilation time rose from 7.19 to 8.53 s. More storage did not improve the end-to-end result in these trials. This feature remains optional.

## Sampling the browser workers

The [baseline profile](Tabphone-workers-base.json) and [split profile](Tabphone-workers-split.json) cover eight Chromium workers. Splitting the original 38,361-byte execution loop into smaller functions lets the profiler count the ARM64 interpreter, block decoder and other routines separately. Rebuilding the original kernel first produced the exact baseline SHA-256. The split interpreter is 14,525 bytes, and the remaining ARM64 execution function is 3,654 bytes.

| Split worker samples | Boot sample | First Clock | Four reopens | Five swipes from Stopwatch |
| --- | ---: | ---: | ---: | ---: |
| Samples | 60,971 | 40,403 | 34,174 | 40,371 |
| Decoded instruction interpreter | 25.07% | 8.65% | 13.84% | 15.69% |
| Execution loops | 10.99% | 3.48% | 6.16% | 6.78% |
| Anonymous WebAssembly functions | 32.29% | 11.40% | 14.30% | 13.83% |
| Block decoder | 5.91% | 1.93% | 2.95% | 3.61% |
| Saved instruction checks | 3.92% | 0.96% | 1.84% | 2.12% |
| JS compilation functions | 0.97% | 0.30% | 0.30% | 0.34% |
| Secondary entry and idle | 6.02% | 60.76% | 50.39% | 47.57% |

Counts are leaf samples from all eight workers at a requested 1.5 ms interval, including waits and background activity. The boot window starts about 20 seconds after Start and lasts about 16 seconds. The rows are selected categories. Generated code may appear as anonymous Wasm. Browser helper threads are outside the profile. A small JS compilation share does not measure total compilation cost.

The [baseline run](Tabphone-host-baseline.json) reached Home in 117.74 seconds and the [split run](Tabphone-host-split.json) in 165.07 seconds. Both reached Clock, Stopwatch, Settings, Control Center and Home again. The split run logged two wallpaper process stops. The tests overlapped with build activity and profiling. Their times cannot isolate the effect of code layout.

In the earlier baseline timing run the longest logged wait after the display took a swap was 123 ms. There were gaps of more than a second between submissions. Shortening a display wait timeout would not remove those gaps.

## Timing touch input under load

The [newer lab source](Tabphone-lab-source.zip) adds an optional clock calibration, gesture timing and local component profiling. The visitor package above stays on its tested build. No iOS images or shared-cache maps are included.

In the [timestamped run](Tabphone-touch-clock.json), six Linux console round trips yielded a clock interval 0.35 ms wide. The worker sent Carryseed time records for 158 of 160 touch samples, including all 14 parts of the unlock gesture. A move and release from the first return Home were already 259 and 291 ms old. They used the arrival-time fallback. These figures measure dispatch, not acknowledgement by iOS.

Home with wallpaper appeared in 170.92 s after two wallpaper process stops. The cold Clock launch took 10.46 s. Median reopens took 2.19 s and all seven swipes reached Home in a median of 1.83 s. The best five seconds averaged 12.6 updates/s. Concurrent compiler tests affected host load. This run establishes compatibility, not a speed improvement.

## Guest time by component

The [component counts](Tabphone-components.json) use a local map of 76 executable ranges across 36 shared cache files. The [timing record](Tabphone-component-timing.json) includes the interaction sequence and CPU sampling windows. These percentages count user-mode time samples across all virtual CPUs, excluding idle and kernel samples. Each gesture interval ends when the first matching frame reaches the browser.

| Sample window | User samples | CoreFoundation | Objective-C runtime | Carryseed | SpringBoard process |
| --- | ---: | ---: | ---: | ---: | ---: |
| Boot to unlock gesture | 77,732 | 18.68% | 9.77% | 10.42% | 14.36% |
| Cold Clock | 2,675 | 8.60% | 7.44% | 10.84% | 16.82% |
| Four reopens | 2,408 | 12.92% | 12.92% | 7.43% | 44.64% |
| Five swipes from Stopwatch | 2,901 | 12.48% | 12.17% | 8.82% | 37.64% |

The SpringBoard process column overlaps the component columns. On reopens SpringBoard received 1,075 samples, Clock 188 and backboardd 182. Of the 2,408 user samples, 1,441 were in decoded code. RenderBox received 772 samples during the first Clock launch, all in other processes than those three. Background work can overlap an app launch. These counts cannot establish how long the foreground thread waited or what caused it to wait.

The first grid took 140.23 s. Wallpaper was confirmed at 147.27 s. Clock opened in 9.89 s. This run included sampling and overlapped CPU test builds. It should not be used as an uninstrumented timing baseline.

## ARM64 engine comparisons without a CPU profiler

Three sequential cold boots used the same eight-worker guest, normal clock, Metal resource batching and a 60 Hz display request. No kernel compilation or other benchmark ran alongside them. Each static export matched its build before launching. The tests retained their timing instrumentation. Each row is a single session. The last column starts at the first app tap.

| Engine | Full Home | First Clock | Median Clock reopen | Median Home swipe | Best 5 s after tap |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Compact loop](Tabphone-engine-compact.json) | 130.78 s | 5.85 s | 1.76 s | 1.69 s | 14.4 updates/s |
| [Retain compilation progress](Tabphone-engine-retain.json) | 164.80 s | 5.99 s | 1.70 s | 1.64 s | 13.6 updates/s |
| [Common move handler](Tabphone-engine-moves.json) | 159.61 s | 5.87 s | 1.67 s | 1.64 s | 14.6 updates/s |

The compact build separates the decoder and compiler from the main loop, while keeping the interpreter inline. The second build reduces the amount of compilation progress lost by uncompiled blocks that survive a lookup collision. Its last sample recorded 132,949 compilation attempts versus 109,279 on compact. The third gives moves and immediate additions a common interpreter handler, retaining separate compiler operations. The two modified ARM64 engines each passed 55 build steps and six WebAssembly test configurations with 184 passes and one skip each. Zig reported 239 passes and 11 skips on the cache variant and 240 passes and 10 skips on the move variant.

The first unlock needed a retry on the last two builds. The test waits 30 seconds between attempts. The first swipe's 14 writes completed within 224 ms and 217 ms respectively. The wallpaper process stopped at least once on all three builds. The two retries produced particularly active Lock Screen windows at 34.2 and 36.6 updates per second. Those periods say little about smoothness after unlock. During the five swipes from Stopwatch the move build submitted a median 17.18 updates per second through the first matching Home picture. During four warm launches its median largest gap between submissions was 1.16 seconds.

## How much changes during a continuous drag

The [current lab source](Tabphone-lab-source.zip) measures a real mouse contact within the browser. Playwright moves left and right five times in nine seconds across empty space below the icons. During the middle eight seconds, the test compares 3,072 RGB samples in the icon rows with the last accepted picture. A change must exceed 24 in a channel at 1% of sample points. The clock widget and dock are excluded. This measures visible changes in a region. It cannot prove that the correct icon followed every touch, or that each submitted frame reached the physical screen.

| Eight-worker build | Full Home | Cold Clock | Four reopens, median | Seven swipes Home, median | Changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Regular delivery](Tabphone-drag-baseline.json) | 129.00 s | 5.87 s | 1.76 s | 1.56 s | 28 of 34 updates | 1.26 s |
| [Timestamped touches with catch-up](Tabphone-input-catchup.json) | 111.86 s | 6.02 s | 1.61 s | 1.60 s | 31 of 38 updates | 1.48 s |
| [Same timing with foreground scheduling](Tabphone-drag-combined.json) | 110.69 s | 5.95 s | 1.67 s | 1.65 s | 51 of 74 updates | 1.37 s |

All three used the stock ARM64 emulator at its tuned 65,536-instruction budget, eight workers, a normal guest clock, a 60 Hz display request, and WebGPU. The toolbar catch-up policy skips waits when a scheduled touch is already late. In the combined trial the median age of the 652 timestamped events when written was 2.39 ms, with a 95th percentile of 49.84 ms. The guest still took much longer to finish a gesture. That trial reached [Home](Tabphone-foreground-home.png), [Control Center](Tabphone-foreground-panel.png) and the [original grid after dragging](Tabphone-foreground-return.png). The busiest five seconds after the first tap averaged 15.0 canvas updates per second, compared with 16.4 on regular delivery.

These are individual completed sessions. The successful combined run had no recorded wallpaper process termination. The regular run had one. Times varied too much to attribute the difference to scheduling. [Three other attempts](Tabphone-no-panel.json), including the first catch-up trial and a trial of foreground priorities alone, were stopped after 120–132 seconds without a guest display service. Each had completed early launchd startup, recorded 29 Metal submissions, and had no active Metal queue in its last sample. Those starts are excluded from the timing table and are failures for a visitor.

### Checking startup separately

In a [short startup comparison](Tabphone-early-boot.json), six fresh Chromium instances alternated regular and foreground scheduling across three pairs. All six passed 18 guest Metal readbacks, connected the panel and submitted a first picture. Regular scheduling took 14.92–15.48 seconds from Start to the first picture. Foreground scheduling took 14.64–16.30 seconds. Each instance stopped there. These checks cover early startup only. A separate motion test timed out after 90 seconds before the display service appeared. The startup problem is intermittent.

### How input rate affected motion

The [eight-drag experiment](Tabphone-motion-sweep.json) used one [browser session](Tabphone-motion-session.json), with a single contact moving across the Home Screen for nine seconds each time. The order was normal delivery, 30 Hz, 15 Hz, 20 Hz and the same sequence in reverse. Each rate has two eight-second observation windows. Every drag began and finished on the original Home grid. Each move retained its time. No additional pictures or points were generated.

| Requested input limit | Moves sent/s | Visible changes/s | Changes in the two windows | Longest pause |
| --- | ---: | ---: | ---: | ---: |
| Normal | 55.31 | 5.69 | 45 and 46 | 1.39 s |
| 30 Hz | 26.81 | 2.69 | 21 and 22 | 1.31 s |
| 15 Hz | 14.06 | 5.13 | 40 and 42 | 1.34 s |
| 20 Hz | 18.69 | 4.38 | 48 and 22 | 1.26 s |

The display worker sampled complete intervals within the motion windows. On the first normal drag 97 of 143 requests had no staged WebGPU picture. On the last normal drag all 49 requests used WebGPU. The two had almost the same visible change count. During the second 20 Hz drag, 27 of 27 requests were served by WebGPU, despite a 1.26 second pause between visible changes. A request by itself does not establish that the pixels changed. The evidence supports keeping normal delivery.

Home with wallpaper took 117.50 seconds. Clock opened in 5.90 seconds. The tap was written in 0.18 ms, the first subsequent canvas update took 2.62 s and the first matching Clock submission took 5.86 s. The guest requested 38 pictures in the sampled first-launch interval, all served by WebGPU. The worker spent a cumulative 484 ms encoding, uploading, waiting and copying back across all GPU clients between the preceding frame and first Clock update matching the check. These intervals can overlap other work. The median of four reopens was 1.63 s. Seven returns Home took a median of 1.60 s. The busiest five seconds after tapping Clock averaged 14.6 canvas updates/s.

After the final return Home, Preferences and a background update service were reported as terminated by signal 9 during the movement trials. They were not relaunched to check retention. The completed drags do not demonstrate app stability.

### CPU activity during the longest pauses

The [pause breakdown](Tabphone-component-pauses.json) revisits the instrumented component run above. Each window begins at the input or at a picture received by the page. It ends at the next picture, up to and including the first one matching the destination. The longest gap on the first Clock launch was 5.96 seconds, starting 212 ms after the tap. Of 3,687 time samples, 2,038 were idle across the eight cores. The icon service accounted for 668 samples and SpringBoard for 304. Of 456 samples attributed to RenderBox, 445 were in compiled code. The existing recording cannot identify which of those samples were in the icon service.

The longest gaps on the four Clock reopens were 1.58, 1.20, 1.04 and 1.42 seconds. SpringBoard received 226, 157, 167 and 291 samples, respectively. Timing bins during the first launch gap spanned up to 128 ms. Sampling adds overhead and processes run concurrently. These counts locate busy code without proving what blocked an individual app.

### Preparing interface code and retaining JIT progress

Two additional [lab](Tabphone-lab-source.zip) experiments ran separately, with eight CPU workers, a normal clock, a 65,536-instruction budget, unmodified pointer delivery and the same 60 Hz guest display setting. Both exported sites passed byte comparisons before launch and reached Clock, Stopwatch, Settings, Control Center and Home again.

| Trial | Home with wallpaper | First Clock | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Seven additional UI libraries](Tabphone-ui-preparation.json) | 115.15 s | 8.82 s | 1.62 s | 1.65 s | 31 |
| [Compilation history](Tabphone-engine-history.json) | 172.38 s | 6.29 s | 2.05 s | 1.94 s | 24 |

The first guest prepared 191 more instructions using Carryseed's existing substitutions in the private launchd mappings. The first grid appeared at 110.49 s before the wallpaper was confirmed. The wallpaper process received signal 9 once in each trial. The history trial also needed a second unlock gesture. A read-only local examination of interface library names overlapped a few seconds of this trial. The timing differences are not controlled estimates of a single change.

The history experiment used 96 KiB per CPU from the nursery for recently displaced blocks' countdowns. The same virtual and physical addresses are needed to reclaim a countdown. The instructions still go through decode. The new tests include changing the instructions at the same address. All 55 Zig build steps succeeded, with 239 of 251 tests passing and 12 skipped. Each of six WebAssembly test configurations reported 185 passes, one skip and zero failures.

The last periodic sample of the history session recorded 233,359 compilation attempts over a longer run, compared with 113,422 on the regular motion baseline. The history trial averaged 30 canvas updates/s in a five-second window before the first app tap and 13/s in the busiest five seconds after it. Neither change is enabled in the visitor site.

### What repeats after the first Clock launch

An [instrumented retry](Tabphone-ui-cpu-session.json) reached Home in 111.35 seconds with wallpaper. The cold Clock launch took 6.00 s. The median reopen took 1.98 s and the median swipe to Home took 1.60 s. During dragging, 26 of 39 canvas updates changed the sampled region in eight seconds. Sampling can affect performance. The run added a system task list and local attribution for 97 executable ranges across 36 shared-cache files.

The [activity by library and process](Tabphone-ui-cpu-components.json) separates calls by process name. All columns count user-mode time samples across all workers. The process columns overlap the interpreter column. Other services ran at the same time.

| Window | Total | Decoded interpreter | SpringBoard | Icon service | Clock process | Display service |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First Clock | 1,845 | 943 | 390 | 483 | 421 | 144 |
| Four reopens | 2,897 | 1,673 | 1,283 | 0 | 180 | 201 |
| Five returns from Stopwatch | 2,273 | 1,508 | 966 | 0 | 111 | 382 |
| Continuous drag | 2,678 | 1,708 | 1,048 | 1 | 3 | 429 |

All 407 RenderBox samples in the first Clock launch were in the icon service. Of these, 397 were in compiled code. The longest pause before a new picture lasted 2.24 s, including 133 of those samples. No RenderBox samples appeared in the other three windows. Conversely, all 227 vImage samples on reopens came from SpringBoard, with 200 in compiled code. During dragging the most active named library was CoreFoundation with 382 user samples, 106 compiled. These counts do not measure causality or the speedup a replacement implementation might deliver.

The [preceding startup attempt](Tabphone-startup-cpu.json) never connected the guest display in its 90-second measurement window. In the first minute it recorded 48 backboardd CPU samples and none from runningboardd. The retry recorded 469 and 1,045 respectively. From 21 to 52 seconds the failed start had only 110 active samples out of 4,732 observed, compared with 24,172 of 24,778 during the successful boot. Missing ticks and idle workers reduce the number of samples. A process with zero samples might still exist.


An [additional eight short trials](Tabphone-early-services.json) took a guest process snapshot 10 seconds after console setup. All eight listed runningboardd, validated 18 guest graphics readbacks and produced a visible frame in 14.90–16.88 seconds from Start. None reproduced the stall with this diagnostic enabled. Since the listing was not active during the failed attempt, the service's state in that attempt remains unknown. A logging process changes startup timing. No scheduling or service change has been shown to fix this failure.

### Delaying ARM64 compilation

Three individual eight-worker sessions used the standard unkernel engine, regular input delivery, a 60 Hz guest display and the same interaction sequence. The first is the regular trial from the motion table. The other two also recorded display counters. The browser only changed the JIT instruction budget, leaving the automatic adjustment for expensive compilation in place. The attempt count comes from the last two-second sample before Home recognition and is cumulative across workers.

| Instruction budget | Home with wallpaper | Compile attempts | Cold Clock | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [65,536](Tabphone-drag-baseline.json) | 129.00 s | 82,105 | 5.87 s | 1.76 s | 1.56 s | 28 |
| [131,072, upstream](Tabphone-upstream-budget.json) | 105.05 s | 36,541 | 5.92 s | 1.66 s | 1.67 s | 19 |
| [262,144](Tabphone-late-budget.json) | 108.22 s | 18,374 | 5.47 s | 1.57 s | 1.52 s | 17 |

The first run at 131,072 timed out after 90 seconds without the display service. A fresh cold retry reached [Home](Tabphone-upstream-home.png). Both completed higher-budget runs unlocked on their first swipe. No wallpaper signal 9 was observed in either completed run. The regular run recorded one. The 262,144 trial required four changed immediate bytes on each supported kernel, checked by the kernel validation tests. Its busiest five seconds after tapping Clock averaged 15.6 submitted updates per second. It [returned to the original grid](Tabphone-late-return.png) after dragging.

These are individual measurements, not a paired estimate of speedup. Later compilation reduced the number of compilations but did not make dragging smoother. Neither threshold experiment changes the visitor package.

A [two-stage run](Tabphone-phased-budget.json) used a 65,536 base with unkernel’s 2× multiplier during startup. The first touch at the unlock swipe restored each CPU's normal cost feedback. The final periodic sample reported 35,159 successful compilation responses before the switch and 32,841 after it. Already decoded and compiled code stayed intact. The browser reached Home with wallpaper in 107.22 s. Clock opened in 5.94 s. Four reopens took a median of 1.74 s, seven swipes 1.55 s. Dragging produced 38 visible changes in eight seconds, with a 1.45 s pause. The busiest five seconds after tapping Clock averaged 14.4 updates/s. This trial combined a relatively quick boot with more visible changes during motion than the fixed high thresholds. The pauses are still far too long for real-time interaction.

### Display service startup

[Eight more short starts](Tabphone-early-inline.json) reused the first standard status poll for diagnostics, with no extra guest process before launch. Seven produced a visible frame in 14.36–16.47 s. One foreground-priority boot passed the 18 guest graphics checks but timed out after 45 seconds. Both of its status samples showed 1,902 MiB read, 503 Metal packets and no display updates. The routine guest process listing showed runningboardd, SpringBoard and backboardd present. All of their listed threads were sleeping. The guest did not report the wait channels. This establishes that the stall can occur with all three services present. It does not identify which dependency failed.

The [lab source](Tabphone-lab-source.zip) adds an optional single retry before panel connection. It requires the validated Metal test, the launchd early startup marker, no input, no display and three consecutive status observations with no additional Metal packets. Reads must increase by at most 24 MiB and compilation count by at most 320 over that span. It disarms on a panel, frame, power message, input, checkpoint or recognized graphics error. This rule could mistake a slow guest for a stalled one. It is off in the visitor site.

[Eight fresh starts with recovery](Tabphone-early-retry.json) all reached a first picture. Seven took 14.70–16.41 s without restarting. In the eighth case, the relay held at 502 packets for three observations. Across those 30 seconds, the guest read 12 MiB and compiled 223 blocks. It did not receive any input. The system started again with fresh temporary overlays and the original local files, connected its display at 58.37 s and submitted a first picture at 63.30 s from the original click. The machine’s original disk files retained the same sizes and modification times. The process listing during this stall did not include runningboardd. It was present in the earlier failed start, so both observations matter.

### Using the phone after a startup retry

The [follow-up series](Tabphone-retry-followup.json) used fresh temporary disks for each session. The test stops at the first picture if the initial launch works. It continues through app interactions only if an actual stall triggers the retry. All eight ordinary starts reached the first picture in 15.38–17.20 seconds. The first foreground-priority start also reached it in 15.38 seconds. These nine results do not time the Home Screen.

The second foreground-priority start stalled. The three observations at 17, 32 and 47 seconds showed 501 Metal packets, zero presentations and zero input. Reads increased by 12 MiB and compilations by 141 across the three observations. The replacement worker started 46.99 seconds after the first worker's boot event. From the original Start click, the first picture appeared at 62.56 seconds, unlock began at 151.47 seconds and [Home with wallpaper](Tabphone-recovered-home.png) appeared at 156.57 seconds. The browser reported both foreground and background QuartzCore glass shaders on the Home transition.

The [recovered session](Tabphone-retry-home.json) opened Clock in 6.02 seconds and Settings in 8.15 seconds. It also reached Stopwatch and Control Center. The four Clock reopens had a median of 1.59 seconds. All seven returns Home succeeded with a median of 1.53 seconds. During the middle eight seconds of a drag there were 29 changes in the sampled icon rows, with a longest pause of 1.23 seconds. [The final screen](Tabphone-recovered-return.png) had the original grid and wallpaper. The disk sizes and modification times matched the initial values on all ten runs. One fully tested recovery demonstrates that the phone can remain usable after the retry. The cause of the original stall is still unknown.

On this retry, 843 of 906 frame messages had an apparent negative transit time, as low as −0.22 ms. The [lab source](Tabphone-lab-source.zip) reports this clock discrepancy and omits intervals between the worker and page when their timestamps disagree. App recognition, frame arrival intervals, canvas submission and the sampled drag use the page or test harness clock independently. The visitor package has no automatic retry.

### Which operations run together

The [ARM64 operation profile](Tabphone-dispatch-pairs.json) counts consecutive decoded operations within each interpreter invocation on all eight virtual CPUs. It records no register contents, memory addresses or instructions. The separate operation counter and the new table differed by 56 out of 37.35 billion dispatches during the boot sample. All measurements use complete intervals between 200 ms counter samples. Spans of up to one sample at the beginning and end of an action are excluded. The profile includes other running services.

| Interval | Interpreter dispatches | Six most frequent pair types as a share of dispatches |
| --- | ---: | ---: |
| Before unlock | 37.35 billion | 16.95% |
| Cold Clock | 1.19 billion | 16.35% |
| Four Clock reopens | 1.35 billion | 17.11% |
| Five swipes from Stopwatch | 1.56 billion | 16.98% |
| Drag | 1.59 billion | 16.66% |

The same six kinds led each interval. Two were flag-setting arithmetic followed by a conditional branch, with a register or immediate operand. Three were consecutive register pair loads, register pair stores, or moves. The sixth was an immediate move followed by an immediate addition. These are counts of adjacent pairs, which can overlap. They do not measure time savings or the proportion of instructions that can be combined safely.

This [instrumented session](Tabphone-dispatch-session.json) reached Home with wallpaper in 123.96 seconds, opened both Clock and Settings, showed Control Center, and returned to Home after dragging. One wallpaper process received signal 9. The sampled icon rows changed 45 times in eight seconds with a longest pause of 1.88 seconds. Instrumentation affects performance.

### Interpreter dispatch and compiled memory access

Two independent CPU builds used the same 65,536-instruction compilation threshold. The interpreter build handles selected common sequences without returning to the main dispatch switch after every operation. The JIT build checks a range of up to eight adjacent, same-kind memory operations against one translation. If the range cannot use a single valid page, control returns to the interpreter before any operation in the group. The guest still executes each load or store in the original order.

Each build completed 55 of 55 build steps, with 241 of 251 tests passing and ten skipped. Each of six WebAssembly test configurations reported 185 passes, one skip and no failures per build. Added cases include precise faults on later accesses, base register changes, mixed register widths, reverse address order and 128-bit vector transfers.

The [interpreter benchmark](Tabphone-interpreter-bench.json) isolates decoded execution with guest compilation disabled. The [JIT benchmark](Tabphone-memory-bench.json) uses the pinned browser JIT host. Both run in ARM64 Chromium 160 with browser WebAssembly compilation enabled. The harness executes the same Linux ARM64 program under each engine in alternating order. After two warm-up pairs the table shows the median throughput change over six measured pairs. All outputs and instruction counts matched within each workload.

| Workload | Interpreter change | JIT change |
| --- | ---: | ---: |
| Sieve and recursion | −2.65% | +0.31% |
| Memory copy and arithmetic | −2.54% | −1.24% |
| Recursive Fibonacci | −1.09% | +0.37% |
| Floating-point arithmetic | −0.67% | +0.44% |
| SHA-256 | −0.47% | −0.38% |
| Bytecode interpreter | −4.41% | +0.10% |
| Register saves and restores | +2.52% | +50.56% |

The last row tests a deliberately favorable loop that repeatedly saves and restores twelve registers. The generated WebAssembly module shrank from 2,986 to 2,374 bytes. Both engines executed 45,088,843 instructions and returned the same sum as the native ARM64 program. This result is specific to the loop. The other six JIT results stay within 1.3% of the reference. These tests run one CPU with a memory64 harness. Full iOS uses eight workers and a memory32 kernel.

### Full browser tests of both CPU builds

All three trials ran separately in Chromium 160 at normal guest speed. Each used eight CPU workers, the same compilation threshold and a 60 Hz display request. The columns for reopens and Home swipes show the median of four and seven verified interactions, respectively. A dash indicates a failed test.

| Static build | Full Home | First Clock | First Settings | Clock reopen | Swipe Home | Changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Reference](Tabphone-sequence-control.json) | 158.65 s | 5.97 s | 8.17 s | 1.66 s | 1.60 s | 32 |
| [JIT memory checks](Tabphone-sequence-jit.json) | 127.55 s | 5.94 s | 8.18 s | 1.63 s | 1.65 s | 26 |
| [Interpreter sequences, incomplete](Tabphone-sequence-interpreter.json) | 126.56 s | 5.89 s | 7.95 s | 1.61 s | 1.49 s | — |

The reference boot includes a startup retry after 46.97 seconds. Both modified engines lost a wallpaper process to signal 9, then displayed the wallpaper on Home. These single runs do not establish a boot improvement. The JIT build rendered [Home](Tabphone-sequence-jit-home.png) and [Control Center](Tabphone-sequence-jit-panel.png). Its longest pause in visible icon motion was 1.99 seconds, up from 1.23 seconds on the reference. The register loop speedup did not carry over to app opening times. Neither CPU change is enabled in the visitor site.

The interpreter run reached both apps and returned to Home seven times. During the subsequent drag, the browser rejected a fixed-function QuartzCore fragment program with an AIR dynamic index error. The display service aborted. The incomplete record includes only earlier verified screens, and the final check of the selected disk files did not run. This shader translator was shared across all three builds.

### Virtual CPU changes and display requests

In a [separate stock CPU session](Tabphone-locality-session.json) I recorded [aggregate CPU counts](Tabphone-locality.json) from startup through dragging. These are observations of running threads in guest user mode. A CPU change compares consecutive observations of the same thread. A previous compilation compares earlier samples from the same process at the same block address. Neither is a direct measurement of an emulator cache miss.

| Window | User samples | Decoded samples | Decoded samples previously seen compiled only on other CPUs | CPU changes on the SpringBoard leader |
| --- | ---: | ---: | ---: | ---: |
| Boot to unlock | 60,637 | 32,004 | 5.1% | 10.9% |
| Cold Clock | 1,797 | 903 | 4.9% | 11.5% |
| Four reopens | 2,328 | 1,375 | 9.5% | 6.5% |
| Five swipes from Stopwatch | 2,693 | 1,704 | 9.3% | 6.2% |
| Continuous drag | 3,807 | 2,392 | 8.7% | 4.2% |

The SpringBoard leader changed CPU in 31 of 745 comparisons during the drag. Other SpringBoard threads changed CPU in 44.9% of comparisons and display service workers in 56.1%. Of all 2,392 decoded samples during that drag, 1,641 were the first observation at that address for that process. Sampling can miss earlier executions. The evidence gives little reason to pin only the SpringBoard leader to a CPU.

In 7.79 seconds of complete display measurements, 26 of 162 requests had a WebGPU picture ready. Of 136 missing pictures, 132 followed an earlier miss for the same surface ID without another observed Metal write to that ID. Four followed a successful presentation. Two additional pictures arrived from the software panel. A surface can change via software or be reused, so dropping repeated requests could lose real updates. In the full eight seconds, icon samples changed 18 times with a 2.06 s maximum pause. The grid and wallpaper were visible at the end.

### Conditional color transfer

I reproduced the fixed fragment error with two specializations of the guest's QuartzCore shader. The previous translator accepted a stack-based channel count only in a single-block loop. The updated translator also checks a one-arm or two-arm conditional in the loop. It verifies the branch destinations, counter, exit test and block order and keeps the existing maximum of four iterations. The renderer copies the required portion of the color buffer, including the later coefficients these paths need.

The [WebGPU comparison](Tabphone-color-checks.json) tested the old and new WebAssembly compilers with the same renderer. The original passed 28 of 30 specializations and rejected both new cases with the same AIR error as the failed drag. The new one passed all 30, including exact readback of all 1,024 pixels in each new case. One color channel took the upper branch while the other two took the lower branch. Alpha was preserved. The failed session had no shader selector trace, so the exact original variant is unknown. A separate two-plane YCbCr texture request for format 500 was also rejected in that session. This change does not add that format.

A [cold restart with the updated translator](Tabphone-sequence-color.json) and the interpreter sequence build finished the full test without any GPU rejection or wallpaper service termination in the log. It reached Home in 112.17 s. Clock opened in 5.81 s and Settings in 7.97 s. The median reopen took 1.78 s and the median return Home took 1.70 s. The busiest five seconds after tapping Clock averaged 15.8 canvas updates per second. During the eight-second drag window, icon rows changed 26 times with a maximum gap of 1.28 s. The [final Home Screen](Tabphone-color-home.png) showed both the grid and the wallpaper. Weather remained unavailable.

Replaying the 182 recorded fixed-fragment specializations from that successful restart against the old compiler produced no errors. The isolated pixel tests demonstrate the additional coverage. The successful boot alone cannot establish that the specific crash is fixed for all inputs.

The [updated visitor package](Tabphone-website-color.md) uses the newer Metal compiler with the standard ARM64 emulator. A separate static website test reached Home, saved and restored the guest, opened both apps and completed seven returns Home. All 188 JavaScript tests, including the larger disk overlay test, and all five Rust translator tests passed.

### Recycling decoded blocks

The [lab source](Tabphone-lab-source.zip) contains an optional ARM64 cache experiment. The usual decoder empties a temporary store when the next block might not fit. The new build reuses the storage of the oldest records first and leaves younger records available. It keeps a one-slot header per block and checks whether the lookup entry still owns that location. Entries that moved to the compiled-code store retain their copies. The CPU object stays the same size.

Two new tests cover wraparound, compilation progress, moved blocks, code changes and explicit resets. The build passed all 55 steps with 241 of 251 tests passing and 10 skipped. Each of six Wasm modes passed 185 checks with one skip and zero compiler failures. The browser and application suites passed 189 JavaScript tests, including the large disk overlay test.

On ARM64 Chromium 160.0.8195.19 the [JIT benchmark](Tabphone-window-jit.json) improved by a median 12.45% on a group of 8,192 functions with seven-eighths overlap between sweeps. Repeating the same functions gave −1.12%. Traversing all 16,384 functions gave +0.57%. The [interpreter-only run](Tabphone-window-decoded.json) improved by 11.04% on the overlapping case. The [seven general JIT cases](Tabphone-slide-general.json) ranged from −1.28% to +0.69%. The tests used native ARM64 checksums for all three new programs, equal instruction counts, two warmup pairs and six measured pairs in alternating order.

Both full runs below used normal guest time, a 65,536-instruction compilation threshold, a 60 Hz display request, eight CPUs, the updated color translator and fresh overlays. They ran one at a time without the operation counters. Reopens are medians of four, Home swipes are medians of seven, and changed samples count substantial changes to the icon rows during the central eight seconds of a nine-second drag.

| Engine | Full Home | First Clock | First Settings | Clock reopen | Home swipe | Changed samples | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Reference](Tabphone-sliding-reference.json) | 144.66 s | 6.36 s | 8.62 s | 1.69 s | 1.73 s | 31 | 1.76 s |
| [Incremental reuse](Tabphone-sliding-cache.json) | 117.17 s | 5.97 s | 8.40 s | 1.65 s | 1.62 s | 47 | 1.76 s |

The reference lost two wallpaper processes to signal 9 and a widget renderer later in the run. The modified [Home Screen](Tabphone-sliding-home.png) had a blank Weather widget and an old Calendar date. [After the drag](Tabphone-sliding-return.png) Calendar had updated and the weather was unavailable. The modified run recorded no signal 9. Normal variation in these services can affect startup. The busiest five seconds after tapping Clock averaged 14.0 canvas updates/s on the reference and 13.6 on the modified run. The latter showed 5.88 visible changes/s in the drag sample.

From Stopwatch to Home the median first matching frame submission was 1.48 s on the reference and 1.41 s with the change. The modified build sent the first canvas update in a median 159 ms. That update can be unrelated to the gesture. When reopening Clock, the modified build still had a median 1.11 s gap without a submission during transitions lasting a median 1.47 s.

The [first reference attempt](Tabphone-sliding-reference-retry.json) retried startup automatically after 62.04 s. It reached Home after 180.01 s including the retry. One wallpaper process stopped. The first modified boot connected the display and stayed on the Apple logo. I stopped that test at about 158 s. It logged a chronod abort and no more presentations from the 32 s through the 152 s sample. Earlier runs have also reached Home after the same abort. There is no established cause for the stall.

#### Why the improvement varies

The [reference counters](Tabphone-sliding-counts-reference.json) and [modified counters](Tabphone-sliding-counts-cache.json) cover only complete sample intervals and include all guest tasks. The boot interval ends at the first unlock input. A missing record means that the emulator found the matching block but its saved instructions were gone. This includes both temporary storage and the longer-lived store used by compiled blocks. An entry for a different address does not establish that the previous block would have run again.

| Interval | Decodes per million instructions, reference → modified | Missing records per million, reference → modified | Total decodes in millions, reference → modified |
| --- | ---: | ---: | ---: |
| Boot to unlock | 1,816 → 1,621 | 731 → 511 | 261.79 → 237.77 |
| First Clock | 1,786 → 951 | 598 → 233 | 8.81 → 8.39 |
| Four reopens | 1,553 → 1,652 | 479 → 376 | 11.46 → 9.65 |
| Five swipes from Stopwatch | 2,078 → 2,462 | 695 → 615 | 13.95 → 12.08 |
| Continuous drag | 2,625 → 2,255 | 914 → 606 | 18.31 → 14.61 |

During the drag, normalized decodes fell by 14.1%. On swipes the count per million rose 18.5% even though the total fell. Guest work varied from 6.71 billion instructions on the reference to 4.91 billion with the change. The share executed in compiled code fell from 74.2% to 65.0% there. During the first Clock launch, the modified system ran 8.83 billion instructions compared with 4.93 billion on the reference. These comparisons cannot isolate the cache's effect on latency.

Both the [profiled reference](Tabphone-sliding-reference-profile.json) and the [completed modified profile](Tabphone-sliding-cache-profile.json) lost two wallpaper processes. They reached Home in 159.23 and 157.43 seconds respectively. An [earlier modified profile](Tabphone-sliding-incomplete.json) reached Home on the second unlock gesture. A final return from Settings timed out after 90 seconds. All 14 input writes completed in 176.83 ms. The page received only six more updates and stayed in Settings. That run supplies no drag data.

The cache remains an optional experiment. A fresh extraction of the source archive reproduced all four exported sites and the existing visitor site byte for byte with their prepared kernels and other build inputs. The visitor downloads are unchanged.

### Instruction page translations

I tested two independent changes to the ARM64 CPU in the [lab source](Tabphone-lab-source.zip). The first increases the instruction translation cache from 512 to 2,048 pages. It borrows 49,280 bytes per CPU from temporary instruction storage. A bitmap tracks which sets to visit during a flush. The second changes how updates to code on one CPU reach other CPUs. The visitor package still uses the standard emulator.

On ARM64 Chromium 160.0.8195.19 the [JIT page test](Tabphone-pages-jit.json) improved by 63.18% on a cycle through 1,024 pages. Its 128-page and 3,072-page cases changed by +2.07% and −1.15%. For the same three sizes the [interpreter-only test](Tabphone-pages-decoded.json) changed by −0.94%, +30.37% and +0.33%, in ascending page order. Only the middle case crosses the difference in cache capacity. Each program made 786,432 indirect calls. The sums matched native Linux ARM64 and the instruction counts matched across both Wasm builds. [General CPU tests](Tabphone-xlate-general.json) ranged from −1.70% to +0.97% and the [moving-window suite](Tabphone-xlate-window.json) ranged from −4.82% to −0.71%. Percentages use the median of six alternating pairs following two warmup pairs.

All 55 build steps passed with 241 of 251 tests passing and ten skipped. Six Wasm configurations each passed 185 checks and skipped one. New tests cover both ways of the first and last sets, page zero, range and full flushes, physical aliases, changed instructions and mappings that lose execute permission.

Two full static browser sessions ran sequentially at the normal guest clock, a 65,536-instruction threshold, 60 Hz and eight CPUs, using fresh overlays. They reached Clock, Settings, Control Center and Home after dragging. The page test was run first. The Mac was discharging when checked during the reference run. Power and system load were not controlled.

| Engine | Full Home | First Clock | First Settings | Clock reopen | Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Reference](Tabphone-xlate-reference.json) | 162.26 s | 6.22 s | 8.48 s | 1.63 s | 1.71 s | 27 |
| [More translations](Tabphone-xlate.json) | 149.58 s | 10.19 s | 10.66 s | 2.15 s | 2.13 s | 16 |

Reopens and Home swipes are medians of four and seven actions respectively. The reference reported a chronod abort and two wallpaper processes terminated by signal 9. The modified run reported one Stocks widget and three wallpaper processes terminated by signal 9. The [final Home Screen](Tabphone-xlate-return.png) had wallpaper and an unavailable weather widget. The longest pause during the icon-row drag sample increased from 1.35 to 2.80 seconds. These results do not justify enabling this change for visitors.

#### What the CPU counters showed

The [earlier reference counters](Tabphone-xlate-counts-reference.json) and [new counters](Tabphone-xlate-counts.json) cover only complete sample intervals on all eight virtual CPUs. The [reference session](Tabphone-sliding-reference-profile.json) and [modified session](Tabphone-xlate-profile.json) ran at different times with instrumentation. Both reached Home and finished the interaction test. These are counts per million retired guest instructions, including other active services.

| Interval | Instruction page walks, original → modified | Rechecked blocks, original → modified | Decodes, original → modified |
| --- | ---: | ---: | ---: |
| Before the first unlock swipe | 883 → 467 | 5,343 → 2,900 | 1,816 → 1,748 |
| First Clock | 712 → 285 | 3,765 → 1,487 | 1,786 → 1,310 |
| Four reopens | 761 → 633 | 3,980 → 3,240 | 1,553 → 2,337 |
| Five swipes from Stopwatch | 998 → 797 | 5,150 → 4,195 | 2,078 → 2,914 |
| Continuous drag | 1,183 → 769 | 6,018 → 3,982 | 2,625 → 3,183 |

The CPU spent fewer lookups walking page tables, but the code mix changed too. During the return swipes, compiled code accounted for 74.2% of guest instructions in the reference and 63.1% in the modified run. The modified run decoded more blocks per million instructions during the repeated actions.

### Sharing code changes across CPUs

The original emulator updates a shared sequence number after an ARM64 instruction cache invalidation. An observing CPU retires every instruction translation when the number changes. The new experiment uses eight records in the existing padding around that counter. It records the affected page and checks every physical alias. A reader falls back to full invalidation if it cannot account for every update. The generated JIT code still polls the original sequence word.

In the first prototype another CPU could see the new sequence before its page record became visible. The revised writer reserves a ticket, stores the record, then advances the public sequence. A delayed writer cannot move the public value backwards. A skipped ticket still forces a full check. The implementation uses page numbers only inside the emulator. Tests include two interleaved writers, delayed publication, tagged alias addresses, unknown pages, overflow and concurrent changes during execution. The focused run passed 15 native checks with three skipped and 16 checks in each of six Wasm modes with one skip per mode. The full emulator suite has not been run on this second experiment. All 189 JavaScript checks passed.

The [reference and first prototype](Tabphone-broadcast-initial.json) and [revised prototype](Tabphone-broadcast-ordered.json) each ran for 45 seconds. All three connected the display and passed all 18 guest graphics checks on WebGPU. The table counts complete intervals between five and 35 seconds after all eight CPUs first reported. It covers the actual startup workload at normal time. It ends before unlock.

| CPU | First display frame | Full invalidations per million instructions | Rechecked blocks per million instructions | Aggregate guest MIPS |
| --- | ---: | ---: | ---: | ---: |
| Reference | 18.17 s | 108.25 | 5,136 | 1,441 |
| First prototype | 16.44 s | 145.20 | 5,266 | 1,401 |
| Publish page first | 16.25 s | 3.99 | 4,839 | 1,470 |

With the revised ordering, 174,961 of 25,706,092 observed sequence changes required a full invalidation. Of these, 77,820 had a gap larger than eight updates and 97,141 could not verify every stamp. The rate of full invalidations fell about 96% relative to the reference, while overall instruction throughput increased about 2% in this single sample. These short tests on battery power establish neither a reliable speedup nor successful interaction.

A clean extraction of the source archive reproduced the ordinary visitor site, both uninstrumented experimental sites, the reference site and the current counter builds with their prepared kernels and dependencies. The diagnostic workers gained six additional counter fields after the page comparison. The visitor downloads are unchanged.

#### Full test with instruction counters off

The [eight-worker browser run](Tabphone-broadcast.json) reached [Home with wallpaper](Tabphone-broadcast-home.png) in 125.04 s. The wallpaper process received signal 9 once during startup. The run completed without an automatic restart, opened Clock in 6.14 s and Settings in 8.55 s and displayed Control Center. The median of four Clock reopens was 1.75 s, including one at 2.11 s. Seven swipes back to Home took a median of 1.86 s. The busiest five seconds after tapping Clock averaged 13.4 canvas updates per second.

Only 19 of 24 canvas updates during the eight-second drag window changed the sampled region. The longest pause was 1.69 s. The [original grid](Tabphone-broadcast-return.png) and wallpaper were visible at the end. Although the change sharply reduced full invalidations in a separate CPU profile, this run gives no reason to switch the visitor site to that CPU build.

The [motion counters](Tabphone-broadcast-motion.json) cover 18 complete intervals between successive visible changes. In the longest one, 1,691 ms passed with 53 relay packets, one completed Metal submission and 48.51 ms recorded for the command. Waiting for validation, submission and mapping represented 26.98 ms of that amount. This counter spans all Metal clients and advances when commands finish. It cannot identify what occupied the guest for the rest of the pause.

The full emulator suite completed all 55 build steps, reporting 244 of 254 tests passed and ten skipped. The six WebAssembly test configurations each had 188 passes, one skip and zero failures.

### Combining Metal completion messages

The [experimental relay](Tabphone-lab-source.zip) can place all the records in one queue transaction, update the completed sequence if appropriate and notify one waiting client. The original implementation sends separate requests to inspect the queue, store the records, advance the producer and wake clients. Data still goes to the same guest queue, and the same WebGPU programs run. A comparison of 896 queue cases matched the original bytes, including short padding, records crossing a lap and events released before a command completes. An additional set of checks covered rejected writes and the original path for long batches.

The [two paired Chromium checks](Tabphone-completion-probes.json) alternated the order of the original and modified guest relays. Each of four fresh sessions completed 29 submissions with the same 18 distinct QuartzCore readbacks. In each pair the relay handled 419 packets instead of 504, a reduction of 16.9%. The first pair took 1.94 s and 1.69 s respectively for the guest graphics check. The second took 1.64 s with the new relay and 1.72 s with the original. These short tests end before the iOS display appears. They measure neither app launch time nor animation speed.

In a [full-resolution trial](Tabphone-combined-incomplete.json) the reference ARM64 engine and experimental relay reached Home with wallpaper in 127.13 s after the wallpaper process stopped once. Clock opened in 6.35 s and Settings took 8.97 s. The test also visited Control Center. On the final return from Settings, the 14 input writes completed in 184 ms. Twelve updates followed, and [Settings remained visible](Tabphone-combined-stalled.png). The 90-second check timed out, so there is no drag measurement for this run. The browser reported 1,758 combined transactions, including 1,715 wake notifications. The last sample showed no pending commands. That does not establish whether the guest accepted the swipe. A kernel build ran during part of the wait after the missed swipe.

### Checking the device worker more often

The [devices kernel](Tabphone-lab-source.zip) shortens the interval for returning to browser callbacks on the CPU that handles devices from 20 ms to 2 ms. The seven other virtual CPUs, ARM64 instruction slices and guest clocks are unchanged. This check occurs when the kernel handles an interrupt. A pending callback can wait longer.

The [full-resolution test](Tabphone-devices.json) used the combined relay and reached [Home with wallpaper](Tabphone-devices-home.png) in 202.93 s. Two wallpaper processes had stopped with signal 9. Clock opened in 9.81 s and Settings took 10.26 s. Median Clock reopen time was 2.37 s and the median swipe to Home took 2.01 s. The browser combined 2,577 completion transactions and included a wake notification in 2,508 of them.

The [drag measurement](Tabphone-devices-motion.json) found 20 visible changes in 21 canvas updates over eight seconds. During the longest pause, 2.30 s, the relay processed 40 packets. One Metal submission completed, accounting for 44.86 ms on the command timer. The [Home grid and wallpaper](Tabphone-devices-return.png) were visible at the end. This run gives no reason to switch the visitor site to the shorter interval.

### Rendering Mercury wallpaper on the smaller display

The second display setting keeps the 390 × 844 point layout and reduces the number of pixels by 56%, from 1170 × 2532 to 780 × 1688. A cold boot at this size requested a previously unsupported pair of Celosia programs in the Mercury wallpaper extension. After I added the two stages, the next cold boot reached the pipeline descriptor and stopped at its request for two samples per pixel. The browser had already executed the QuartzCore glass shader.

The lab now reads the two shader programs from the guest, checks their identities and translates the specialized instructions to WebGPU. The two-sample antialiasing request is independent of the display scale. The translator uses four physical samples for the color and depth targets, preserves the guest heap sizes and charges the browser allocation for the additional samples. This can change edge coverage and doubles the storage for these two attachments.

The [Chromium WebGPU checks](Tabphone-mercury-probe.json) exercised all four combinations of shader options at one, two and four requested samples. All 80 draws passed. Changing the opacity reduced alpha from 255 to 128, changing the source affected color and moving the triangle offscreen cleared the test pixel. Depth occlusion also cleared the pixel. Two-sample results matched the four-sample controls at the sampled positions. These tests use controlled geometry and textures. They do not compare a full screenshot with Apple hardware.

During the [next cold boot](Tabphone-mercury-boot.json) Chromium logged seven translations of the Celosia pair, 19 distinct QuartzCore glass programs and 804 completed Metal submissions by the final sample at 292 s. No GPU rejection was logged. The [Home layout](Tabphone-mercury-partial.png) had a black background and many missing icons. The log showed 90 process exits with signal 9, including 37 for CollectionsPoster, 23 for Mercury and 12 for Photos. The cause of the exits is unknown. A successful translation alone does not establish that the wallpaper was drawn.

At 270.7 s the screen checker mistook the blank Calendar widget and both ends of the dock for the date and Lock Screen controls. It swiped again. I stopped the run before the final disk integrity check. This session provides no usable Home, launch or drag timing. The checker now rules out the Lock Screen when it sees all four dock icons. It rejects the partial grid as both Lock and complete Home at three widths. The older screenshot checks still pass.

The [lab source archive](Tabphone-lab-source.zip) reproduced the experimental compiler, browser assets and pixel results from a fresh extraction with the pinned dependencies and prepared kernels. The existing [visitor package](Tabphone-website-color.md) reproduced byte for byte. It retains the full 3× resolution, the original CPU scheduling and the original completion path.

### Twelve CPU workers at full resolution

The [twelve-worker test](Tabphone-late-12.json) used the original unkernel CPU, 262,144-instruction JIT threshold, 3.75 GiB guest and normal clock. The Mac has twelve performance cores and four efficiency cores. The full-resolution [Home Screen](Tabphone-late-12-home.png) appeared with wallpaper after 100.09 s, with no startup retry or wallpaper process termination in the log. The Weather widget said that weather was unavailable.

| Test | Home with wallpaper | First Clock | First Settings | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Eight workers](Tabphone-late-budget.json) | 108.22 s | 5.47 s | 7.92 s | 1.57 s | 1.52 s | 17 |
| [Twelve workers](Tabphone-late-12.json) | 100.09 s | 5.67 s | 8.98 s | 1.60 s | 1.42 s | 32 |

These are separate runs several hours apart, with the same threshold. They cannot establish a typical speedup. The twelve-worker run reached Control Center and reopened Settings in 1.44 s. Its busiest five seconds after tapping Clock averaged 16.2 canvas updates per second. During the [continuous drag](Tabphone-late-12-motion.json), only 32 of 34 updates changed the sampled region, averaging four visible changes per second. The longest pause lasted 1.51 s. The [Home grid and wallpaper](Tabphone-late-12-return.png) were visible after the drag. The static export and motion report reproduced byte for byte from the source archive with the prepared binaries.

#### Grouping local disk reads

A [second twelve-worker run](Tabphone-group-12.json) used the same conditions with a new disk reader. It combines independent slices of the selected disk into groups up to 4 MiB each. No guest data goes to a server. A separate Chromium worker test checked out-of-order offsets, a write to an earlier read's range, a truncated response and retry, cache eviction and the grouping limit.

The [first minute of counters](Tabphone-io-12.json) showed 28,588 browser file reads taking 14.89 s in the regular reader. The grouped version fetched 28,425 slices in 13,627 reads taking 11.43 s. These times count work inside the file reader. Other workers continue running while the reader is busy. By the same point the regular session had completed 115 Metal submissions and the grouped session had completed 74.

Full Home took 102.71 s. The first Clock and Settings launches took 5.78 s and 8.26 s. Median reopens of Clock took 1.81 s and the median swipe to Home took 1.60 s. During the [eight-second drag window](Tabphone-group-12-motion.json), 33 of 37 canvas updates changed the sampled region and the longest gap was 1.29 s. The phone [returned to Home](Tabphone-group-12-return.png). Both twelve-worker tests completed without a startup retry and preserved input file sizes and modification times. Neither sustained 30 visible changes per second or met the 90-second boot goal. The grouped reader remains a lab option.

### SpringBoard activity while dragging

A [separate twelve-worker session](Tabphone-leader-session.json) sampled active guest code and grouped it by process, thread and library. In [the motion test](Tabphone-leader-motion.json) the icon region changed 44 times over eight seconds. The longest interval between changes lasted 1.65 seconds. The sampling adds overhead, so this run is excluded from the timing comparison below.

The [thread report](Tabphone-leaders.json) counts only intervals contained entirely in the time window. The drag includes 7.85 seconds of complete intervals with 3,600 user-mode samples across the workers. Of those, 749 were on SpringBoard's main thread. The decoded ARM64 interpreter accounted for 546 of the 749 samples. The Objective-C runtime and messaging together accounted for 215 main-thread samples. All 79 UIKit samples on this thread were in the interpreter.

In 183 of the 546 decoded samples, an earlier sample had observed compiled execution at the same shared library file and offset. In 48 of those cases only other processes had previously been observed executing compiled code there. In 63 cases the same process had previously been observed doing so on the same virtual CPU. This is a reason to test whether a compilation hint can help. The sampler cannot identify a specific cache eviction or tell whether the CPU was blocked between samples.

### Testing compilation hints across virtual CPUs

The experimental engine keeps a 256 KiB table in the browser VM. A successful compilation records a tag derived from the instruction address and the translated page. On a match, a new decode can start with one quarter of the usual countdown to compilation. The hint cannot supply instructions, CPU state or executable code. Every CPU retains its own validation of the current instructions. A collision or page reuse can only change the compilation decision.

I built a matched unmodified CPU and the experimental CPU at a 262,144-instruction threshold. Both use the same Linux build, full-resolution display, normal guest clock, twelve workers and 60 Hz display request. All 55 CPU build steps succeeded, with 239 tests passing and 12 skipped. Each of six WASM test configurations passed 185 cases with one skip. The new cases include changing instructions at the same address. All 196 project tests passed.

The [startup record](Tabphone-heat-starts.json) includes five launches across three sessions. In the first session the new CPU never offered a display on either launch. The Metal message counts stayed at 503 and 501 respectively, with no presentations. The control's first launch also stalled, at 502 messages. Its automatic retry connected. A fresh session with the modified CPU connected on its first launch, then lost one wallpaper process to signal 9. Both completed sessions showed the wallpaper on Home. These observations cannot isolate the cause of the stalls.

| Completed session | Home with wallpaper | First Clock | First Settings | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Control](Tabphone-heat-control.json), including retry | 151.52 s | 5.82 s | 10.85 s | 1.51 s | 1.56 s | 36 |
| [Compilation hints](Tabphone-heat.json), fresh session | 150.68 s | 7.32 s | 8.97 s | 2.13 s | 1.94 s | 34 |

The [control](Tabphone-heat-control-home.png) spent 46.96 s between its two boot events. The [experimental run](Tabphone-heat-home.png) starts at a new click after the earlier failed session. The table measures elapsed time from each session's Start click. It gives no evidence that the new CPU boots faster. The worker and page clocks differed by up to 0.21 ms in the control, so its timeline omits cross-clock transit times.

At the closest sample to 92 seconds in each successful VM, the [compiler counters](Tabphone-heat-compiler.json) recorded 29,861 requests with hints versus 18,461 without. Reuse rose from 1,551 to 2,706 requests, leaving 27,155 versus 16,910 module constructions. A request can reuse a byte-identical WebAssembly module. Counts are cumulative and the two guests had completed different amounts of work. More compilations did not translate into better interactivity.

During the drag, [the control](Tabphone-heat-control-motion.json) averaged 4.50 visible changes per second with a longest gap of 1.44 s. [The modified CPU](Tabphone-heat-motion.json) averaged 4.25 with a longest gap of 1.52 s. Both reached Clock, Stopwatch, Settings and [Control Center](Tabphone-heat-panel.png), then returned to Home with the [control](Tabphone-heat-control-return.png) and [experimental CPU](Tabphone-heat-return.png). Weather was unavailable on both. Both completed sessions preserved the sizes and modification times of the input disks.

The [lab source archive](Tabphone-lab-source.zip) contains the opt-in experiment. With the prepared kernels, a fresh extraction reproduced the two static exports, the thread report and the unchanged [visitor site](Tabphone-website-color.md) byte for byte. The visitor site retains the standard emulator.

### Timing the display and physical touches

I tested the original ARM64 engine with 12 workers, the 262,144-instruction threshold, foreground scheduling, timestamped contacts and the normal guest clock. All trials used the same full-resolution WebGPU display. The requested refresh rate sets Carryseed's display timing and Core Animation heartbeat. It does not measure the number of pictures actually shown.

The [60 Hz static site trial](Tabphone-fg12-60.json) reached [Home](Tabphone-fg12-60-home.png) in 108.16 s. Clock opened in 5.79 s and Settings in 8.24 s. The median Clock reopen took 1.54 s. Seven swipes returned Home with a median of 1.84 s. The [drag](Tabphone-fg12-60-motion.json) had 40 visible changes in eight seconds and a longest gap of 1.50 s. Four seconds after release, the [grid was still shifted to the right](Tabphone-fg12-60-return.png). The wallpaper was visible, but a check for its colors at specific positions failed. The log also reported a breakpoint in PerfPowerServices.

At [30 Hz](Tabphone-fg12-30-incomplete.json), [Home with wallpaper](Tabphone-fg12-30-home.png) took 185.41 s. The log showed a chronod breakpoint and five wallpaper process terminations. Clock opened in 10.35 s, with a median reopen of 2.80 s. Settings took 16.91 s to open. After Settings reopened, all 14 writes for the last Home swipe finished within 107.1 ms. The next update took 1.26 s. None of the following 20 updates matched Home, and the screen [remained in Settings](Tabphone-fg12-30-missed.png) at the 90 s timeout. The drag and final input-file check did not run.

#### Sending moves when pictures arrive

The [lab source](Tabphone-lab-source.zip) adds an experimental physical touch policy. Each guest frame releases the latest pending real touch point. The policy also sends points at sharp turns, after sufficient travel, on contact edges and on an 80 ms timer. It retains original touch times. The benchmark alternates ordinary and experimental delivery within each boot. It uses four nine-second drags per mode, each with five left and right cycles. Change rates compare the icon rows over the middle eight seconds of each drag. Toolbar gestures and launches retain their earlier input policy.

The [first comparison at 60 Hz](Tabphone-feedback-60.json) took 154.78 s to [reach Home](Tabphone-feedback-60-home.png). Three wallpaper processes received signal 9. I observed another process using roughly four CPU cores during this run. Clock and Settings opened in 8.54 and 8.22 s. The test also showed [Control Center](Tabphone-feedback-60-panel.png). Both modes returned to [Home with wallpaper](Tabphone-feedback-60-return.png) after each drag. In the [motion measurements](Tabphone-feedback-60-motion.json), reducing the number of move writes from 59.75 to 14.56 per second increased canvas updates from 4.97 to 5.91 per second. Visible changes fell from 4.59 to 3.97 per second.

The first version of a separate displacement check skipped Metal frames that omitted padding after the final row. I excluded its position estimates. The older change count always used the supplied row stride. The corrected probe tracks the right column against its appearance at Home, skipping ambiguous matches. In Chromium it measured 7.2% rightward displacement on the shifted screenshot above, found zero displacement on a separate centered grid and rejected a Stopwatch screen. Additional tests cover alternating row strides, exact end-of-buffer limits, both color orders and motion in both directions.

#### Measuring how far the icons moved

The [120 Hz session](Tabphone-feedback-120.json) and [60 Hz repeat](Tabphone-feedback-repeat.json) used the corrected probe. The display rate is a request to the guest. The canvas only receives real guest pictures. Each row represents four drags in the same session as the other row at that display rate.

| Display request | Move delivery | First visible shift, median | Observed round trips out of 20 | Visible changes per second | Longest pause |
| --- | --- | ---: | ---: | ---: | ---: |
| [120 Hz](Tabphone-feedback-120-motion.json) | Regular | 303 ms | 14 | 4.22 | 1.59 s |
| 120 Hz | On display updates | 653 ms | 12 | 3.56 | 1.90 s |
| [60 Hz](Tabphone-feedback-repeat-motion.json) | Regular | 458 ms | 14 | 5.75 | 1.48 s |
| 60 Hz | On display updates | 535 ms | 9 | 3.53 | 1.38 s |

First shift runs from physical pointer press to a submitted picture with the icon column at least 2.4% of the screen width to the left of Home. A round trip requires a measured shift of at least 30% and a return within 8% or farther right during the same contact. Each stroke went up to 61% left of its initial position. The probe found unambiguous matches in 358 of 390 pictures during contacts at 120 Hz and 378 of 421 at 60 Hz. A missed match can hide movement. The screen also moved after release. For example, on one regular 120 Hz drag, the column was still shifted right by at least 2.4% on a picture 2.38 s after release. This measure includes settling animation. It cannot say exactly when the guest processed the release.

| Session | Home with wallpaper | First Clock | First Settings | Median Clock reopen | Median Home swipe |
| --- | ---: | ---: | ---: | ---: | ---: |
| [120 Hz](Tabphone-feedback-120-home.png) | 120.39 s | 5.77 s | 8.12 s | 1.48 s | 1.56 s |
| [60 Hz repeat](Tabphone-feedback-repeat-home.png) | 99.84 s | 5.67 s | 8.29 s | 1.68 s | 1.58 s |

Both sessions reached Control Center at [120 Hz](Tabphone-feedback-120-panel.png) and [60 Hz](Tabphone-feedback-repeat-panel.png). The terminal pictures show the original grid and wallpaper at [120 Hz](Tabphone-feedback-120-return.png) and [60 Hz](Tabphone-feedback-repeat-return.png). Weather was unavailable. The 120 Hz boot lost a wallpaper process. After the launch tests, both logs reported signal 9 for Settings and a background update service during the drags. Settings was not reopened after that, so these runs cannot establish app retention. Both input disks retained their sizes and modification times.

Ordinary delivery produced more visible changes in all three within-session comparisons. Neither a higher display request nor fewer move writes closed the gap to 30 visible changes per second. These individual starts do not establish which refresh setting boots faster. The [visitor package](Tabphone-website-color.md) retains its original settings. All 200 project tests passed. A fresh extraction of the [lab source](Tabphone-lab-source.zip) with the prepared binaries reproduced the static 30, 60 and 120 Hz exports, the four completed motion reports and the visitor package's site files byte for byte.

### Recognizing instruction pairs during ARM64 decoding

The experimental CPU marks a comparison immediately followed by a conditional side exit, or a constant or address calculation followed by an in-place 64-bit addition or subtraction. The interpreter can handle each marked pair in one dispatch. Both instruction slots remain available to the ARM64 JIT. The [lab source](Tabphone-lab-source.zip) includes the patch, tests and a matching unmodified CPU build procedure. The visitor website still uses its original CPU.

The two kernels use the same pinned revision, toolchain and 262,144-instruction compilation threshold. The rebuilt control matched the earlier unmodified kernel byte for byte. All 55 build steps succeeded, with 241 tests passing and ten skipped. Each of six WebAssembly test configurations reported 185 passes and one skip. The new cases check all 16 condition encodings at both operand widths, signed overflow, budget boundaries and nearby instructions that must retain their writes. All 200 project tests passed.

#### Isolated browser measurements

Chromium ran two warm-up pairs and six measured pairs for each program, alternating the execution order within each run. I then repeated each test with the two CPUs listed in reverse order. The table shows the median of twelve paired throughput changes, always relative to the control. Instruction counts and output checksums matched across CPUs and JIT settings. With the guest JIT enabled, the number of compiled modules and their aggregate sizes also matched within every pair.

The raw results include the interpreter runs with the [control first](Tabphone-fold-decoded.json) and [experiment first](Tabphone-fold-decoded-reverse.json), and the corresponding JIT runs with the [control first](Tabphone-fold-jit.json) and [experiment first](Tabphone-fold-jit-reverse.json).

| Guest program | [Interpreter](Tabphone-fold-decoded-summary.json) | [Guest JIT enabled](Tabphone-fold-jit-summary.json) |
| --- | ---: | ---: |
| Standard benchmark | +3.14% | +0.37% |
| Memory | +4.59% | +0.67% |
| Fibonacci | +2.13% | +0.29% |
| Floating point | +0.31% | −0.08% |
| SHA | +2.23% | +0.09% |
| Interpreter workload | +2.25% | −0.03% |
| Stack saves and restores | +4.94% | −0.34% |
| Loop designed for these pairs | +24.86% | +1.74% |

The last program repeats three comparisons and a constant calculation on every loop iteration. It is a stress test of the change. The seven existing workloads provide a better illustration of the range of results. These memory64 harness measurements do not predict the response time of the full browser guest.

#### Full iOS sessions

I tested the experimental CPU first, then the control. Only the system kernel differed between the two static sites. Both used the full-resolution screen, 12 CPU workers, the normal guest clock, foreground scheduling, 60 Hz display requests, timestamped contacts and the same WebGPU implementation. The sites reproduced byte for byte from the extracted source with the prepared binaries.

| Session | Full Home | First Clock | First Settings | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Experimental CPU](Tabphone-fold.json) | 104.21 s | 5.80 s | 8.38 s | 1.59 s | 1.57 s | 30 |
| [Unmodified CPU](Tabphone-fold-control.json) | 129.71 s | 7.87 s | 8.49 s | 1.64 s | 1.93 s | 30 |

Both sessions passed the guest QuartzCore glass check. The experimental session showed [Home](Tabphone-fold-home.png), [Control Center](Tabphone-fold-panel.png) and [Home after the drag](Tabphone-fold-return.png). The control reached [Home](Tabphone-fold-control-home.png), [Control Center](Tabphone-fold-control-panel.png) and [Home after the drag](Tabphone-fold-control-return.png). Weather showed “Unavailable” in both. The input images retained their sizes and modification times.

Two CollectionsPoster processes ended with signal 9 during the control boot. Neither termination appeared during the experimental boot. A single session per build with different startup behavior provides no reliable estimate of a boot or cold launch speedup.

The table reports screen recognition times for four Clock reopens and seven returns to Home. The separate frame timestamps for five swipes from Stopwatch give a median of 1.42 s until the first matching Home picture was submitted on the experimental CPU and 1.41 s on the control. Neither reached the half-second target.

During a real pointer drag, both sessions averaged 3.75 visible changes per second in the icon region. The [experimental run](Tabphone-fold-motion.json) had 37 canvas submissions and a longest gap between changes of 1.49 s. The [control](Tabphone-fold-control-motion.json) had 45 submissions and a longest gap of 1.67 s. One Metal submission completed in each of those two gaps, accounting for about 35 ms of recorded command work in each case. Once pictures reached the page, the 95th percentile time to canvas submission was under 1 ms in both sessions. These counters do not identify what held up the next guest frame. The interpreter improved on isolated workloads, with no demonstrated improvement in continuous motion.

#### Sixteen CPU workers

The lab now accepts the maximum of 16 CPU workers supported by the pinned SMP kernel. This host has 12 performance cores and four efficiency cores. I ran both CPU builds again with 16 workers and otherwise unchanged settings. The browser verified the CPU count. Within each build only the launcher and the kernel worker script changed compared with 12 workers.

| Session | Full Home | First Clock | First Settings | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Experimental CPU](Tabphone-fold16.json) | 96.25 s | 5.66 s | 8.16 s | 1.61 s | 1.53 s | 24 |
| [Unmodified CPU](Tabphone-fold16-control.json) | 113.83 s | 10.62 s | 8.30 s | 1.55 s | 1.71 s | 29 |

The experimental CPU reached [Home](Tabphone-fold16-home.png), displayed [Control Center](Tabphone-fold16-panel.png) and returned to [Home after the drag](Tabphone-fold16-return.png). The control reached [Home](Tabphone-fold16-control-home.png) after one CollectionsPoster process ended with signal 9. It displayed [Control Center](Tabphone-fold16-control-panel.png) and [Home after the drag](Tabphone-fold16-control-return.png). Both sessions passed the guest QuartzCore glass check. Weather was unavailable on both Home Screens. I verified the sizes and modification times of the input images were unchanged.

For five swipes from Stopwatch, the median time to the first submitted Home frame was 1.36 s in both builds. The [experimental drag](Tabphone-fold16-motion.json) averaged 3.00 visible changes per second with a 1.47 s maximum pause. The [control drag](Tabphone-fold16-control-motion.json) averaged 3.63 with a 1.68 s maximum pause. The busiest five seconds after tapping Clock averaged 16.8 and 15.0 canvas updates per second respectively. These peaks can include repeated pictures.

The shortest boot was 6.25 seconds over the 90-second target. Increasing CPU workers did not improve continuous motion in either trial. Both CPU options and the larger worker count remain lab settings. The [visitor site](Tabphone-website-color.md) is unchanged.

### RenderBox in the icon service

The browser already translates selected QuartzCore Liquid Glass programs. Carryseed separately requests software rendering for RenderBox. Earlier sampling counted 407 RenderBox samples in the first Clock launch, all in the icon service. The same profile found no comparable RenderBox workload during continuous dragging. This makes the icon service a candidate for reducing first launches. It gives little reason to expect faster swipes.

The [lab source](Tabphone-lab-source.zip) now includes two opt-in configurations. One allows RenderBox to choose the GPU system-wide. The other changes only the environment of iconservicesagent. Both keep the guest on WebAssembly and use the local WebGPU device. The guest supplies its own shader library, geometry, masks, constants, images and samplers. The compiler checks the program identity and specialization before translating a known program. Unknown programs still fail the run.

The [Chromium comparison results](Tabphone-renderbox-checks.json) cover 21 pipeline configurations and 28 cases of 1,024 pixels each. The tests cover signed Bézier path coverage, even-odd and nonzero winding, depth, simultaneous color blending and mask clearing, distance transforms, blur, stretched textures and color matrices. The maximum difference was one 8-bit channel step in a multiply test. The browser rejected all 168 deliberately changed descriptors. These are isolated comparisons with calculated expectations. They do not measure app speed or establish general Metal compatibility.

The system-wide run found a sampler setting that requests averaging between mip levels. The lab accepts it only when mip selection is disabled and minification and magnification use the same filter. An earlier run reported an allocation failure in RenderBox. The subsequent icon-service runs no longer reported that failure. Some twelve-worker launches stalled before a display was available, even after the one permitted retry. Those failures occurred before the new shaders could be evaluated.

In the [last eight-worker trial](Tabphone-renderbox-boot.json), the first display poll with a frame was at 17.18 seconds. The stock CPU ran at normal clock speed with a JIT threshold of 65,536. The guest enabled the GPU for iconservicesagent. Of 31 distinct requests in the selected shader families, 21 matched a tested selector and first attachment format. That count measures overlap with the tests. It cannot certify that each program ran successfully in the guest.

The harness stopped on a linked custom effect before it could verify Home. The log also showed unsupported solid primitives, gradients and image variants including depth output. An alpha effect was rejected outside the trace filter. The diagnostic wait after the error is excluded from any speed comparison. There are no new launch or gesture timings from this path.

The 200 regression tests passed. Rebuilding the static site from the extracted source with the prepared binaries reproduced all 14 files in the [visitor package](Tabphone-website-color.md) byte for byte. Neither visitor download enables the RenderBox experiment. The source archive includes the lab compiler and tests, without a guest disk or Apple shader library.

#### Linked icon effects and additional RenderBox draws

The [updated lab source](Tabphone-lab-source.zip) reads the guest's RenderBox and IconRendering libraries. The compiler now links two guest functions before generating WGSL. One clamps image edges. The other computes a highlight mask from a distance field and normals. These effects are separate from QuartzCore's glass programs. The lab also handles additional paths, mask resets when resolving into the third color attachment, gradients, images, depth output and color conversions.

The [hardware WebGPU check](Tabphone-primitive-checks.json) covered 49 pipeline configurations, 62 comparisons of 1,024 pixels and 414 deliberate rejections. The largest error was one 8-bit channel step. The tests include four-byte gradient alignment and cache invalidation when a linked library changes. The new cubic sampler uses a 4 × 4 polynomial filter with format-dependent clamping. Two synthetic step tests passed. Rounding can differ from Apple's hardware.

The [eight-worker diagnostic boot](Tabphone-primitive-boot.json) translated both linked programs. Of 49 distinct requests in that boot, 46 matched tested selectors, first formats and link metadata. The first rejection was `plane__vertex + spill_fragment`. Two spill configurations require combined color output to slots 0 and 2. A new image variant also lacked a translation. The run failed before Home. It ran alongside verification tasks and supplies no performance claim. The 200 regression tests passed and the visitor export remained byte-identical.

#### Hardware rendering in the icon service through app launch

The [lab build](Tabphone-lab-source.zip) now boots to the full Home Screen with RenderBox enabled for the icon service. Other processes keep Carryseed's regular RenderBox setting. The separate QuartzCore glass path remains active. I used the same local disk images with a new overlay in each browser session. All guest execution and graphics ran locally in Chromium using WebAssembly and WebGPU.

The extra translations cover temporary layers, multiple framebuffer inputs, rounded coverage, gradients, blur, color transfer and path winding. The bridge reads each requested framebuffer region separately before writing a draw's results. It checks every copy against the existing limit. One path has no fragment shader and writes only depth and stencil. The lab accepts it only with the verified configuration and color writes disabled. The Clock launch also required a tinted alpha mask with clamped sample coordinates.

The [hardware checks](Tabphone-spill-checks.json) exercised 82 pipeline configurations in 98 pixel tests with 1,024 pixels each. The largest error was one 8-bit channel step. The browser rejected 738 deliberately altered descriptors. The [diagnostic boot](Tabphone-spill-boot.json) saw 81 distinct configurations through Home and one additional configuration during Clock launch. All 82 matched the tested shader names, stage constants, links, pipeline state and color attachment settings. This measures coverage of the trace. The pixel tests use synthetic inputs and do not establish that every app or GPU operation works.

The diagnostic run completed the full interaction test with no reported pipeline or buffer rejection. Full Home took 105.07 seconds. The performance comparison below omits the diagnostic run. Both timing sessions used the same 16-worker ARM64 engine, normal guest clock, 262,144-instruction JIT threshold, 60 Hz display request and 1170 × 2532 screen. The only files that differ between the two tested sites are the system guest kernel, shader translator and worker script.

| Shader tracing off | Home with wallpaper | First Clock | First Settings | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [WebGPU for icons](Tabphone-icon16.json) | 129.09 s | 5.74 s | 8.79 s | 1.80 s | 1.74 s | 27 |
| [Regular icon rendering](Tabphone-icon16-control.json) | 124.36 s | 6.31 s | 9.23 s | 1.70 s | 1.61 s | 46 |

The icon-service experiment reached [Home](Tabphone-icon16-home.png), [Control Center](Tabphone-icon16-panel.png) and [Home after the drag](Tabphone-icon16-return.png). Two CollectionsPoster processes ended with signal 9. The icon grid appeared on black before the wallpaper recovered. The control reached [Home](Tabphone-icon16-control-home.png), [Control Center](Tabphone-icon16-control-panel.png) and [Home after the drag](Tabphone-icon16-control-return.png) without a recorded wallpaper exit. No startup retry occurred in either session. Both passed the live glass check and preserved the input file sizes and modification times. Weather was unavailable on both.

Clock and Settings first opened 0.57 and 0.44 seconds sooner with the experimental build. Both first launches were faster still in the [earlier run of the same control](Tabphone-fold16.json). The experimental build also took longer to reopen Clock and to return to Home. One sequential pair with different wallpaper behavior does not establish a performance gain. Regular icon rendering remains the default.

For five swipes from Stopwatch, the median time until the next display update was 149 ms in the experimental build and 139 ms in the control. The first submitted picture matching Home took 1.39 and 1.45 seconds respectively. The table instead gives the time to screen recognition for all seven returns. During the continuous drag the [experimental build](Tabphone-icon16-motion.json) averaged 3.38 visible changes per second with a 1.77-second maximum gap. The [control](Tabphone-icon16-control-motion.json) averaged 5.75 with a 1.44-second maximum gap. Each longest gap included one Metal submission, with 28 and 32 ms of recorded command work respectively. Once frames reached the page, the 95th percentile time to canvas submission was under 1 ms in both runs. These measurements leave most of the delay unexplained. A useful next test would measure SpringBoard's main thread and how long it waits for other services between frames.

All 200 regression tests passed. Rebuilding the traced and untraced sites from the extracted [lab source](Tabphone-lab-source.zip) with the prepared binaries reproduced the tested files and the 82-configuration coverage report. The regular visitor export remained byte-identical. On this prepared Mac, [Open Tabphone Icon Lab.command](Open%20Tabphone%20Icon%20Lab.command) starts the experimental build in Chrome without shader tracing. Select your two local Carryseed disks, click Start and wait for the Lock Screen before clicking Swipe up. The lab needs a compatible WebGPU device. No system images or shader libraries are included in the archive.

### What SpringBoard does between pictures

I traced Linux context switches and counted guest ARM64 instructions during a [16-worker browser session](Tabphone-schedule.json). It used Carryseed 0.3.1, the experimental CPU with paired comparisons, ordinary touch delivery and the normal clock. The diagnostic build reached Home with wallpaper in 122.65 s. Clock opened in 5.91 s and Settings in 9.77 s. One CollectionsPoster process ended with signal 9. The session passed the QuartzCore glass check, showed [Control Center over Settings](Tabphone-schedule-panel.png) and returned to [Home after the drag](Tabphone-schedule-return.png). Weather was unavailable. Profiling adds overhead, so this run is excluded from speed comparisons.

The [scheduler report](Tabphone-scheduling.json) describes SpringBoard's main thread from the first input write through the matching frame in the browser worker. It tracked five process leaders over 93,383 events without a missing record or an invalid transition. The report corrected 1,832 short clock reversals across the five leaders, totaling 5.89 ms. The largest adjustment was 0.06 ms.

| Interval | Wall time | Scheduled | Runnable, waiting for CPU | Asleep | Complete slices | ARM64 instructions in those slices | Million instructions per scheduled second |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| First Clock | 5.861 s | 2.902 s | 21 ms | 2.938 s | 2.902 s | 571 M | 197 |
| Four reopens | 6.764 s | 6.237 s | 22 ms | 0.505 s | 6.236 s | 1,060 M | 170 |
| Five swipes from Stopwatch | 7.809 s | 7.534 s | 59 ms | 0.216 s | 7.450 s | 1,303 M | 175 |
| Continuous drag | 8.000 s | 7.918 s | 6 ms | 0.077 s | 7.781 s | 1,006 M | 129 |

Scheduled time includes emulation, guest kernel work, WebAssembly compilation and any host delay while the worker holds that virtual CPU. The instruction counts come from subtracting counters between switch-in and switch-out on the same virtual CPU. Each count excludes intervals clipped by a measurement boundary. For example, up to 40.3 million additional instructions could fall inside the drag. The [movement test](Tabphone-schedule-motion.json) detected 24 changed pictures in eight seconds.

The longest gap between changed pictures on the worker lasted 2.031 s. SpringBoard was scheduled for 2.010 s, asleep for 20 ms and waiting for a CPU for 0.37 ms. Adding a virtual CPU could recover little of this interval through shorter queueing. Holding the amount of work constant, the five swipes would need at least 521 million instructions per second on one thread to average half a second each, even allowing zero wait time. That is about three times the observed throughput. Reducing the work per swipe would lower that requirement.

The [thread samples](Tabphone-schedule-leaders.json) place 545 of 760 SpringBoard main-thread user samples in the interpreter during dragging. All 95 UIKit and 43 QuartzCore samples on that thread were interpreted. For the swipes, 551 of 699 samples landed in the interpreter. These are counts of time samples. The scheduler records and samples cannot establish a separate cost for each ARM64 operation.

Cold launch has a second constraint. During the first Clock launch, the SpringBoard leader slept for 2.94 s. Of this, 2.93 s began in a Linux futex call. The Clock leader itself retired 749 million instructions in complete slices. Its execution overlaps with SpringBoard. The samples also show 650 user-mode observations on icon service worker threads. A futex wait alone cannot identify the service responsible or prove the icon work delayed the launch. The scheduler table covers process leaders, so an idle or unobserved leader can coexist with active workers.

### Sharing a memory lookup for ARM64 register pairs

The new lab engine recognizes consecutive pair loads or stores when decoding ARM64 code. A group can transfer up to eight register pairs with one check of the virtual-to-physical address translation. It preserves the original memory order. Page crossings, translation misses and writes to pages containing decoded code still use the per-instruction implementation. The comparison CPU already combines adjacent comparisons and branches. The new build keeps its JIT settings, compiled block layout and Linux configuration.

All 55 build steps succeeded, with 243 tests passing and ten skipped. Each of six WebAssembly test configurations reported 187 passes, one skip and zero failures. The new tests compare the register file, memory, instruction count and fault information with the reference interpreter. They cover descending and ascending offsets, changes of direction, changes of the base register, unaligned addresses and instruction budgets. All 207 project tests passed. The [lab source archive](Tabphone-lab-source.zip) contains both the scheduling and CPU experiments.

#### Isolated browser measurements

I ran each program under both engines in Chromium 160 with browser WebAssembly compilation enabled. Each table entry is the median change in throughput over twelve pairs, after warmup. The raw measurements include decoded runs with the [control first](Tabphone-stack-decoded.json) and [experiment first](Tabphone-stack-decoded-reverse.json) and guest JIT runs with the [control first](Tabphone-stack-jit.json) and [experiment first](Tabphone-stack-jit-reverse.json). Outputs and ARM64 instruction counts agreed across engines. With the guest JIT enabled, generated module counts and sizes matched as well.

| Workload | [Decoded interpreter](Tabphone-stack-decoded-summary.json) | [Guest JIT enabled](Tabphone-stack-jit-summary.json) |
| --- | ---: | ---: |
| Standard benchmark | +0.32% | −0.20% |
| Memory | −0.05% | +0.16% |
| Fibonacci | −0.07% | +0.56% |
| Floating point | −0.48% | +0.13% |
| SHA | +0.18% | +0.11% |
| Interpreter workload | −2.63% | +0.10% |
| Register saves and restores | +11.30% | +0.61% |
| Comparison loop | −1.84% | +0.12% |

The targeted save and restore loop ran 45,088,843 instructions. Its interpreter gains were 10.62% and 11.53% in the two orders. The two interpreter regressions above also appeared in both orders. With the guest JIT enabled every change was below 1% in magnitude.

#### Full iOS comparison

I ran Chromium once per build with 16 guest CPUs and a fresh overlay, starting with the new interpreter. The two runs used the full 1170 × 2532 display, normal clock, standard touch delivery, a 262,144-instruction JIT threshold and matching binary assets except for the CPU kernel. The profiler was off. The check for a completed boot required both the app grid and the wallpaper. Reopen is the median of four Clock reopens. Swipe is the median of all seven verified Home returns from the two apps.

| Session | Full Home | First Clock | First Settings | Reopen | Swipe | Icon changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Grouped pairs](Tabphone-stack-16.json) | 103.85 s | 5.89 s | 8.00 s | 1.51 s | 1.48 s | [29](Tabphone-stack-16-motion.json) | 1.78 s |
| [Previous CPU](Tabphone-stack-control-16.json) | 176.82 s | 14.45 s | 10.62 s | 2.04 s | 1.53 s | [59](Tabphone-stack-control-16-motion.json) | 1.55 s |

The new engine showed [Home](Tabphone-stack-16-home.png), [Control Center](Tabphone-stack-16-panel.png) and the [original grid after dragging](Tabphone-stack-16-return.png). The Calendar widget initially showed the wrong date, then updated. The previous engine displayed [Home](Tabphone-stack-control-16-home.png), [Control Center](Tabphone-stack-control-16-panel.png) and the [grid after dragging](Tabphone-stack-control-16-return.png). The guest executed the QuartzCore glass shader on both. Weather was unavailable on both.

The previous CPU reached the Lock Screen in 96.59 s. During the session six CollectionsPoster processes and eight widget processes received signal 9. The grid was visible with a black background before wallpaper recovered. The grouped build reached the Lock Screen in 98.24 s with no logged signal 9. These different startup conditions make the apparent boot and cold-launch gains unreliable.

For five swipes from Stopwatch the first verified Home picture was submitted after a median 1.37 s with grouped pairs and 1.42 s with the previous CPU. The first update came sooner, after 182 and 186 ms respectively. It could be from an earlier animation. Continuous visible movement averaged 3.63 and 7.38 changes per second, respectively. Neither test achieved 30 changes per second.

#### Reversing the order and restoring Clock

I repeated the cold starts in reverse order and added a checkpoint in Clock. Each run saved the live app, paused in the same tab, reconnected and tapped Stopwatch. Resume time starts at the click to restore the VM and ends when the screen checker recognizes Stopwatch. It includes the display reconnect. The subsequent warm actions use a rebuilt JIT cache. Reproduce this second test with the commands in the [lab README](Tabphone-lab-source.zip).

| Session | Full Home | First Clock | Save | Reconnect | Resume through Stopwatch |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Previous CPU](Tabphone-stack-control-resume.json) | 136.59 s | 6.24 s | 0.46 s | 0.76 s | [2.45 s](Tabphone-stack-control-resume-stopwatch.png) |
| [Grouped pairs](Tabphone-stack-resume.json) | 159.33 s | 26.44 s | 1.25 s | 1.73 s | [4.59 s](Tabphone-stack-resume-stopwatch.png) |

| After resume | First Settings | Median Clock reopen | Median Home swipe | Icon changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Previous CPU](Tabphone-stack-control-resume-return.png) | 10.98 s | 1.85 s | 1.88 s | [25](Tabphone-stack-control-resume-motion.json) | 1.29 s |
| [Grouped pairs](Tabphone-stack-resume-return.png) | 14.71 s | 2.27 s | 2.54 s | [7](Tabphone-stack-resume-motion.json) | 2.24 s |

Both runs opened Clock with one tap. The previous CPU lost one CollectionsPoster process to signal 9 before showing [Home](Tabphone-stack-control-resume-home.png). The grouped CPU lost a Stocks widget and two CollectionsPoster processes before [Home](Tabphone-stack-resume-home.png). Both showed Control Center after restoring, on the [previous CPU](Tabphone-stack-control-resume-panel.png) and the [grouped CPU](Tabphone-stack-resume-panel.png). Both passed the QuartzCore glass check. Weather stayed unavailable. The input disk sizes and modification times were unchanged in all four comparisons.

Both builds passed the five-second same-tab resume target once. The new interpreter improved the register-pair benchmark but had fewer changes during both drag tests. Its first-run advantage on Clock reopens reversed in the second comparison. These few sessions show substantial variation and do not establish a general speedup. The grouped engine remains an opt-in lab experiment. The visitor website and Icon Lab launcher are unchanged.

### Expanding ARM64 JIT coverage on a single page

The standard compiler builds a WebAssembly module for a frequently used block and can include other ARM64 blocks. It already looks for branch targets and neighbors that have accumulated a quarter of the compilation threshold. I used the previous paired comparison CPU as the control. The experimental version also remembers up to four frequently visited blocks from that same page with between 1/64 and 1/4 of the threshold. It gives the original candidates and branch targets priority and adds at most 64 more instructions. The added blocks use the existing checks for changed code, interrupt delivery and instruction budgets.

The [lab source](Tabphone-lab-source.zip) contains the opt-in CPU, benchmarks and matched profiling builds. The regular and instrumented control kernels rebuilt byte for byte. All 55 build steps succeeded. The native suite recorded 241 passes and 13 skips, including three new JIT-specific cases. All six WebAssembly test configurations reported 188 passes, one skip and zero failures each. These include stale instructions, priority of branch targets, room for only part of the list and revalidation after modifying code. All 217 project tests passed in that lab build.

#### Isolated browser measurements

I ran ten ARM64 programs in Chromium 160 with guest JIT enabled. Each program ran under both CPUs in alternating order after two warmup pairs. The [first run](Tabphone-near-jit.json) and [reverse run](Tabphone-near-jit-reverse.json) give twelve measured pairs per program. Checksums and retired instruction counts matched across engines. The [comparison](Tabphone-near-jit-summary.json) uses the median paired change in throughput and median module counts and sizes. The last two programs use synthetic indirect calls to routines on 24 pages. One keeps using the four less frequent routines per page, the other stops using them after the first sixth of each loop.

| Workload | Throughput change | Modules, control → experiment | WebAssembly bytes, control → experiment |
| --- | ---: | ---: | ---: |
| Standard benchmark | +1.27% | 5 → 5 | 6,027 → 6,503 |
| Recursive Fibonacci | +26.35% | 7 → 3 | 14,156 → 6,859 |
| Repeated calls to nearby routines | +10.93% | 49 → 42 | 51,380 → 121,739 |
| Calls that stop early | −1.60% | 49 → 37 | 54,170 → 105,299 |

On the six other programs module counts and sizes were unchanged. Their median throughput changes ranged from −0.31% to +0.49%. Compiling more of a program at once helped recursion but more than doubled generated code size on the repeated-call workload. Fewer module requests alone do not establish that the generated code is faster.

#### Failures with profiling enabled

I used the 16-worker test with one boot per session and no automatic restart. Three sessions stopped short of the end. I kept these results separate from the completed timing comparison.

- The first experimental run reached full Home in 106.05 s. All six earlier returns to Home worked. The second return from Settings failed. The [input and scheduler record](Tabphone-near-missed-swipe.json) shows the browser wrote all 14 timestamped packets by 104.16 ms, and the next picture arrived after 1.56 s. Settings was scheduled for 1.93 of the next two seconds, compared with 0.66 s after the earlier successful return from Settings. SpringBoard was scheduled for 1.46 s during those same two seconds. They can run concurrently. [Settings stayed on screen](Tabphone-near-missed-swipe.png) through the 90-second deadline. These writes do not establish that the guest recognized the gesture.
- A [control boot](Tabphone-near-control-timeout.json) timed out after 115 s. The display never connected. Status checks from 17 through 107 seconds showed 502 Metal packets and zero presentations.
- A [second experimental run](Tabphone-near-texture-rejection.json) reached full Home in 98.92 s, opened Clock in 5.89 s and Settings in 8.70 s, then completed all seven Home swipes. It showed 36 changes in the eight-second drag interval. The browser then [reported an unsupported Metal texture](Tabphone-near-texture-rejection.png) before it could verify the return to Home. The last confirmed QuartzCore glass program was `glass_background_sdf_cr_lph`. The 760 SpringBoard leader samples for the drag contained 540 interpreted observations (71.05%). This is close to 545 of 760 (71.71%) in the earlier [completed control](Tabphone-near-control-sampled-tiers.json). The movements in the interrupted session do not establish a successful drag.

#### Full sessions without the CPU profiler

I used 16 workers, the ordinary guest clock, 3,840 MiB, the 1170 × 2532 display, the same foreground scheduler settings and a 262,144-instruction threshold. Automatic retries were off. The [comparison data](Tabphone-near-comparison.json) give the tests in chronological order. In the first pair the unkernel system CPU binary changed and all other binary asset hashes matched. Reopen is the median of four Clock reopens. Swipe is the median of all seven verified Home returns from the two apps. Movement is the number of visible changes in the sampled portion of the app grid in eight seconds.

| Build | Home with wallpaper | First Clock | First Settings | Reopen | Swipe | Changes | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Control](Tabphone-near-control-16.json) | 142.56 s | 8.85 s | 11.16 s | 2.30 s | 2.22 s | [22](Tabphone-near-control-16-motion.json) | 2.73 s |
| [Additional ARM64 blocks](Tabphone-near-16.json) | 141.64 s | 7.10 s | 8.81 s | 1.58 s | 1.71 s | [37](Tabphone-near-16-motion.json) | 1.61 s |
| [Additional blocks, second attempt](Tabphone-near-repeat-timeout.json) | No display in 115 s | — | — | — | — | — | — |
| [Control, second attempt](Tabphone-near-control-16-repeat.json) | 96.93 s | 5.66 s | 8.34 s | 1.56 s | 1.51 s | [34](Tabphone-near-control-16-repeat-motion.json) | 2.22 s |

In the first pair the experimental CPU showed [Home](Tabphone-near-16-home.png), [Control Center](Tabphone-near-16-panel.png) and [Home after the drag](Tabphone-near-16-return.png). The median time to the next picture during five Stopwatch swipes was 138 ms, compared with 174 ms on the control. That picture could still show Clock. The first submitted picture matching Home took 1.37 s and 2.05 s respectively. The first control lost one CollectionsPoster process to signal 9. The experimental run lost two.

Reversing the order resulted in a timeout for the experimental CPU at 501 Metal packets and no presentations. The repeated control booted without a wallpaper process exit. It was faster on all four app measures and boot than the earlier experimental session. Host load was uncontrolled. The timed-out repeat and this large variation limit what can be inferred from the initial gains.

### Testing where SpringBoard runs

Each virtual CPU has an independent cache of ARM64 blocks. In the [16-worker control](Tabphone-near-control-sampled-placement.json), SpringBoard's main thread ran on 13 different CPUs over five returns from Stopwatch. It changed CPU 16 times within those gestures. Its busiest CPU accounted for 22% of its scheduled time. In the drag, it used three CPUs with two changes. In the [profile with expanded regions](Tabphone-near-sampled-placement.json), the same thread used seven CPUs during five swipes, with four changes. This motivated the local `LAB_HOME_CPU` experiment. It changes the Linux affinity of SpringBoard's leader about a minute into launchd. Existing workers keep their masks. Threads created later can inherit a mask. The host can move its own browser threads.

Three instrumented placement trials never reached the display service. The [scheduler records](Tabphone-near-stalls.json) include an earlier control failure as well. In all four, the last events on SpringBoard's and backboardd's main threads were futex sleeps between 9.32 and 9.86 seconds on the guest scheduler clock. The two longer placement trials confirmed CPU 3 at the second status poll, after both leaders stopped waking. The third ended at its 60-second deadline without confirmation. These failures preceded the intervention, so they cannot measure its impact on app interactions.

During the [first 55 seconds](Tabphone-near-services.json), all four stalled tests had zero CPU observations for runningboardd. All four tests that connected had runningboardd samples by 16 seconds and later wakeups on both UI leaders. The time sampler cannot establish whether a process is absent, asleep or running between samples. These observations identify when the starts diverged. They do not identify the dependency responsible.

The [unprofiled CPU 3 session](Tabphone-near-placement.json) connected and confirmed the requested mask in the guest. The closest [unrestricted control](Tabphone-near-control-16-repeat.json) used the same binary hashes, clock and runtime settings. The unprofiled session confirmed the affinity at the time of the request. Without a scheduling trace, we cannot verify the placement of every later slice.

| Session | Home with wallpaper | First Clock | First Settings | Clock reopen | Return Home | Changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Unrestricted | 96.93 s | 5.66 s | 8.34 s | 1.56 s | 1.51 s | [34](Tabphone-near-control-16-repeat-motion.json) | 2.22 s |
| CPU 3 | 108.78 s | 5.60 s | 8.82 s | 1.47 s | 1.57 s | [35](Tabphone-near-placement-motion.json) | 1.60 s |

The phone [returned to the app grid](Tabphone-near-placement-return.png) without a GPU rejection or a recorded signal 9 in either run. One comparison with mixed results gives little reason to restrict the scheduler. The default setting is unchanged.

### Two-plane Metal textures

The browser stopped on Metal format 500 while moving the Home Screen. The missing format, YCBCR8_420_2P, stores eight-bit luma separately from interleaved Cb and Cr. Carryseed already provides the necessary fields in the extended IOSurface request. The [Carryseed runtime patch](https://github.com/everettjf/carryseed/blob/v0.5.5/gpu/patches/reims-vgpu/0015-rt-YCBCR8_420_2P-500-over-a-surface-s-two-planes.patch) and the [later native Metal change](https://github.com/everettjf/carryseed/blob/v0.5.5/gpu/patches/reims-vgpu/0039-metal-make-two-plane-YCbCr-and-XR10-textures-over-an.patch) identify the two-plane layout. Both patches are byte-identical between v0.3.1 and v0.5.5. Upgrading the guest alone leaves the WebGPU rejection in place. The WebGPU implementation uses the [metal2vulkan color measurements](https://github.com/steelbrain/metal2vulkan/blob/ea3ae5c095719234b213ec521b67e16b5dffc6d5/crates/metal2vulkan/src/bind/ycbcr_convert.rs) pinned by the project.

The lab switch `LAB_YCBCR=1` accepts read-only format 500 textures over 420f and 420v surfaces. It checks the offsets and pitches of both planes, applies the matrix from the guest, and converts the pixels on WebGPU at their place in the command stream. The conversion supports BT.601, BT.709 and BT.2020. A missing matrix defaults to BT.601. The [Chromium test](Tabphone-ycbcr-webgpu.json) exercises two images in one command buffer with a GPU write between them. The 13 × 7 images have odd offsets, different pitches, a gap between planes and a partial last word. Across both ranges and four matrix selections, all 5,824 color and alpha components matched the separate scalar calculation exactly.

This tests texel centers. Linear filtering of the resulting RGBA16Float image can differ from applying a sampler to both source planes before conversion. Writable surfaces, texture views, raw blits and 10-bit YCbCr are outside this change. A successful texture creation and an executed conversion are recorded separately.

#### Verification with guest images

The [instrumented browser run](Tabphone-near-sampled.json) used the experimental ARM64 CPU, 16 workers, the ordinary guest clock and no startup recovery. It reached [Home with wallpaper](Tabphone-near-sampled-home.png) in 95.34 s, opened Clock and Settings, displayed [Control Center](Tabphone-near-sampled-panel.png) and returned [Home after the drag](Tabphone-near-sampled-return.png). During the separate exercise of the [widget page](Tabphone-near-sampled-widgets.png), the log recorded three 750 × 500 full-range 420f textures with matrix 1 (BT.601) and five validated WebGPU submissions that converted at least one such texture. The page showed news thumbnails. No Metal rejection occurred. The log then reported signal 9 for Settings and SetStoreUpdateService. Weather was unavailable. The test did not determine why those two processes exited.

The [SpringBoard trace](Tabphone-near-sampled-schedule.json) counted 89,727 scheduling events with no invalid transitions. It adjusted 7,630 small reversals between worker clocks, totaling 41.925 ms. The [tier measurements](Tabphone-near-sampled-tiers.json) count fully observed scheduling slices for instructions and complete sampling intervals for the user-mode time profile. The [movement report](Tabphone-near-sampled-motion.json) detected 46 changes in eight seconds and a longest gap of 1.40 s. [All 90 UIKit observations](Tabphone-near-sampled-leaders.json) on the SpringBoard leader during that drag landed in the interpreter, as did 38 of the 39 QuartzCore observations.

| SpringBoard main thread | Scheduled | Instructions in whole slices | Million instructions per scheduled second | Interpreted user samples |
| --- | ---: | ---: | ---: | ---: |
| First Clock | 2.96 s | 569 M | 192 | 217/280 |
| Four reopens | 5.22 s | 1,067 M | 205 | 362/508 |
| Five Stopwatch swipes | 6.65 s | 1,300 M | 199 | 479/630 |
| Drag | 7.69 s | 1,903 M | 250 | 511/749 |

In the longest gap during the drag, SpringBoard was scheduled for 1.39 of 1.40 seconds. In the five swipes, at least 1.30 billion instructions ran on that one thread, requiring at least 520 million instructions per second to finish all five in 2.5 seconds at the same workload. This is 2.6 times the measured throughput for that group, before allowing for waits. The trace measures one run with diagnostics and cannot establish how much the new compiler improved performance. The activity sampling, scheduler instrumentation and extra widget gesture are absent from ordinary usage.

The samples also point to two different kinds of work. During the drag, 33 of the 35 interpreted Objective-C messaging observations were at offsets previously seen executing compiled code. The underlying [thread report](Tabphone-near-sampled-leaders.json) shows 43 of 76 in CoreFoundation and zero of 90 in UIKit. During five Home swipes, those counts were 18 of 21, 31 of 56 and zero of 54. These are sample histories across processes. They cannot tell whether an earlier compiled block could still run safely on the current virtual CPU. The useful next measurement is the reason those recurring messaging paths return to the interpreter. That could distinguish short-lived code from address changes and lost compiler state. Using cross-CPU hints to lower the threshold previously [increased compilation work](Tabphone-heat-compiler.json) without improving the drag.

#### Running the lab on this Mac

Use [Open Tabphone WebGPU Lab.command](Open%20Tabphone%20WebGPU%20Lab.command) alongside [Open Tabphone Lab.command](Open%20Tabphone%20Lab.command) in the prepared workspace. Select the compatible root and data images in the browser, click Start and wait for the Lock Screen before using Swipe up. This is a separate 16-worker test with expanded JIT regions, two-plane conversion and the ordinary guest clock. One automatic retry is available if the guest stalls before connecting a display. The CPU profile and the CPU placement restriction are off. Both launchers are included in the [lab source archive](Tabphone-lab-source.zip). The regular visitor builds remain unchanged.

The first complete test of this launcher configuration failed to connect on both cold attempts. The [launch log summary](Tabphone-near-launches.json) shows a gap of 46.97 seconds between worker boot markers. The [control with two-plane support](Tabphone-near-420-control.json) started on its first attempt. It reached Home in 96.75 s, opened Clock in 5.70 s and Settings in 8.28 s and [showed 45 changes during the drag](Tabphone-near-420-control-motion.json). Median reopen and swipe took 1.52 s and 1.56 s respectively. The [widget page](Tabphone-near-420-control-widgets.png) showed the thumbnails. It logged the same three image descriptors and five successful submissions as the instrumented run, followed by signal 9 for Settings and SetStoreUpdateService. These results confirm the conversion on both CPUs and leave the launcher reliability issue open.

### Recognizing a stalled launch before the normal retry

The existing local startup monitor allows one restart before the first panel connection. It usually reaches its decision at the third status update, about 47 seconds into a stalled launch. The optional `LAB_QUICK_RETRY=1` experiment also examines the two-second telemetry. It looks for six consecutive polls with no GPU clients, no queued work, no change in graphics messages or submissions, and minimal disk and compiler activity. The live monitor also checks the previous regular status, original Metal readback tests and launchd startup marker. It retains the original exclusions for user input, an active display, graphics errors, cancellation and repeated starts.

I used 125 earlier trial directories, excluding 19 with missing, short or discontinuous telemetry. In the [retrospective replay](Tabphone-early-observations.json), the worker signaled a quiet interval about 28 seconds into all seven confirmed display timeouts and four other runs with no recorded frame. It did so in zero of the 95 sessions that eventually showed a picture. The latest first positive frame poll came after 48.05 s. The traces were used to design the check, and the historical data cannot reproduce every live safeguard. These counts are descriptive and do not establish an error rate on new boots.

#### Live recovery tests

In the first full test the guest connected slowly and the monitor left it running. In the second the graphics message count stopped at 502 with no display. The monitor allowed a single retry. The two worker boot markers were 27.87 seconds apart, including teardown and preparation. The earlier failed test using the regular monitor had a gap of 46.97 seconds. This is a difference of 19.10 seconds before the second launch across two separate sessions. A retry costs time and cannot guarantee a successful boot.

Both full tests used two-plane support and the ordinary guest clock. Times to Home include the failed start when applicable. Reopen is the median of four Clock reopens. Swipe is the median of all seven verified Home returns. The graphics counts measure visible differences in the app grid over eight seconds.

| CPU | Starts | Home with wallpaper | First Clock | First Settings | Reopen | Swipe | Changes | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Additional ARM64 blocks](Tabphone-near-420-quick.json) | 1 | 137.06 s | 7.07 s | 8.69 s | 1.64 s | 1.51 s | [31](Tabphone-near-420-quick-motion.json) | 1.82 s |
| [Control](Tabphone-near-420-quick-control.json) | 2 | 150.46 s | 6.21 s | 8.74 s | 1.60 s | 1.56 s | [29](Tabphone-near-420-quick-control-motion.json) | 1.82 s |

The browser verified a live QuartzCore glass draw and returned to Home after dragging on both the [experimental CPU](Tabphone-near-420-quick-return.png) and the [control](Tabphone-near-420-quick-control-return.png). During the separate widget exercise, the [first run](Tabphone-near-420-quick-widgets.png) logged three 750 × 500 420f descriptors and three validated submissions with conversion. The [recovered run](Tabphone-near-420-quick-control-widgets.png) logged two descriptors and two validated submissions. Both displayed thumbnails. Weather remained unavailable. Both sessions lost a CollectionsPoster process during startup, then Settings and SetStoreUpdateService during the widget test, all to signal 9. Neither reported a Metal rejection. The input file sizes and modification times were unchanged.

I also ran four [first-picture checks](Tabphone-near-launches.json) in order, stopping immediately after the browser displayed a frame or reported failure. The experimental CPU connected on its first attempt in 15.39 s, the control failed twice in one session, then the control and experimental CPU connected on their first attempts in 17.24 s and 17.21 s. In the failed session, the two launch markers were 27.91 seconds apart. The second launch still had 502 graphics messages and zero presentations after 47 seconds. These four tests supply no Home or interaction timings.

The earlier retry remains optional. To try it from the prepared output folder, run `LAB_QUICK_RETRY=1 bash "Open Tabphone WebGPU Lab.command"`. The two live restarts show that we can shorten the wait before a retry. The underlying startup failure remains unresolved. The CPU comparisons varied too much to establish a consistent overall improvement. The tested guest still takes several seconds to open a new app and more than a second to return Home.

I rebuilt the test sites from a fresh extraction of the [lab source](Tabphone-lab-source.zip) with the prepared binaries. The WebGPU image test, 82 RenderBox cases, early startup replay and visitor files matched. The archive has 1,025 entries and SHA-256 `e136f8afdb27cd1b966363af42358aff4e14aa3de0b896d84f1a48cda0517c01`. It excludes the guest disks, translated shader libraries and private session captures.

### Why ARM64 code stays in the interpreter

The [new profile](Tabphone-jit-state-reasons.json) records the JIT state when the main SpringBoard thread is interrupted in the interpreter. It covers the same time windows as the [scheduler trace](Tabphone-jit-state-schedule.json). These are time samples of one guest thread. They cannot tell us the percentage of total system work, or how much faster a different compiler would be.

| Action | All samples | Compiled | Interpreted | Waiting for compilation | Under 4,096 credits | Returned by compiled code |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First Clock launch | 351 | 77 | 270 | 262 | 186 | 8 |
| Clock reopens | 628 | 151 | 475 | 461 | 349 | 14 |
| Return to Home | 699 | 171 | 521 | 514 | 362 | 7 |
| Icon drag | 774 | 225 | 546 | 540 | 406 | 6 |

The final three columns break down the interpreted samples. Under 4,096 is a subset of those waiting. Remaining samples outside the compiled and interpreted columns belong to other execution paths. Every decoded sample reported the same 262,144-credit threshold. Credits reflect progress toward compilation and can be reset or reduced by eviction. See the [leader totals](Tabphone-jit-state-leaders.json) and [JIT throughput](Tabphone-jit-state-near.json).

During the drag, 40 of the 540 waiting samples had evidence of an earlier compiled block being displaced by a conflicting address. Another 23 had evidence of decoded storage being recycled. Nineteen had different physical backing and 458 had no matching release history. A missing entry may mean the code was cold or the limited history had rolled over. Several samples can refer to the same eviction.

The result varied by library. Of 28 interpreted Objective-C messaging samples at offsets previously seen in compiled code, 22 had a recorded conflict. Of 34 for the Objective-C runtime, 11 had a change in backing. UIKit had 107 interpreted samples with no previous compiled observation at the same offset and just one compiled sample during the drag. Protecting existing code can only help part of the workload.

The [profiling run](Tabphone-jit-state.json) showed [Home with wallpaper](Tabphone-jit-state-home.png) in 149.76 seconds, opened Clock and Settings, displayed [Control Center](Tabphone-jit-state-panel.png) and returned to [Home after the drag](Tabphone-jit-state-return.png). [Movement](Tabphone-jit-state-motion.json) showed 28 visible changes over eight seconds. QuartzCore executed the glass pipeline through WebGPU. The log also contained a chronod breakpoint and two CollectionsPoster processes terminated by signal 9. CPU builds were running concurrently, so this run is excluded from the timing comparison.

#### Reusing compiled ARM64 blocks

The first candidate, `remap`, checks execute permission and compares every instruction on the current mapping before reusing a compiled block after its backing changes. The second, `spare`, adds space for up to 2,048 conflicting blocks per virtual CPU. This uses part of the existing storage for decoded instructions. The first overflow implementation broke efficient jumps between compiled modules by changing the lookup mask. The corrected version uses the original primary mask and probes overflow only after a miss.

The first two changes passed all six configurations of the [ARM64 CPU tests](Tabphone-remap-cpu-tests.json). In the standard configuration the same 300 randomized programs triggered 7,511 compilations on both the regular and instrumented control and 4,425 on each modified CPU. This is 41.1% fewer compilations in the randomized test. The test deliberately changes mappings and forces cache flushes. Its count does not predict the impact on iOS.

#### How cache conflicts affect the browser

I ran thirteen workloads in Chromium with the guest JIT enabled. Each comparison has six alternating pairs in one browser and six more in reverse order in another, following warmup. The control and experimental versions must agree on checksums and instructions retired. The benchmark includes two layouts that execute the same 19,992,642 instructions. Two popular routines execute on every pass and two infrequent ones run once every 256 passes. The only difference is in where the four routines are placed in memory.

The [remap comparison](Tabphone-remap-jit-summary.json) ranged from −0.65% to +0.55% across workloads. In the [overflow comparison](Tabphone-spare-jit-summary.json) the range was −1.30% to +0.49%. The overflow strategy kept compiled blocks available in the CPU tests, but it barely affected the benchmark where four routines compete for two slots. Frequent replacements can stop the routines from reaching the compilation threshold in the first place.

| Workload | Control | Revalidate mappings | After compilation only |
| --- | ---: | ---: | ---: |
| 8 method destinations | 667.7 | 670.1 | 661.3 |
| 64 destinations | 615.7 | 612.9 | 605.2 |
| 1,024 destinations | 480.1 | 476.7 | 480.9 |
| Four routines in one set | 107.8 | 106.7 | 106.5 |
| Same routines in four sets | 1,785.9 | 1,788.7 | 1,778.7 |

Values are median millions of guest instructions per second. The first two columns of results come from the [first comparison](Tabphone-remap-jit.json) and its [reverse](Tabphone-remap-jit-reverse.json). The third column is from the [second comparison](Tabphone-spare-jit.json) and its [reverse](Tabphone-spare-jit-reverse.json). Each summary computes the median of matched ratios, which can differ from a ratio of column medians.

#### Isolating the calling loop

The third candidate, `guard`, uses the same overflow storage. It lets two frequently used blocks keep most of their progress toward compilation once both have accumulated 2,048 credits at the test threshold. The first [comparison with spare](Tabphone-guard-jit-summary.json) showed a 3.27% loss on the conflict test. The [forward](Tabphone-guard-jit.json) and [reverse](Tabphone-guard-jit-reverse.json) runs both generated two modules on each CPU.

Inspection of the synthetic executable explained why this test could not isolate the effect of protecting two frequently used methods. The caller's loop counter itself occupied set 80, the same set as the routines. That put three busy blocks in contention for two primary slots. I retained that stress test and added a second pair of layouts with 512 bytes of unexecuted padding before the caller. The loop counter moved to set 336. The methods stayed at their original addresses. All four layouts retired 19,992,642 instructions and produced the same checksum on both engines. The build checks the ARM64 Linux results and rejects a layout if the caller still overlaps a method in the isolated pair.

| Caller placement and method layout | Protect compiled blocks, MIPS | Protect earlier, MIPS | Matched change | Modules generated |
| --- | ---: | ---: | ---: | ---: |
| Shared set, four methods together | 105.80 | 104.85 | −0.80% | 2 → 2 |
| Shared set, methods apart | 1,790.70 | 1,797.50 | +0.07% | 11 → 11 |
| Isolated caller, four methods together | 526.15 | 1,820.00 | +244.07% | 1 → 11 |
| Isolated caller, methods apart | 1,765.75 | 1,774.35 | +0.69% | 11 → 11 |

The [matched result](Tabphone-guard-isolated-jit-summary.json) on the isolated conflict case was 3.44 times the throughput. The gains were 243.72% in [one order](Tabphone-guard-isolated-jit.json) and 246.20% in [the other](Tabphone-guard-isolated-jit-reverse.json). This benefit is specific to two busy routines competing with occasional callers. It did not extend to three busy blocks or to the full iOS workload. The corrected threshold test preloads both entries before counting. Installing the second one would otherwise halve the first block's initial two credits. Both builds produced byte-identical kernel and JIT harness binaries. The final CPU suite passed all 55 build steps, with 243 native passes, 15 skips and 192 passes plus one skip in each of six WebAssembly configurations.

#### Boot and interaction times with the new CPUs

The [complete trial log](Tabphone-remap-launches.json) includes the unsuccessful starts. The table shows separate cold sessions that completed all checks. Automatic recovery was off and the display connection deadline was 60 seconds. Each session used 16 CPU workers, the same accelerated Carryseed v0.3.1 guest, normal guest time and the same WebGPU features, including two-plane texture support. Only the system CPU kernel changed among the checksummed runtime assets. The three experiments are based on `fold`. The current lab launcher uses the separate `near` build.

| Build | Home with wallpaper | First Clock | First Settings | Clock reopen | Swipe to Home | Changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Control](Tabphone-remap-control.json) | 96.42 s | 5.52 s | 8.11 s | 1.51 s | 1.47 s | [36](Tabphone-remap-control-motion.json) | 1.23 s |
| [Revalidate mappings](Tabphone-remap.json) | 93.40 s | 5.69 s | 8.30 s | 1.54 s | 1.57 s | [32](Tabphone-remap-motion.json) | 1.42 s |
| [Overflow for compiled blocks](Tabphone-spare.json) | 108.68 s | 6.14 s | 7.97 s | 1.53 s | 1.58 s | [33](Tabphone-spare-motion.json) | 1.62 s |
| [Protect earlier](Tabphone-guard.json) | 93.95 s | 5.65 s | 7.91 s | 1.47 s | 1.58 s | [31](Tabphone-guard-motion.json) | 1.62 s |

Clock reopens are the median of four verified launches. Swipe times are the median of seven verified returns from Clock or Settings. Changes are visible differences in the sampled icon rows during the central eight seconds of a drag. A fast initial canvas update can still be the previous app. The separate timing test below uses five swipes from Stopwatch to Home.

| Build | Next update | First submitted Home frame | JIT requests | Browser compilations | Total synchronous compilation |
| --- | ---: | ---: | ---: | ---: | ---: |
| Control | 133 ms | 1371 ms | 29,319 | 26,431 | 2.54 s |
| Revalidate mappings | 146 ms | 1395 ms | 29,637 | 26,645 | 2.63 s |
| Overflow for compiled blocks | 135 ms | 1366 ms | 27,070 | 24,614 | 2.71 s |
| Protect earlier | 143 ms | 1473 ms | 32,875 | 30,412 | 3.40 s |

The compilation columns cover each whole session up to the last periodic reading. They count requests, subtract module cache hits and sum time inside the browser's synchronous WebAssembly module constructor across workers. They exclude guest code generation, background browser optimization and subsequent execution. A longer session gives the VM more time to compile. None of these totals measures time saved on the critical path of an individual gesture.

Four of nine fresh sessions completed. The first remap and overflow attempts timed out with 503 and 501 Metal packets respectively. Each succeeded after a fresh start. Three repeat controls timed out at 502, 502 and 503 packets. All five failures had zero presentations. The successful control ran first. The additional controls were attempted after the final candidate, so there is no completed reverse-order pair. Boot times in the table exclude the failed sessions. Variations of a few seconds cannot establish a lasting benefit.

The four completed sessions opened Clock with one tap, launched Settings, displayed Control Center, executed the QuartzCore glass pipeline through WebGPU and returned to Home with the wallpaper after dragging. The test confirmed the input disks were unchanged. The overflow run lost a CollectionsPoster process to signal 9. The Weather widget showed unavailable in the control and earlier-protection screenshots. These checks cover the tested screens only.

| Build | Home | Control Center | After dragging |
| --- | --- | --- | --- |
| Control | [Grid](Tabphone-remap-control-home.png) | [Panel](Tabphone-remap-control-panel.png) | [Return](Tabphone-remap-control-return.png) |
| Revalidate mappings | [Grid](Tabphone-remap-home.png) | [Panel](Tabphone-remap-panel.png) | [Return](Tabphone-remap-return.png) |
| Overflow for compiled blocks | [Grid](Tabphone-spare-home.png) | [Panel](Tabphone-spare-panel.png) | [Return](Tabphone-spare-return.png) |
| Protect earlier | [Grid](Tabphone-guard-home.png) | [Panel](Tabphone-guard-panel.png) | [Return](Tabphone-guard-return.png) |

**All three CPU changes remain optional.** The fastest completed cold start still missed 90 seconds by 3.40 seconds. Every median Clock reopen was below two seconds, while the initial app launches and Home gestures missed their targets. The drag showed 3.88 to 4.50 visible changes per second. Reusing compiled code in selected conflicts cannot close that gap alone. The most useful next measurements are startup service dependencies before the first presentation and the cost of running cold UIKit code before it qualifies for compilation.

The [updated lab source](Tabphone-lab-source.zip) contains the kernels as source patches, test cases, benchmark programs and build instructions. All 220 project tests passed. A fresh extraction reproduced the timing site with the prepared binaries, the diagnostic reports, the isolated and original benchmark summaries, the WebGPU checks, the visitor files and the launcher checks. The ordinary launcher and visitor site are unchanged.

### Carryseed v0.5.5 kernel comparison

In a separate test with the existing graphics path, the [v0.5.5 kernel](Tabphone-carryseed-055.md) reached Home with live QuartzCore glass, opened Clock and Settings, and returned from a drag. The [measurements](Tabphone-carryseed-055.json) show no clear overall speed gain. The visitor packages and the lab's default guest are unchanged.

## Earlier website tests

The previous archive used the same 11 binary assets with earlier JavaScript and page files. [Both backends](Tabphone-static-comparison.png) passed the same 18 checks. Full system tests displayed translated QuartzCore glass, opened Clock, switched to Stopwatch and returned to the Home grid.

| Browser | Home grid | First Clock launch | Stopwatch tap | Swipe Home |
| --- | ---: | ---: | ---: | ---: |
| Chromium 160, ARM64 | 160.98 s | 8.46 s | 2.36 s | 1.85 s |
| Chrome 159, x86-64 under Rosetta | 371.51 s | 28.60 s | 5.43 s | 7.34 s |

On ARM64 the [Home Screen](Tabphone-static-arm-Home.png) included the wallpaper. Restoring Clock from an in-tab checkpoint and opening [Stopwatch](Tabphone-static-arm-Stopwatch.png) took 3.61 seconds in total, including the 2.36 seconds in the table. In the [longer ARM64 test](Tabphone-static-arm-profile.json), ten successful Clock reopens had a median of 2.06 seconds. The eleventh tap produced no new frame in 90 seconds while Home remained visible. A [detailed measurement log](Tabphone-static-arm-timings.json) includes that failure. The fastest five-second window averaged 11.2 display updates per second. A 60 Hz heartbeat is only a request to the guest.

The [x86-64 renderer](Tabphone-static-renderer.txt) used Rosetta and the Mac GPU. The [Home grid](Tabphone-static-x86-Home.png) and [Stopwatch](Tabphone-static-x86-Stopwatch.png) worked. The wallpaper remained black on [return](Tabphone-static-x86-Return.png) after the wallpaper process stopped several times. The [x86-64 run log](Tabphone-static-x86-timings.json) includes the artifact hashes and input integrity check. These timings do not predict performance on a native Windows or Linux PC. The two browsers used different versions and the ARM64 run included a VM restore.

An [ARM64 compatibility test](Tabphone-no-ASTC-profile.json) used a real WebGPU device without its optional ASTC texture compression feature. It reached [Home](Tabphone-no-ASTC-Home.png), opened Clock, saved and restored a live session, opened [Stopwatch](Tabphone-no-ASTC-Stopwatch.png) and returned Home. The first 1170 × 2532 launch texture took 51 ms to decode and stage. Settings subsequently stayed black for the 90-second observation window. The final 82 seconds showed no activity at the virtual Metal relay. That run used a diagnostic build before the additional half-precision optimizations. The WASM decoder covers 2D ASTC 4×4 LDR uploads from shared CPU buffers. Private GPU sources, HDR and recompression remain unsupported.

## Earlier performance runs

A separate normal-clock ARM64 Chromium 160 run on the Mac reached [Home](Tabphone-browser-Home.png), opened Clock, saved and restored a live guest, opened [Stopwatch](Tabphone-browser-Stopwatch.png) and returned [Home](Tabphone-browser-Return.png). The [measurement log](Tabphone-browser-timings.json) includes frame submission times and build hashes for that run. It used the regular scheduler, with a different build from the x86-64 static preview. An [extended run](Tabphone-extended-profile.json) reached [Settings](Tabphone-extended-Settings.png) and showed [Control Center](Tabphone-extended-Control-Center.png) over the live app. It used the regular scheduler, a 60 Hz guest heartbeat, shared modules, read-ahead and pooled WebGPU buffers. The Home grid appeared in 147.6 seconds and wallpaper in 154.0 seconds. A Clock checkpoint resumed and responded to a Stopwatch tap in 3.20 seconds. Four Clock reopens had a median of 2.55 seconds. The median of seven swipe returns was 2.39 seconds. The busiest five seconds had 55 canvas updates. These are submitted frames and include no measurement of optical latency.

Results vary. In another trial Settings displayed only the status bar on a black screen while the guest kept running. Another run reached a five-second burst of 149 display updates during unlock, then stopped updating during Clock launch. These results cover specific translated materials and apps. They do not establish sustained 30 fps or stability across apps.

## Reproducing the static preview

After the regular builds in the source guide, use the following commands in unkernel-lab. This preview uses eight CPU workers, the ordinary fast scheduler, a 60 Hz guest heartbeat and a bounded shared JIT cache. Performance varies with host load.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1
export LAB_CPUS=8 LAB_FAST=1 LAB_JIT_BUDGET=65536 LAB_REFRESH_HZ=60
export LAB_POOL=1 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_SCALAR=1
export LAB_SHARE=1 LAB_MODULE_KIB=1024
bash build-ikernel.sh
node site.mjs ./site-preview
node check-site.mjs ./site-preview
LAB_STATIC=./site-preview LAB_CAPTURES=tmp/full-static node check-ui.mjs --boot --interactions
```
