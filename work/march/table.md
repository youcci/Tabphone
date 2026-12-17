The stricter test still fails. On this Mac two fresh Chromium sessions ran three Clock round trips each. Both used the same four-worker Wasm engine, hardware WebGPU, a 640 × 1384 display and a saved Home Screen with Clock suspended. Run A also logged guest metrics and motion samples. Run B used the release HTML and the standard measurement script. They measure app reopening from a checkpoint. Other apps and first launches may take longer.

Only a matching guest image ends each action. Response means the first visible motion of the matching layer. The gaps are the longest intervals between changed animation frames. The rates exclude waiting for the first layer and the subsequent guest swap.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A1 | 7.753 s | 3.895 s | 2576 ms | 1269 ms | 60.00 | 60.06 | 17.9 ms | 20.4 ms |
| A2 | 6.166 s | 3.785 s | 1889 ms | 1153 ms | 60.02 | 60.07 | 17.3 ms | 24.6 ms |
| A3 | 5.252 s | 3.609 s | 1522 ms | 1086 ms | 60.03 | 60.06 | 17.4 ms | 18.1 ms |
| B1 | 7.304 s | 5.231 s | 2336 ms | 1183 ms | 59.50 | 58.63 | 35.4 ms | 63.8 ms |
| B2 | 4.170 s | 4.837 s | 1335 ms | 968 ms | 60.04 | 60.07 | 18.5 ms | 20.6 ms |
| B3 | 4.165 s | 4.515 s | 1251 ms | 849 ms | 59.94 | 59.44 | 18.4 ms | 34.5 ms |
| Median | 5.709 s | 4.205 s | 1705 ms | 1120 ms | 60.01 | 60.06 | 18.2 ms | 22.6 ms |

Run A passed all six animation checks. Run B missed at least one refresh. Across both runs, 8 of 12 animations passed both the 60 FPS and 25 ms checks before rounding. After the last opening layer draw, Clock still took a median 2.80 seconds to appear. High frame rates during motion do not establish that the app accepts input at that rate.

A separate profiling run covered the first 2.6 seconds after the tap. Of the sampled non-idle time, only about 0.1% was in the previously identified QuartzCore rendering address range. The rest included ordinary guest code, kernel work, dispatch and translation. This sample covers a subset of graphics routines. It suggests investigating the path from input through SpringBoard and backboardd before the first animation transaction.

In single-core Chromium loop tests against the previous release, median time for the two-million-instruction copy loop went from 2.20 to 1.60 ms. For 65,536 iterations the FP32 estimate went from 2.30 to 1.20 ms and the repeated-lane FP16 refinement from 5.40 to 4.60 ms. These are isolated loop tests.

Validation passed for 416 Rust library and system tests, 42 native JIT tests and 28 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. The display checks exercised WebGPU and software fallback. The pixel comparisons covered 1,048,295 source-over pixels, all 65,536 pairs of 8-bit interpolation weights and 63,488 finite half conversions. The interaction test saw only the one loopback page request and the original guest files kept their timestamps.
