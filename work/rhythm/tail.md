### Previous ARM64 and interaction results

In the previous build, two fresh Chromium sessions ran three Clock round trips each. Both used the same four-worker Wasm engine, hardware WebGPU, a 640 × 1384 display and a saved Home Screen with Clock suspended. Both runs used that release HTML with the standard measurement script. A separate control used the same conditions with the preceding build. They measure app reopening from a checkpoint. Other apps and first launches may take longer.

Only a matching guest image ends each action. Response means the first visible motion of the matching layer. The gaps are the longest intervals between changed animation frames. The rates exclude waiting for the first layer and the subsequent guest swap.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A1 | 7.281 s | 5.145 s | 2325 ms | 1185 ms | 60.00 | 60.01 | 22.1 ms | 18.8 ms |
| A2 | 5.011 s | 5.168 s | 1536 ms | 1202 ms | 60.08 | 59.59 | 17.7 ms | 32.5 ms |
| A3 | 5.701 s | 3.869 s | 1419 ms | 1385 ms | 59.99 | 60.08 | 17.8 ms | 19.9 ms |
| B1 | 7.312 s | 5.729 s | 2618 ms | 1200 ms | 59.45 | 60.03 | 33.9 ms | 23.2 ms |
| B2 | 4.812 s | 3.960 s | 1465 ms | 1403 ms | 60.02 | 60.08 | 17.8 ms | 21.5 ms |
| B3 | 5.074 s | 3.707 s | 1619 ms | 1302 ms | 60.07 | 60.07 | 17.7 ms | 38.0 ms |
| Median | 5.387 s | 4.553 s | 1577 ms | 1252 ms | 60.01 | 60.05 | 17.8 ms | 22.4 ms |

Across both runs, 8 of 12 animations passed both the 60 FPS and 25 ms checks before rounding. The median time between the first and last layer draws was 1.25 seconds while opening and 2.04 seconds while closing. After the last layer draw, Clock still took a median 2.60 seconds to appear and Home took 1.24 seconds. These medians are computed independently. High frame rates during motion do not establish that the app accepts input at that rate.

The guest visibly dimmed the Clock icon on 3 of the six taps. The three delays were 259 ms, 618 ms and 261 ms. This separate signal does not count toward the animation test. From the worker posting a direct swap to GPU completion, run A recorded 97 frames with a median of 3.26 ms and a 95th percentile of 4.96 ms. Run B recorded 86 frames with a median of 3.23 ms and a 95th percentile of 15.26 ms.

In a separate three-cycle run the release passed the earlier target, with median times of 4.824 s for Clock and 5.207 s for Home. With the busier Interactive checkpoint a single round trip took 12.318 s and 14.561 s respectively. That run exercised all six WebGPU rendering paths on 3,489,095 pixels. A 30-event drag test measured a median 0.97 ms for the browser to hand off input to the worker. That figure excludes guest processing and drawing.

Immediately before run B, the same test with the preceding build had medians of 6.169 s for Clock and 4.910 s for Home. Run B had medians of 5.074 s and 3.960 s. Three cycles in each session and the wide variation between cycles leave the effect on end-to-end latency uncertain. Longer intervals between CPU worker synchronizations did not consistently improve interactions, so the existing interval stays in use.

In a separate Chromium comparison the new decoded instruction cache and half-precision helpers reduced the time for 65,536 iterations of an ARM64 conversion, multiply-add and divide loop from 22.4 ms to 4.8 ms. The repeated-lane FP16 reciprocal square root loop went from 5.9 ms to 4.1 ms. The loop tests check the results, including the inexact flag after division. The larger suite compared 253,952 half divisions against the interpreter, including rounding at the smallest normal and largest finite values.

A separate profiling run sampled 2.6 seconds beginning around the tap. Of the sampled non-idle time, only about 0.1% was in the previously identified QuartzCore rendering address range. The rest included ordinary guest code, kernel work, dispatch and translation. This sample covers a subset of graphics routines. It suggests investigating the path from input through SpringBoard and backboardd before the first animation transaction.

Validation passed for 417 Rust library and system tests, 42 native JIT tests and 28 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. The display checks exercised WebGPU and software fallback. The pixel comparisons covered 1,048,295 source-over pixels, all 65,536 pairs of 8-bit interpolation weights and 63,488 finite half conversions. The interaction test saw only the one loopback page request and the original guest files kept their timestamps.

### Previous settled Home Screen and WebGPU layers

