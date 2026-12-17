### Settled Home Screen and WebGPU layers

On this Mac the new default checkpoint met the interaction targets in three successive cycles in one newly started Chromium process. The test used the compact 640 × 1384 display, four ARM64 cores and hardware WebGPU. The page resumed the same guest for all three cycles. It waited two seconds after the first Home frame, then four seconds between actions. The thresholds are below 10 seconds for each action and at least 15 FPS for each layer animation.

| Cycle | Reopen Clock | Swipe Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 6.505 s | 7.046 s | 48.9 FPS | 24.5 FPS | 0.550 s |
| 2 | 5.459 s | 3.397 s | 55.0 FPS | 34.2 FPS | 0.450 s |
| 3 | 6.162 s | 5.646 s | 57.0 FPS | 33.2 FPS | 0.633 s |
| Median | 6.162 s | 5.646 s | 55.0 FPS | 33.2 FPS | 0.550 s |

Only an actual guest image matching the World Clock view or the Home grid can end an action. The WebGPU rate counts distinct canvas samples between the first and last layer draws. The guest itself renders fewer frames. In cycle 1 the first visible motion took 3.25 seconds after tapping and 1.27 seconds after swiping. The final Home frame arrived 4.80 seconds after the last interpolated draw. Across the three cycles the worker forwarded 111 direct swaps. Median time from the worker post to GPU completion was 1.90 ms. In a separate fresh launcher session, captures confirmed the correct screens at 7.338 and 4.397 seconds, with layer rates of 51.3 and 31.5 FPS.

The biggest change to the workload was letting the guest finish background widget work. In a separate Chromium session we resumed Home, left the guest running for 168 seconds, opened Clock, swiped Home and saved again after another 6.2 seconds. That first round trip took 8.524 and 7.030 seconds. Nothing in the launcher replays those actions. The private TAB3 save is 1,645,331,782 bytes. The base images are unchanged. Timings depend on the guest state, the browser, and the host. This measures a suspended Clock app. Cold launches, arbitrary apps and a fresh system boot have different costs. An earlier build lost a CPU worker in a longer idle experiment after about 12½ minutes. The cause was not established. Save a private checkpoint before leaving a session running unattended.

A separate comparison in Chromium used 65,536 iterations per sample and checked the exact ARM64 results. The median for a cold integer loop fell from 9.6 to 8.1 ms. The two-lane FP32 reciprocal square root estimate used in QuartzCore fell from 24.0 to 2.4 ms. Invalidating an adjacent page in a loop caused one slow load, down from 65,528. Invalidating the actual data page still caused 65,528 slow loads. These are isolated tests. Comparisons between the new and earlier Home checkpoints include the change in guest workload.

