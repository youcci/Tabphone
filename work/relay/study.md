### How much compilation happens after restore

A separate instrumented session sampled the workers at input and when the guest supplied the first matching layer geometry. Counts cover all four cores. The times in the last column sum synchronous module compilation and instantiation on the publishing workers. They exclude adoption on other workers, generation of the Wasm code, later compiler work in Chromium and time spent executing the code. Workers run concurrently, and secondary workers only publish JavaScript counters on periodic yields. These estimates cannot be subtracted from elapsed time.

| Action | ARM64 instructions | JIT share | New Wasm modules | New Wasm code | Compiler time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Clock 1 | 279 million | 97.8% | 1,550 | 28.5 MB | 149 ms |
| Home 1 | 264 million | 98.0% | 103 | 0.9 MB | 16 ms |
| Clock 2 | 375 million | 98.0% | 389 | 4.4 MB | 55 ms |
| Home 2 | 276 million | 98.5% | 128 | 1.4 MB | 16 ms |
| Clock 3 | 284 million | 98.6% | 65 | 0.8 MB | 9 ms |
| Home 3 | 253 million | 98.9% | 123 | 1.6 MB | 17 ms |

No code budget evictions occurred during these six actions. The three Home swipes reached their first matched geometry before submitting any of the eight accelerated image operations. The openings had zero, two and zero such submissions respectively. Increasing the number of GPU image operations would have little effect on that part of these runs.

Three additional sessions varied the number of entries required before compiling a block without a saved hint and the target number of regions per module. Each row gives the medians of one three-cycle session. These are exploratory runs.

| Entries | Batch | Clock | Home | Opening response | Closing response |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 40 | 24 | 5.318 s | 3.527 s | 1586 ms | 1252 ms |
| 96 | 8 | 4.381 s | 3.427 s | 1516 ms | 1152 ms |
| 192 | 24 | 4.155 s | 3.368 s | 1419 ms | 1169 ms |

None of the settings met the response and completion deadlines. The release keeps the existing threshold of 96 and batch of 24 for multi-core restores.

### Separating guest and display delays

The stricter timing harness records when the coordinator posts matching window geometry, when the first visibly changed sample finishes, when the coordinator sends the matching surface and when the GPU finishes that image. A separate three-cycle launcher test gave the following medians in milliseconds. Each column has its own median. Delivery includes main thread scheduling and the test's GPU readback overhead.

| Action | Input to geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
| Clock | 1398.25 | 17.54 | 4765.16 | 2.91 |
| Home | 1056.47 | 12.12 | 3078.70 | 3.15 |

A repeat comparison used the updated harness for both compilation thresholds. At 96 entries the median times were 4.768 s and 3.082 s for Clock and Home. At 192 entries they were 4.206 s and 3.317 s. The median visible responses were 1418 and 1069 ms at 96, compared with 1522 and 1252 ms at 192. Each setting ran in a fresh browser session.

In two other diagnostic round trips, Chromium sampled all four Wasm workers. Before the first opening and closing motion messages, about 51% and 48% of worker samples respectively were in waits or idle. This includes cores waiting for guest work. The proportions describe worker activity and cannot be interpreted as recoverable wall time. After those messages, about 7% and 12% of the samples respectively had a translated QuartzCore region on the stack. The private profiles include guest addresses and are excluded from the package.

A second two-cycle diagnostic build gave each type of wait its own function in the Chromium worker profiles. The percentages below use all samples during each phase, across four workers. The first phase ends at the first matching geometry message. The second runs from that message to the matching swap. The sample boundaries are approximate because the profiler started separately on each worker.

| Phase | Samples | Waiting for a guest interrupt | Waiting at the execution limit |
| --- | ---: | ---: | ---: |
| Clock, before motion | 15,156 | 49.5% | 2.6% |
| Home, before motion | 9,199 | 45.5% | 3.4% |
| Clock, after motion | 28,361 | 24.2% | 3.1% |
| Home, after motion | 16,978 | 15.4% | 2.3% |

Most of the waits were in the guest's wait-for-interrupt path. A smaller share occurred when a worker had reached the end of the coordinator's current execution budget. Increasing that budget alone is unlikely to remove the observed delays. These counts do not imply that interrupt waits themselves can be skipped. Advancing a sleeping core while other cores still have instructions to execute can change guest scheduling and timer delivery.

After motion starts, the QuartzCore routines that compute mask coverage and convert normal vectors to half precision are candidates for larger GPU batches.