On this Mac the settled checkpoint met the earlier interaction targets in three successive cycles in one newly started Chromium process. The test used the compact 640 × 1384 display, four ARM64 cores and hardware WebGPU. The page resumed the same guest for all three cycles. It waited two seconds after the first Home frame, then four seconds between actions. The thresholds are below 10 seconds for each action and at least 15 FPS for each layer animation.

| Cycle | Reopen Clock | Swipe Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 7.791 s | 7.007 s | 49.5 FPS | 33.6 FPS | 0.534 s |
| 2 | 5.738 s | 6.404 s | 54.5 FPS | 27.7 FPS | 0.551 s |
| 3 | 4.565 s | 6.375 s | 57.4 FPS | 27.4 FPS | 0.466 s |
| Median | 5.738 s | 6.404 s | 54.5 FPS | 27.7 FPS | 0.534 s |

Only an actual guest image matching the World Clock view or the Home grid can end an action. The WebGPU rate counts distinct canvas samples between the first and last layer draws. The guest itself renders fewer frames. In cycle 1 the first visible motion took 3.38 seconds after tapping and 1.27 seconds after swiping. The final Home frame arrived 3.51 seconds after the last interpolated draw. Across the three cycles the worker forwarded 103 direct swaps. Median time from the worker post to GPU completion was 1.90 ms. In a separate fresh launcher session, captures confirmed the correct screens at 7.421 and 7.020 seconds, with layer rates of 50.2 and 28.6 FPS.

The guest finished a burst of widget activity before the save. In a separate Chromium session we resumed Home, left the guest running for 168 seconds, opened Clock, swiped Home and saved again after another 6.2 seconds. That first round trip took 8.524 and 7.030 seconds. Nothing in the launcher replays those actions. The private TAB3 save is 1,645,331,782 bytes. The base images are unchanged. Timings depend on the guest state, the browser, and the host. This measures a suspended Clock app. Cold launches, arbitrary apps and a fresh system boot have different costs. An earlier build lost a CPU worker in a longer idle experiment after about 12½ minutes. The cause was not established. Save a private checkpoint before leaving a session running unattended.

The release also passed the full graphics coverage test using the busier Interactive save. That run sent 492 RenderBox matrices, eight vImage half expansions and five packing operations to WebGPU. It took 13.636 seconds to reopen Clock and 16.365 seconds to return Home. Other CPU tests ran concurrently with this coverage check. It demonstrates the extra image operations and shows that the performance thresholds do not apply to every guest state.

In isolated Chromium CPU tests, the earlier and final builds both verified the exact output of 65,536 iterations per sample. The cold integer loop took 9.6 and 8.2 ms. The two-lane FP32 reciprocal square root estimate used in QuartzCore took 24.0 and 2.3 ms. Invalidating an adjacent page in a loop caused one slow load, down from 65,528. Invalidating the actual data page still caused 65,528 slow loads. The kernel copy test ran 160,000 groups of 16 copies across two alternating table bases. Slow loads and stores each fell from 160,000 to two. The emulator checked the complete sum of the 2,560,000 copied values. These CPU figures cannot isolate how much of the Clock speedup came from the code changes and how much came from the quieter guest.

Validation covered 424 Rust CPU, JIT, MMU, platform, machine and system tests plus 42 separate native JIT tests. A standalone benchmark marked ignored by the native suite was skipped. All 23 app tests passed, including large disk overlays. Browser checks included the hardware WebGPU kernels, separate window and background motion, device loss, software fallback, unchanged base-file timestamps and one local HTTP request.

### Earlier browser build with indexed address invalidation

The following measurements use a fresh Chromium process, four WebAssembly cores and the same local Interactive checkpoint at 640 × 1384. Clock is suspended in this checkpoint. The two timing targets require new guest pixels less than ten seconds after each action. The animation test measures distinct WebGPU layer images between the first and last layer draws, including any pauses between them. The 15 FPS target applies in both directions. A normal guest frame still ends the layer presentation.

| Test | Reopen Clock | Swipe Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| Screen capture | 14.905 s | 17.213 s | 51.2 FPS | 15.8 FPS | 3.950 s |
| Integration run | 15.767 s | 17.201 s | Unmeasured | Unmeasured | Unmeasured |
| Launcher performance check | 13.947 s | 9.042 s | 54.3 FPS | 25.7 FPS | 2.085 s |

In the launcher check the return and both layer rates met their thresholds. Reopening Clock still exceeded ten seconds. The median of the three runs was 14.905 s to Clock and 17.201 s to Home. These samples do not establish a repeatable sub-ten-second return. All three used the original four-core Interactive checkpoint.

