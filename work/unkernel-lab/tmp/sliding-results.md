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

