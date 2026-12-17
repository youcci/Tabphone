### Instruction page translations

I tested two independent changes to the ARM64 CPU in the [lab source](Tabphone-lab-source.zip). The first increases the instruction translation cache from 512 to 2,048 pages. It borrows 49,280 bytes per CPU from temporary instruction storage. A bitmap tracks which sets to visit during a flush. The second changes how updates to code on one CPU reach other CPUs. The visitor package still uses the standard emulator.

On ARM64 Chromium 160.0.8195.19 the [JIT page test](Tabphone-pages-jit.json) improved by 63.18% on a cycle through 1,024 pages. Its 128-page and 3,072-page cases changed by +2.07% and −1.15%. For the same three sizes the [interpreter-only test](Tabphone-pages-decoded.json) changed by −0.94%, +30.37% and +0.33%, in ascending page order. Only the middle case crosses the difference in cache capacity. Each program made 786,432 indirect calls. The sums matched native Linux ARM64 and the instruction counts matched across both Wasm builds. [General CPU tests](Tabphone-xlate-general.json) ranged from −1.70% to +0.97% and the [moving-window suite](Tabphone-xlate-window.json) ranged from −4.82% to −0.71%. Percentages use the median of six alternating pairs following two warmup pairs.

All 55 build steps passed with 241 of 251 tests passing and ten skipped. Six Wasm configurations each passed 185 checks and skipped one. New tests cover both ways of the first and last sets, page zero, range and full flushes, physical aliases, changed instructions and mappings that lose execute permission.

Two full static browser sessions ran sequentially at the normal guest clock, a 65,536-instruction threshold, 60 Hz and eight CPUs, using fresh overlays. They reached Clock, Settings, Control Center and Home after dragging. The page test was run first. The Mac was discharging when checked during the reference run. Power and system load were not controlled.

| Engine | Full Home | First Clock | First Settings | Clock reopen | Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Reference](Tabphone-xlate-reference.json) | 162.26 s | 6.22 s | 8.48 s | 1.63 s | 1.71 s | 27 |
| [More translations](Tabphone-xlate.json) | 149.58 s | 10.19 s | 10.66 s | 2.15 s | 2.13 s | 16 |

Reopens and Home swipes are medians of four and seven actions respectively. The reference reported a chronod abort and two wallpaper processes terminated by signal 9. The modified run reported one Stocks widget and three wallpaper processes terminated by signal 9. The [final Home Screen](Tabphone-xlate-return.png) had wallpaper and an unavailable weather widget. The longest pause during the icon-row drag sample increased from 1.35 to 2.80 seconds. These results do not justify enabling this change for visitors.

#### What the CPU counters showed

The [earlier reference counters](Tabphone-xlate-counts-reference.json) and [new counters](Tabphone-xlate-counts.json) cover only complete sample intervals on all eight virtual CPUs. The [reference session](Tabphone-sliding-reference-profile.json) and [modified session](Tabphone-xlate-profile.json) ran at different times with instrumentation. Both reached Home and finished the interaction test. These are counts per million retired guest instructions, including other active services.

| Interval | Instruction page walks, original → modified | Rechecked blocks, original → modified | Decodes, original → modified |
| --- | ---: | ---: | ---: |
| Before the first unlock swipe | 883 → 467 | 5,343 → 2,900 | 1,816 → 1,748 |
| First Clock | 712 → 285 | 3,765 → 1,487 | 1,786 → 1,310 |
| Four reopens | 761 → 633 | 3,980 → 3,240 | 1,553 → 2,337 |
| Five swipes from Stopwatch | 998 → 797 | 5,150 → 4,195 | 2,078 → 2,914 |
| Continuous drag | 1,183 → 769 | 6,018 → 3,982 | 2,625 → 3,183 |

The CPU spent fewer lookups walking page tables, but the code mix changed too. During the return swipes, compiled code accounted for 74.2% of guest instructions in the reference and 63.1% in the modified run. The modified run decoded more blocks per million instructions during the repeated actions.

### Sharing code changes across CPUs

The original emulator updates a shared sequence number after an ARM64 instruction cache invalidation. An observing CPU retires every instruction translation when the number changes. The new experiment uses eight records in the existing padding around that counter. It records the affected page and checks every physical alias. A reader falls back to full invalidation if it cannot account for every update. The generated JIT code still polls the original sequence word.

In the first prototype another CPU could see the new sequence before its page record became visible. The revised writer reserves a ticket, stores the record, then advances the public sequence. A delayed writer cannot move the public value backwards. A skipped ticket still forces a full check. The implementation uses page numbers only inside the emulator. Tests include two interleaved writers, delayed publication, tagged alias addresses, unknown pages, overflow and concurrent changes during execution. The focused run passed 15 native checks with three skipped and 16 checks in each of six Wasm modes with one skip per mode. The full emulator suite has not been run on this second experiment. All 189 JavaScript checks passed.

The [reference and first prototype](Tabphone-broadcast-initial.json) and [revised prototype](Tabphone-broadcast-ordered.json) each ran for 45 seconds. All three connected the display and passed all 18 guest graphics checks on WebGPU. The table counts complete intervals between five and 35 seconds after all eight CPUs first reported. It covers the actual startup workload at normal time. It ends before unlock.

| CPU | First display frame | Full invalidations per million instructions | Rechecked blocks per million instructions | Aggregate guest MIPS |
| --- | ---: | ---: | ---: | ---: |
| Reference | 18.17 s | 108.25 | 5,136 | 1,441 |
| First prototype | 16.44 s | 145.20 | 5,266 | 1,401 |
| Publish page first | 16.25 s | 3.99 | 4,839 | 1,470 |

With the revised ordering, 174,961 of 25,706,092 observed sequence changes required a full invalidation. Of these, 77,820 had a gap larger than eight updates and 97,141 could not verify every stamp. The rate of full invalidations fell about 96% relative to the reference, while overall instruction throughput increased about 2% in this single sample. These short tests on battery power establish neither a reliable speedup nor successful interaction. The next verification is a cold boot through Home, app launches, Control Center, gesture timing and the sustained drag with counters off.

A clean extraction of the source archive reproduced the ordinary visitor site, both uninstrumented experimental sites, the reference site and the current counter builds with their prepared kernels and dependencies. The diagnostic workers gained six additional counter fields after the page comparison. The visitor downloads are unchanged.