The screen capture recorded 577 RenderBox color-matrix submissions, 20 new SwapEnd frames and a 1.97 ms median from worker submission to completed GPU presentation. The first opening motion started 6.52 s after the tap and closing motion started 2.12 s after the swipe. The Clock capture shows that some tab labels are clipped. The guest also terminated a Stocks widget process during this run.

A separate three-cycle test kept one browser process and guest running. It used the same checkpoint and a four-second pause on Home between trials. Median reopening took 16.678 s and returning took 15.123 s. About 8.5 to 11.8 billion instructions ran across all four guest cores between a tap and the first matching Clock frame. The total includes background services.

| Cycle | Reopen Clock | Swipe Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 16.678 s | 10.516 s | 57.0 FPS | 20.2 FPS | 2.868 s |
| 2 | 18.654 s | 15.123 s | 55.2 FPS | 18.0 FPS | 2.867 s |
| 3 | 14.951 s | 17.616 s | 57.6 FPS | 15.9 FPS | 4.217 s |

A longer idle period did not reliably reduce work. A separate checkpoint made after the icon service settled restored correctly but took 27.805 s to reopen Clock and 23.905 s to return. The launcher does not use this checkpoint.

The isolated page-invalidation test executes 65,536 ARM64 TLBI instructions per timed sample. The median of seven samples fell from 32.3 ms before the memory-management changes to 12.8 ms in this build. A separate randomized CPU test compares the indexed lookup with a full scan across 8,192 operations including block mappings, address spaces and snapshot restore. The threaded browser build allocates 1.5 MiB more jump-cache storage per core than the original 32,768-entry configuration, plus indexing overhead.

### Earlier RenderBox and ARM64 tests

These are two measurements of the same HTML in separate Chromium processes with the four-core Interactive checkpoint at 640 × 1384. Each launch reopens a suspended Clock app. The capture checks the outgoing and incoming screens visually as well as sampling the canvas. The launcher test uses the same input sequence and enforces all the targets in one run.

| Run | Reopen Clock | Return Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| Screen capture | 15.600 s | 18.626 s | 53.7 FPS | 15.9 FPS | 4.218 s |
| Launcher check | 15.542 s | 19.149 s | 52.9 FPS | 11.1 FPS | 5.267 s |

Both runs missed the ten-second target in each direction. Layer rates count distinct canvas samples over the active animation interval. They exclude the delay until motion starts and the time waiting for the final guest frame. In the launcher test the first visible motion took 6.51 seconds on opening and 2.03 seconds on closing. The guest then needed another 6.40 and 9.75 seconds respectively after the last layer draw. The median time from posting a complete SwapEnd frame to GPU completion was 2.00 ms across 18 frames. These are small samples under variable host load.

The capture submitted 575 RenderBox matrices and the launcher run submitted 532. A submission can still fall back to Wasm. A separate instrumented session checked 402,472 live pixels in 57 jobs against the ARM64 reference with no differences. Another diagnostic left the original PACGA signal path enabled and compared 87,674 completed guest results with the fast implementation. All matched. Diagnostics recorded aggregate counts and are absent from this build.

The browser ARM64 test runs 65,536 iterations of an FP16 reciprocal square root refinement. The median of seven timed samples fell from 39.5 ms in the previous release to 5.5 ms with the helper. The same test checks both output vectors. This measures a short instruction sequence in isolation. It does not predict an equivalent app launch improvement.

### Earlier Core Animation and kernel work

This experiment uses the warmed Home checkpoint with a suspended Clock app, the compact display, four ARM64 workers and fresh desktop Chromium processes. Each run taps the same Clock icon and waits four seconds after a readable World Clock frame before using Swipe up. The timing starts at input. The first matching new guest surface after GPU completion ends it. The launch screen and interpolated frames cannot complete either measurement.

The isolated kernel-mode test checks a sequence of eight paired integer stores, four vector loads, four vector stores and eight paired integer loads. It verifies all 16 output registers both within one page and with the loads or stores crossing a page boundary. On this Mac the median time per 65,536 iterations was 2.7 ms before pair grouping and 1.1 ms with grouping. The measurements used eight timed samples per build. This loop covers just one portion of the emulated workload.

