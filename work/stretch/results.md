This build uses four browser workers and hardware WebGPU on the 640 × 1384 display. The test reopens an already suspended Clock on a settled Home Screen. These results do not cover cold boot or first launch of other apps.

The stricter test still fails. It timed input through a guest image matching World Clock or the Home grid, with per-frame canvas sampling enabled. The response columns show the first visible motion of the matching layer. The two gap columns show the longest intervals between changed animation frames.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 8.109 s | 4.160 s | 2585 ms | 1334 ms | 60.04 | 40.88 | 18.3 ms | 434.5 ms |
| 2 | 5.072 s | 5.527 s | 1469 ms | 1101 ms | 60.12 | 60.05 | 17.9 ms | 18.8 ms |
| 3 | 5.349 s | 5.318 s | 1489 ms | 1203 ms | 60.00 | 59.61 | 18.7 ms | 33.1 ms |

The median was 5.35 s to Clock and 5.32 s to Home. On the second tap a guest image showed the icon dimming at 295 ms. The test could not distinguish a press image on the other two taps. The first cycle still had a long pause on the return. The third opening rate rounded to 60.00 but fell just below the threshold before rounding. Even after the last layer draw, the corresponding Clock image took another 2.39 to 3.74 seconds. A 60 FPS interval does not mean the phone accepts actions at that rate.

A second, fresh session using the earlier benchmark passed all three cycles. Reopening took 6.643, 4.619 and 4.697 seconds. Home took 5.895, 5.134 and 5.194 seconds. The median rates during motion were 60.07 FPS opening and 59.59 FPS closing. The median from worker post to GPU completion was 1.86 ms across 90 swaps. Different schedules and the stricter benchmark’s extra readbacks affect timings. The slower Interactive checkpoint exercised 203 blends, 55 resamples, 20 masks, 10 expansions, 6 packs and 471 matrices. That run took 14.386 s to Clock and 13.389 s to Home.

In the single-core Chromium checks against the previous release, median time for the two-million-instruction copy loop went from 2.20 to 1.60 ms. For 65,536 iterations the FP32 estimate went from 2.30 to 1.20 ms and the repeated-lane FP16 refinement from 5.40 to 4.70 ms. These are isolated loop tests. System checks passed for 415 Rust library and system tests, 42 native JIT tests and 28 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. The display checks exercised the WebGPU and fallback paths. The original guest files kept their timestamps. The interaction test saw only the one loopback page request.
