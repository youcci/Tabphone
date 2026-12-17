## Gesture and launch timing

The [experimental source](Tabphone-experimental-source.zip) contains the tests and instrumentation for these separate builds. Each row represents one fresh ARM64 Chromium session using eight CPUs, a normal clock, a 60 Hz display request, a 65,536-instruction JIT threshold, hardware ASTC and word-based cache checks. Each session checked the guest glass shaders, opened Clock, switched to Stopwatch, reopened Clock four times, opened Settings, pulled down Control Center and returned Home. None modified the sizes or modification times of the input images.

| Trial | Home with wallpaper | First Clock | Median Clock reopen | Median swipe Home | Best 5 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Instrumented baseline](Tabphone-timeline-baseline.json) | 117.92 s | 6.12 s | 1.67 s | 1.81 s | 13.4 updates/s |
| [Metal resource batches](Tabphone-metal-batches.json) | 114.33 s | 6.33 s | 1.62 s | 1.65 s | 14.2 updates/s |
| [Batches and ARM64 clock entry](Tabphone-mach-clock.json) | 142.76 s | 6.29 s | 1.67 s | 1.67 s | 13.6 updates/s |

The table measures time to screen recognition in the interaction test. The browser also tagged the arriving frames independently. Over five returns from Stopwatch, the median time to the first matching Home frame was 1,542 ms before batching and 1,472 ms with batching. The median number of Metal messages in those intervals fell from 1,129 to 780. The browser took a median 0.52 ms from receiving a frame to submitting it to the canvas in the batched run. This excludes physical scanout.

Carryseed's SubmitBatch command lets the browser accept several resource operations in order in one request. The last telemetry sample in the batched run counted 16,187 operations in 3,491 batches. The additional clock experiment passed its 64 in-guest comparisons, but did not improve launch time consistently. A wallpaper process exited with signal 9 during that boot. The wallpaper was visible by the Home check. Workload and timing vary, and these single runs do not establish a general speedup. The website preview remains unchanged.