The following measurements used the release HTML. The animation rates count different hashes of a downsampled canvas from the first to the last GPU-completed layer draw during the interaction. They can include long pauses between stages of a gesture. They exclude the wait for the first layer update and for the final guest frame. They are neither guest FPS nor a measurement of every frame reaching the physical display. Readbacks introduce overhead.

| Run | Reopen Clock | Return Home | Opening layers | Closing layers |
| --- | ---: | ---: | ---: | ---: |
| Screen capture | 23.531 s | 39.103 s | 47.6 FPS | 9.3 FPS |
| Launcher check | 58.850 s | 38.656 s | No matching animation | 29.0 FPS |

For the first run, motion began 11.69 seconds after the tap and 3.82 seconds after Swipe up. The compositor showed 123 distinct opening frames over 2.56 seconds. During the return it showed 149 over 15.90 seconds, with a gap of 11.73 seconds. The finished guest display arrived about 19.4 seconds after the last of those frames. Median SwapEnd transport and presentation took 2.58 ms. The launcher check under heavy CPU contention produced no extra opening frames. It recorded 117 distinct closing frames with a maximum gap of 0.57 seconds. The first appeared 20.65 seconds after the swipe. The targets of under 10 seconds per interaction and 15 FPS in both directions have not been reached together.

The build passed 412 Rust tests and 20 component tests. In Chromium, the launch and return checks classify the new guest surfaces independently of the layer pass. The test checks input-file timestamps and restricts page traffic to the loopback document. The display tests also cover the transition to Canvas on device loss, cancelling motion on a swap and reduced motion.

The earlier build had medians of 21.518 s for Clock and 25.406 s for Home in separate tests. The one-minute host load average was about 20 during the first run and exceeded 80 during the launcher run on a Mac with 16 logical CPUs. A separate compilation on the Mac was active during part of testing. The measurements do not establish an end-to-end speedup or a sustained frame rate. A separate trial of a scheduler that slowed other virtual cores took 47.5 s to return Home, so that policy is excluded.

An earlier diagnostic run without the range index visited roughly 304 million software TLB entries on the sampled core. A run with the index visited about 18 million. A comparison of the banked and single kernel caches showed roughly 2 million versus 24 million evictions on root switches. These counters cover different runs with different amounts of guest work. They describe the cache mechanisms and cannot predict app latency.

### Earlier browser graphics comparison

The previous build, the initial QuartzCore translation and the release with row reuse all ran in fresh Chromium processes on the same Apple Silicon Mac. All trials used four Wasm CPU workers, WebGPU at 640 × 1384 and the same private checkpoint. Clock had run before the save. Times start at the tap or swipe and end at GPU queue completion for the first matching guest frame. The four-second hold before the swipe is excluded.

The first two builds ran in pairs. The earlier build ran first in trials 1 and 3. The last three trials measured the release separately, after revising the sampler. Trial 3 of the release used the packaged launcher logic and captured both screens. Each run used one local page request. Only one benchmark guest ran at a time.

| Trial | Previous Clock | Previous Home | Initial Clock | Initial Home | Release Clock | Release Home |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 21.77 s | 25.42 s | 21.49 s | 26.76 s | 23.76 s | 25.41 s |
| 2 | 24.78 s | 12.96 s | 20.93 s | 25.39 s | 21.52 s | 26.45 s |
| 3 | 22.23 s | 23.82 s | 19.98 s | 28.03 s | 21.27 s | 24.78 s |
| Median | 22.23 s | 23.82 s | 20.93 s | 26.76 s | 21.52 s | 25.41 s |

The median wait to reopen Clock was 3.2% shorter than before this graphics change. The wait to return Home was 6.7% longer. The large spread, the small sample and the separate follow-up runs limit what can be inferred about real-world speed. Neither interaction is close to real time. These results cover a warm app and a single swipe, with no cold-launch estimate.

| Trial | Previous GPU pixels | Release GPU pixels | Release pixels from cache | Release swap delivery, median |
| --- | ---: | ---: | ---: | ---: |
| 1 | 7,550 | 57,968 | 15,112,932 | 1.83 ms |
| 2 | 6,053 | 61,417 | 14,730,021 | 1.85 ms |
| 3 | 6,829 | 59,944 | 11,337,784 | 1.87 ms |
| Median | 6,829 | 59,944 | 14,730,021 | 1.85 ms |

GPU pixels count completed WebGPU image operations, excluding display presentation. Each draw counts its output samples, including repeated draws at the same location. The cache column is the last available worker sample and counts only outputs copied from verified previous GPU results. Most small draws ran in Wasm. Swap delivery measures the interval from a worker posting the finished surface to GPU queue completion. It excludes time spent waiting for the guest to produce the surface.

