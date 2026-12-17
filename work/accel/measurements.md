### Core Image and ARM64

These are two measurements of the same HTML in separate Chromium processes with the four-core Interactive checkpoint at 640 × 1384. Each launch reopens a suspended Clock app. The capture checks the outgoing and incoming screens visually as well as sampling the canvas. The launcher test uses the same input sequence and enforces all the targets in one run.

| Run | Reopen Clock | Return Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| Screen capture | 15.600 s | 18.626 s | 53.7 FPS | 15.9 FPS | 4.218 s |
| Launcher check | 15.542 s | 19.149 s | 52.9 FPS | 11.1 FPS | 5.267 s |

Both runs missed the ten-second target in each direction. Layer rates count distinct canvas samples over the active animation interval. They exclude the delay until motion starts and the time waiting for the final guest frame. In the launcher test the first visible motion took 6.51 seconds on opening and 2.03 seconds on closing. The guest then needed another 6.40 and 9.75 seconds respectively after the last layer draw. The median time from posting a complete SwapEnd frame to GPU completion was 2.00 ms across 18 frames. These are small samples under variable host load.

The capture submitted 575 Core Image matrices and the launcher run submitted 532. A submission can still fall back to Wasm. A separate instrumented session checked 402,472 live pixels in 57 jobs against the ARM64 reference with no differences. Another diagnostic left the original PACGA signal path enabled and compared 87,674 completed guest results with the fast implementation. All matched. Diagnostics recorded aggregate counts and are absent from this build.

The browser ARM64 test runs 65,536 iterations of an FP16 reciprocal square root refinement. The median of seven timed samples fell from 39.5 ms in the previous release to 5.5 ms with the helper. The same test checks both output vectors. This measures a short instruction sequence in isolation. It does not predict an equivalent app launch improvement.

