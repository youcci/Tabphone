### Browser graphics comparison

These paired tests ran in fresh Chromium processes on the same Apple Silicon Mac. Both versions ran four ARM64 workers and WebGPU at 640 × 1384 with the same private checkpoint. Clock had been opened before the save. The new build ran second, first and second respectively in the three pairs. No tests shared a running guest. The intervals start with the tap or swipe and end with the first matching guest frame after GPU queue completion. The four-second hold before the swipe is excluded.

| Pair | Prior Clock | Prior Home | New Clock | New Home |
| --- | ---: | ---: | ---: | ---: |
| 1 | 21.77 s | 25.42 s | 21.49 s | 26.76 s |
| 2 | 24.78 s | 12.96 s | 20.93 s | 25.39 s |
| 3 | 22.23 s | 23.82 s | 19.98 s | 28.03 s |
| Median | 22.23 s | 23.82 s | 20.93 s | 26.76 s |

SUMMARY

The browser counted 7,550, 6,053, 6,829 pixels in completed WebGPU image operations on the prior build, in trial order. The new build counted 57,877, 62,212, 56,907. These counts exclude full-screen presentation. In addition, the last available worker samples recorded 16,100,533, 13,926,835, 14,548,791 pixels copied from previously computed GPU results. Reused pixels are counted once per draw. They do not represent new GPU computations or distinct screen pixels. Most small calls still ran locally in Wasm.

The medians from direct swap posting through GPU completion were 1.86, 1.86, 1.87 ms on the new build. This measures delivery after the guest submits the surface. It excludes the much longer wait for the guest to run the app and produce the frame.