### QuartzCore and vImage checks

The graphics test runs the real shared-buffer protocol from two browser workers. It compares color and mask spans with an independent weighted-sum reference, checks all 63,488 finite half encodings and checks conversion at all halfway values between adjacent finite halves of either sign. It also covers oversized and unknown jobs, GPU channel shutdown and timeout recovery.

The isolated Wasm tests verify 1,048,295 source-over pixels, all 65,536 pairs of interpolation weights, half conversion, rounding and exception handling. In 2,520 generated spans with forward, reverse and clamped coordinates, the two-row sampler made 979,550 source reads for 3,924,000 neighbor pairs. All sampled bytes matched uncached reads. This is a count of fetch calls in a test workload. It does not measure application latency.

An instrumented development build sampled 1,578 calls during a Clock round trip. It computed the translated result, let the original ARM64 routine write the destination and compared the result and floating-point status on return. All 1,096,572 bytes and all sampled status values matched. The workload exercised five of the six QuartzCore routines and the new vImage pack operation. Separately, a browser test compared all six original QuartzCore routines with WebGPU on 24 generated spans, including affine masks. Every byte matched. These local comparisons used the prepared system's routines. No guest code is distributed with the tests.

### Earlier ARM64 JIT comparison

Each pair ran the previous direct graphics build first and this JIT build second, one at a time in fresh Chromium processes on the same Apple Silicon Mac. Both restored the same four-core Home Screen checkpoint at 640 × 1384. Clock had run before the save. The timer stops at the first matching guest frame after WebGPU queue completion. It excludes the four-second hold before the swipe. Each run required a live SwapEnd surface, both vImage command types, unchanged input modification times and only the initial local page request.

| Pair | Previous Clock | Previous Home | New Clock | New Home |
| --- | ---: | ---: | ---: | ---: |
| 1 | 26.86 s | 28.51 s | 27.96 s | 31.69 s |
| 2 | 29.59 s | 28.11 s | 23.39 s | 18.68 s |
| 3 | 24.52 s | 29.95 s | 25.77 s | 25.90 s |
| Median | 26.86 s | 28.51 s | 25.77 s | 25.90 s |

Median waits fell by 4.1% for reopening Clock and 9.2% for swiping back Home. These are small-sample observations. The new build was slower on both operations in the first pair and slower for Clock in the third. The workloads are still far from real time. These measurements do not predict the first launch of a new app. On the new build, the three median times for delivering a posted swap to the GPU were 2.04, 2.00 and 1.86 ms. They exclude the work iOS does before it posts the frame.

The isolated ARM64 test changes TTBR0 between groups of 16 stores and loads. It retires 16,000,005 guest instructions in the single-core browser engine and checks the final PC, loop counter, values and sum. In a paired run, both versions returned the correct values. Each type of slow memory callback fell from 2,559,985 to 160,000. Median elapsed time per two million instructions over seven timed samples fell from 22.0 to 5.5 ms. This measures a tight copy loop. Real launches also involve many other guest services, scheduling and software rendering.

A separate drag test sent 30 events on each build. Median browser-to-worker handoff was 0.245 ms before and 0.300 ms after. This interval ends before iOS processes the gesture. An additional check using the one-shot launcher restored a Home frame in 5.34 seconds. A separate launcher round trip reached Clock in 22.54 seconds and Home in 25.11 seconds, with a 1.85 ms median delivery time across 25 direct swaps. These checks are outside the paired comparison.

### Earlier direct graphics measurements

The guest still takes tens of seconds to open an app and return Home. This test shows that the new commands work. It does not establish a consistent end-to-end speedup. The previous build and release build used the same private four-core checkpoint and display size on the same Mac, each in a fresh Chromium process.

| Trial | Reopen World Clock | Swipe back to Home |
| --- | ---: | ---: |
| Previous WebGPU display | 30.5 s | 30.7 s |
| Direct graphics, visual check | 27.1 s | 33.3 s |
| Direct graphics, launcher check | 23.9 s | 25.3 s |
| Direct graphics, delivery measurement | 24.9 s | 25.6 s |

During the visual check, the first Home image came over the guest panel in 6.0 seconds. The following 26 swaps reached WebGPU directly, with zero reported panel fallbacks. At the end of the run the guest had used 22 GPU compute calls and 316,757 local Wasm image operations. The two vImage operations were typically narrow strips. The GPU handled every direct swap, while synchronous image readbacks were too costly for most strips.

