### From touch delivery to window motion

A diagnostic build observed ten UIKit method entries in SpringBoard, including event dispatch and gesture recognition. It ran three round trips with the same four cores and saved Home Screen. The worker recorded the first observation of each method after the input arrived. The first matching motion message still required the window geometry checked by the normal browser code.

| Median from worker input | Clock | Home |
| --- | ---: | ---: |
| First UIApplication sendEvent | 142 ms | 219 ms |
| First tap end or pan movement | 362 ms | 336 ms |
| First qualifying uniform layer scale | 935 ms | 561 ms |
| First matched window geometry | 1,467 ms | 1,137 ms |

The median interval from the first observed event dispatch to matching geometry was **1,324 ms opening and 810 ms closing**. The emulator counted about 269 million and 223 million ARM64 steps across all cores in those intervals. Each interval was computed within its own action before taking the median. Other processes contribute to the steps. Event dispatch can include unrelated events. The trace cannot identify the exact time spent waiting in a queue. The probes add overhead and are excluded from the delivered page and the acceptance tests.

Two further JIT experiments ran six round trips each. The first added a direct branch for the original entry of a compiled region containing at least four basic blocks. The second shared address checks across consecutive byte indices into a table of 256 halfwords, a pattern observed in CoreFoundation. Both used the normal WebGPU renderer. Neither showed a consistent gain across the interaction.

| Browser build | Clock | Home | Opening response | Closing response | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: |
| Direct branch to original entry | 4.053 s | 3.131 s | 1,413 ms | 1,102 ms | 9 of 12 |
| Grouped table lookups | 4.122 s | 3.111 s | 1,470 ms | 1,136 ms | 9 of 12 |

Three interleaved runs per build reduced the median for 1,048,576 synthetic table lookups from 1.4 ms to 0.7 ms. The interpreter comparison covered overlapping inputs, partial register updates, page faults and both exception levels. Chromium also checked changes to a base register, a misaligned table and thirteen instruction limits.

A separate two-cycle diagnostic counted 2,807,066 grouped lookups before opening motion and 1,085,190 before closing motion. These were 99.58% and 99.29% of the eligible indices in compiled runs. Multiplying the isolated difference per index by the mean count gives about 0.94 ms per opening and 0.36 ms per closing before motion, or 1.77 ms and 1.13 ms through the matching surface. These figures illustrate scale only. The diagnostic overlapped a native test build, and the synthetic loop uses different memory and scheduling. Both experiments remain outside the release.