In the delivery measurement, the median from posting a direct swap in the VM worker to GPU queue completion was 1.91 ms across 20 frames, with a 95th percentile of 3.35 ms. This includes the worker-to-page handoff, upload, shader, test instrumentation and completion callback. It excludes the guest’s drawing work, copying the guest surface into the packet, waiting for the worker to forward it and monitor scanout. This timing is only the last stage of the frame.

Background activity, app state and guest scheduling cause substantial variability. An earlier display-only prototype reached Clock in 21.7 seconds and returned in 24.9 seconds. Development runs with compute translation ranged from 28.1 to 35.8 seconds for Clock and 28.2 to 41.0 seconds for Home. One of those runs overlapped a build. Use repeated trials to evaluate any proposed improvement.

The Clock test opens a previously launched app from the compact Home Screen. Each trial starts a fresh Chromium process, restores the same four-core checkpoint and taps the Clock icon. It waits for the readable World Clock frame, waits four seconds, then sends a timed swipe up. The timing ends when a frame matches the target colors. The GPU test also waits for completion of the submitted GPU work. Display scanout is outside the measurement. Earlier experimental builds included one run that stayed on the Home Screen after the tap. Host load, guest services and compilation can change results substantially.

The browser graphics tests compare GPU results against a reference for 295,696 source-over pixels across two workers and all 63,488 finite half values per worker. They also check odd input lengths, an unavailable or stalled GPU, padded BGRA and half-float images, screen resizing and device loss. A separate local comparison of the Wasm routines covered 1,048,295 pixels across 16 widths, including saturation flags and row tails, and every finite half value.

### Earlier ARM64 measurements

The preceding build used WebGPU for presentation. Across three previous trials, Clock opened in 23.8–25.3 seconds and Home returned in 25.2–29.9 seconds. Background workload varied across sessions.

In a separate threaded Chromium test, 262,144 atomic increments followed by a short spin produced the correct counter in both builds. The previous engine ran 737,808 instructions in the JIT and took 96.8 ms. The revised engine ran 999,935 in the JIT and took 8.6 ms. These timings cover one run each. The single-core register loop also verified the vector-base alignment mask and the read-back values of the fault registers. These isolated loops exercise the changed code paths. They cannot predict the speedup for an iOS application.

### Earlier interactive tests

The interactive build is still much slower than a physical phone. These are elapsed times from a local four-core Chromium test with a single active guest. Each build started in a fresh browser from the same saved Home Screen. Clock had previously been opened and sent to the background. The original build used a copy with the new translation hints removed. The saved machine bytes and disk pages were verified identical.

| Event | Earlier build | Interactive build |
| --- | ---: | ---: |
| Restore to first Home frame | 5.1 s | 5.1–5.3 s |
| Tap to readable World Clock | 35.2 s | 26.2–26.5 s |
| Swipe up to Home grid | 44.6 s | 24.9–33.1 s |

A separate out-and-back drag produced 30 pointer events per build. The median time from the browser posting an input message to its receipt in the emulator worker fell from 30.84 ms to about 0.3 ms. This measures a single part of the input path. It excludes guest input processing, rendering and presentation.

The app timings use the first matching guest frame painted on the canvas. Clock's black or white launch screen does not count. The Home frame is the point at which the app grid is visible again. Browser scheduling, guest load and JIT warmup can change these times considerably. The earlier column shows one run. The interactive column shows the range over two runs. Background CPU load was not controlled. The guest still has to execute billions of ARM instructions, handle virtual memory and draw the screen in software.

Using the original Home checkpoint, with Clock unopened, the same full-brightness World Clock frame took 104 seconds in the earlier build and 76 seconds in the interactive build. The earlier test overlapped other benchmark work, so these two values only illustrate first-launch cost. Settings, which had not been opened in the warmed checkpoint, first showed its title and account panel 72 seconds after tapping. Text wrapped heavily and overlapped the search field on this compact screen. Opening an app before saving the new checkpoint can improve its next launch. Other apps can take longer or fail to launch. A checkpoint keeps the state of all apps at the time of saving. The base system files are unchanged.

### Cold boot and previous boot tests

A development build with the startup changes reached the compact Home Screen from disk in about nine minutes on this Mac. The browser displayed the Lock Screen after a wake event and accepted a swipe. Some icons were still placeholders. This was a separate run before the last graphics changes. Its one page request and unchanged disk modification times were verified on shutdown. The launcher continues to use the existing settled checkpoint for the interactive measurements.


Local tests used Carryseed 0.1.5 with a prepared iPhone OS 27.2.1 system (24B156), an Apple Silicon Mac and desktop Chromium. In compact mode, a four-core run produced the first live frame after about 162 seconds. The earlier single-core build took about 290 seconds. Restoring the four-core boot logo from a 769 MiB checkpoint took 5–8 seconds in separate tests. Both tuning runs reached the Lock Screen. After waking and swiping up, the continuous four-core cold run reached the first Home Screen in about 44 minutes, including manual checks and saves. A fresh browser restored the first 1.6 GiB Home Screen checkpoint in about nine seconds. Some icons were still loading at that point. All 15 app icons and all four dock icons were visible by minute 58. A 1.84 GiB private checkpoint of this fully drawn Home Screen restored its first frame in 6.5 seconds using the Mac launcher. In a separate restored run, a tap on Clock opened World Clock in roughly two and a half minutes. The compact screen can clip text or controls. On a separate Lock Screen checkpoint the Swipe up control took about two minutes to show the grid under load. These are elapsed times on one machine. Guest time can advance far more slowly.

The two iOS tools exited with code 0. The browser check verified the originals' modification times, drag and drop, pause and resume, zero HTTP requests in file mode and one in launcher mode. The stress test exercised 576 MiB of private writes. The live guest reached 591 MiB and kept running. The tests used real browser execution throughout. Separate offline QEMU/HVF diagnostics compared timing and icon loading in temporary overlays. No native VM, native snapshot or display stream participates in the browser app.

On this compact display the Weather and Calendar widgets can be blank or unavailable and some Clock labels are clipped. The guest has no Metal device, Internet bridge, audio playback, raw IPSW importer or IPA installer. The CPU implements a subset of later ARM extensions and approximates address authentication for Carryseed's key-disabled configuration. Individual services can fail. The serial console helps distinguish service startup, a listening display and a guest crash.

## Build and test

This build uses Node 24, npm and the Rust nightly of 2026-10-25 with rust-src. The included build script overrides the older upstream toolchain pin. In the extracted directory run

```sh
rustup toolchain install nightly-2026-10-25 --profile minimal --component rust-src
LARGE=1 ./build.sh
```

This creates Tabphone.html beside the launcher and runs the component tests. LARGE enables the optional capacity test. Run `node app/check-pixels.mjs` to test the Wasm graphics routines without a guest or GPU. It builds an isolated test module under `Vetro/target` with the same Rust toolchain. The additional browser test uses a local Chromium executable and a directory with the three input filenames.

```sh
export CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node app/check-display.mjs
node app/check-arm64.mjs Tabphone.html
node app/check-browser.mjs Tabphone.html /path/to/inputs
```

BOOT=1 waits for launchd, FRAME=1 waits for a guest frame and RESUME=/path/to/Tabphone.tps tests restoring. For parallel execution use the one-shot localhost URL printed by `./Open\ Tabphone.command --serve-test` as the first argument within 60 seconds. The automated test checks pixel delivery. Determining the content of a frame requires visual verification.

The display check requires a hardware WebGPU adapter. The sampling checks cover every finite half-precision component and additional rows of different widths. For the compute comparison, use a fresh launcher URL and run `node app/check-blend.mjs "$LOOPBACK_URL"`. For the RenderBox test, run `node app/check-matrix.mjs "$LOOPBACK_URL"` with another fresh URL and stable Rust installed. It builds a test oracle from Vetro’s ARM floating-point model and compares GPU output words and per-pixel flags. Run `node app/check-tint.mjs "$LOOPBACK_URL"` on another fresh URL to check the BGRA8 transform and its retry path. These checks use generated data only.

The ARM64 check uses the single-core browser engine. It includes PC-relative SIMD loads, cold and translated integer flag operations, inverse square root estimates and a pair of kernel tests that invalidate the current page or its neighbor. It verifies exception registers and the exact sum of 2,560,000 copy operations with repeated TTBR0 changes. To verify the threaded atomic path without guest files, run the launcher with `--serve-test` and pass the printed URL to `node app/check-atomics.mjs "$LOOPBACK_URL"`. The test uses a memory page accessed only by LDADD, checks for exactly 262,144 increments and reports the number of instructions run by the JIT. For the Rust system tests, run the following from `Vetro`. The system probe checks the interpreter and JIT against the bundled QEMU reference, with the exact ID word adjusted for Tabphone’s existing LSE extension. It also compares branch outcomes, instruction counts and exception registers.

```sh
export RUSTUP_TOOLCHAIN=nightly-2026-10-25
cargo test --locked -p vetro-isa-tests --test system_probe
cargo test --locked -p vetro-machine --lib cold_fetch
```

To reproduce the interactive benchmark on the tested compact Home Screen, check first that Clock is at 60% of the width and 42% of the height. The test taps there, looks for the dark World Clock view, waits four seconds and sends Swipe up. It identifies frame candidates by pixel colors specific to this layout. A different app, wallpaper, icon position, appearance or system version can invalidate the result. Inspect the screen separately when adapting the test. The timer for the worker message is independent of the framebuffer measurements. The test does not save guest images or a checkpoint.

```sh
node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

Run the stricter timing check on the settled checkpoint with a fresh launcher URL. It currently reports failures.

```sh
REALTIME=1 WEBGPU=1 CYCLES=3 node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

This checks all three cycles, including the first after resume. The first matching layer change must affect at least 20 sampled pixels outside the status and gesture bars and finish in under 250 ms. A darkening confined to the Clock icon is recorded separately when visible. Only a direct guest swap matching the destination can finish the two-second reopen or one-second return. The animation test requires at least 60 distinct frames per second with no gap over 25 ms between changed samples. The test samples a downscaled canvas on GPU queue completion. It cannot verify physical display scanout. Look at the reported first and last delays as well as the rate between them.

To check the previous milestone, start another fresh launcher URL.

```sh
MILESTONE=1 WEBGPU=1 CYCLES=3 node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

This checks both interaction times, both layer frame rates, WebGPU, delivery of direct swaps and GPU source-over work. For additional graphics coverage run `DIRECT=1 WEBGPU=1 RENDER=1 MATRIX=1 TINT=1 HALF_SPANS=1` on the earlier Interactive checkpoint. It exercises more effects. For example, a settled run passed the timing thresholds in 7.715 and 6.184 seconds but failed the additional coverage check because no half expansion ran on WebGPU. All coverage assertions still apply in that mode.

Add `CYCLES=3` to test three complete round trips in one browser session. The test waits four seconds on Home between taps and reports individual cycles and median wall times. With `MILESTONE=1` every cycle has to meet every target. The guest CPU work estimate uses the nearest previous worker samples and can miss part of the interval. Use a current build to exclude idle core shares. It does not affect the wall-time or frame-rate tests.

Set `LAYERS=1` in the direct WebGPU test to hash 100 × 216 canvas samples and report distinct images, average rate and longest gap from first to last GPU completion separately for opening and closing. The test checks for at least 15 FPS in both directions. Readbacks add work. A missed layer match or long pause can fail this optional performance test.

Set `WEBGPU=1` to require the GPU backend. Set `DIRECT=1` for the tested multi-core configuration to also require a live surface ID, GPU submissions for vImage blending and expansion and direct swap delivery. Set `RENDER=1` together with `DIRECT=1` to require WebGPU color resampling, mask sampling and half packing, and to print the most recent cache counters. Set `MATRIX=1` with `DIRECT=1` to additionally require RenderBox matrix submissions. Use `TINT=1` and `HALF_SPANS=1` with `DIRECT=1` to require both additional QuartzCore pipelines. Set `DRAG=1` for the separate pointer handoff test. It sends a continuous drag below the icon grid, then prints the event count and median. Use a fresh loopback URL for each run.

The Vetro directory contains the Rust workspace and JS files used for this build. The separate changes.patch records the modifications against the pinned upstream tree. Application source lives in app. The standalone HTML is assembled by app/build.mjs.

## Attribution

Modified 15 December 2026. Vetro copyright © 2026 Lucian Medrihan (https://github.com/1vcian/Vetro). The emulator and this integration use AGPL-3.0-only. See LICENSE and Vetro/NOTICE. Changes include Core Animation presentation, kernel translation caches, Wasm register passing, large-disk offsets on wasm32, WebGPU image processing and direct IOSurface presentation, per-core translation hints, in-place register transfer, translated exception register accesses, scalar LSE atomics with checked translation refill in the parallel JIT, jump cache indexing, translation hints, prioritized input handling, support for the guest's arm64e execution mode, scalar and vector half-precision floating point, worker-owned virtual disks, multi-core support for these disks, checkpoint streaming and a new browser frontend. This package contains no Carryseed or iDroid binaries. Independent of Apple, Carryseed and iDroid.
