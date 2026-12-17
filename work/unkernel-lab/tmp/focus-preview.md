### Why ARM64 code stays in the interpreter

The [new profile](Tabphone-jit-state-reasons.json) records the JIT state when the main SpringBoard thread is interrupted in the interpreter. It covers the same time windows as the [scheduler trace](Tabphone-jit-state-schedule.json). These are time samples of one guest thread. They cannot tell us the percentage of total system work, or how much faster a different compiler would be.

| Action | All samples | Compiled | Interpreted | Waiting for compilation | Under 4,096 credits | Returned by compiled code |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First Clock launch | 351 | 77 | 270 | 262 | 186 | 8 |
| Clock reopens | 628 | 151 | 475 | 461 | 349 | 14 |
| Return to Home | 699 | 171 | 521 | 514 | 362 | 7 |
| Icon drag | 774 | 225 | 546 | 540 | 406 | 6 |

The final three columns break down the interpreted samples. Under 4,096 is a subset of those waiting. Remaining samples outside the compiled and interpreted columns belong to other execution paths. Every decoded sample reported the same 262,144-credit threshold. Credits reflect progress toward compilation and can be reset or reduced by eviction. See the [leader totals](Tabphone-jit-state-leaders.json) and [JIT throughput](Tabphone-jit-state-near.json).

During the drag, 40 of the 540 waiting samples had evidence of an earlier compiled block being displaced by a conflicting address. Another 23 had evidence of decoded storage being recycled. Nineteen had different physical backing and 458 had no matching release history. A missing entry may mean the code was cold or the limited history had rolled over. Several samples can refer to the same eviction.

The result varied by library. Of 28 interpreted Objective-C messaging samples at offsets previously seen in compiled code, 22 had a recorded conflict. Of 34 for the Objective-C runtime, 11 had a change in backing. UIKit had 107 interpreted samples with no previous compiled observation at the same offset and just one compiled sample during the drag. Protecting existing code can only help part of the workload.

The [profiling run](Tabphone-jit-state.json) showed [Home with wallpaper](Tabphone-jit-state-home.png) in 149.76 seconds, opened Clock and Settings, displayed [Control Center](Tabphone-jit-state-panel.png) and returned to [Home after the drag](Tabphone-jit-state-return.png). [Movement](Tabphone-jit-state-motion.json) showed 28 visible changes over eight seconds. QuartzCore executed the glass pipeline through WebGPU. The log also contained a chronod breakpoint and two CollectionsPoster processes terminated by signal 9. CPU builds were running concurrently, so this run is excluded from the timing comparison.

#### Reusing compiled ARM64 blocks

The first candidate, `remap`, checks execute permission and compares every instruction on the current mapping before reusing a compiled block after its backing changes. The second, `spare`, adds space for up to 2,048 conflicting blocks per virtual CPU. This uses part of the existing storage for decoded instructions. The first overflow implementation broke efficient jumps between compiled modules by changing the lookup mask. The corrected version uses the original primary mask and probes overflow only after a miss.

The first two changes passed all six configurations of the [ARM64 CPU tests](Tabphone-remap-cpu-tests.json). In the standard configuration the same 300 randomized programs triggered 7,511 compilations on both the regular and instrumented control and 4,425 on each modified CPU. This is 41.1% fewer compilations in the randomized test. The test deliberately changes mappings and forces cache flushes. Its count does not predict the impact on iOS.

#### How cache conflicts affect the browser

I ran thirteen workloads in Chromium with the guest JIT enabled. Each comparison has six alternating pairs in one browser and six more in reverse order in another, following warmup. The control and experimental versions must agree on checksums and instructions retired. The benchmark includes two layouts that execute the same 19,992,642 instructions. Two popular routines execute on every pass and two infrequent ones run once every 256 passes. The only difference is in where the four routines are placed in memory.

The [remap comparison](Tabphone-remap-jit-summary.json) ranged from −0.65% to +0.55% across workloads. In the [overflow comparison](Tabphone-spare-jit-summary.json) the range was −1.30% to +0.49%. The overflow strategy kept compiled blocks available in the CPU tests, but it barely affected the benchmark where four routines compete for two slots. Frequent replacements can stop the routines from reaching the compilation threshold in the first place.

| Instrumented workload | Control | Revalidate mappings | After compilation only |
| --- | ---: | ---: | ---: |
| 8 method destinations | 667.7 | 670.1 | 661.3 |
| 64 destinations | 615.7 | 612.9 | 605.2 |
| 1,024 destinations | 480.1 | 476.7 | 480.9 |
| Four routines in one set | 107.8 | 106.7 | 106.5 |
| Same routines in four sets | 1,785.9 | 1,788.7 | 1,778.7 |

Values are median millions of guest instructions per second. The first two columns of results come from the [first comparison](Tabphone-remap-jit.json) and its [reverse](Tabphone-remap-jit-reverse.json). The third column is from the [second comparison](Tabphone-spare-jit.json) and its [reverse](Tabphone-spare-jit-reverse.json). Each summary computes the median of matched ratios, which can differ from a ratio of column medians.

#### Isolating the calling loop

The third candidate, `guard`, uses the same overflow storage. It lets two frequently used blocks keep most of their progress toward compilation once both have accumulated 2,048 credits at the test threshold. The first [comparison with spare](Tabphone-guard-jit-summary.json) showed a 3.27% loss on the conflict test. The [forward](Tabphone-guard-jit.json) and [reverse](Tabphone-guard-jit-reverse.json) runs both generated two modules on each CPU.

Inspection of the synthetic executable explained why this test could not isolate the effect of protecting two frequently used methods. The caller's loop counter itself occupied set 80, the same set as the routines. That put three busy blocks in contention for two primary slots. I retained that stress test and added a second pair of layouts with 512 bytes of unexecuted padding before the caller. The loop counter moved to set 336. The methods stayed at their original addresses. All four layouts retired 19,992,642 instructions and produced the same checksum on both engines. The build checks the ARM64 Linux results and rejects a layout if the caller still overlaps a method in the isolated pair.

| Caller placement and method layout | Protect compiled blocks, MIPS | Protect earlier, MIPS | Matched change | Modules generated |
| --- | ---: | ---: | ---: | ---: |
| Shared set, four methods together | 105.80 | 104.85 | −0.80% | 2 → 2 |
| Shared set, methods apart | 1,790.70 | 1,797.50 | +0.07% | 11 → 11 |
| Isolated caller, four methods together | 526.15 | 1,820.00 | +244.07% | 1 → 11 |
| Isolated caller, methods apart | 1,765.75 | 1,774.35 | +0.69% | 11 → 11 |

The [matched result](Tabphone-guard-isolated-jit-summary.json) on the isolated conflict case was 3.44 times the throughput. The gains were 243.72% in [one order](Tabphone-guard-isolated-jit.json) and 246.20% in [the other](Tabphone-guard-isolated-jit-reverse.json). This benefit is specific to two busy routines competing with occasional callers. It did not extend to three busy blocks or to the full iOS workload. The corrected threshold test preloads both entries before counting. Installing the second one would otherwise halve the first block's initial two credits. Both builds produced byte-identical kernel and JIT harness binaries. The final CPU suite passed all 55 build steps, with 243 native passes, 15 skips and 192 passes plus one skip in each of six WebAssembly configurations.

#### Boot and interaction times with the new CPUs

The [complete trial log](Tabphone-remap-launches.json) includes the unsuccessful starts. The table shows separate cold sessions that completed all checks. Automatic recovery was off and the display connection deadline was 60 seconds. Each session used 16 CPU workers, the same accelerated Carryseed v0.3.1 guest, normal guest time and the same WebGPU features, including two-plane texture support. Only the system CPU kernel changed among the checksummed runtime assets. The three experiments are based on `fold`. The current lab launcher uses the separate `near` build.

| Build | Home with wallpaper | First Clock | First Settings | Clock reopen | Swipe to Home | Changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Control](Tabphone-remap-control.json) | 96.42 s | 5.52 s | 8.11 s | 1.51 s | 1.47 s | [36](Tabphone-remap-control-motion.json) | 1.23 s |
| [Revalidate mappings](Tabphone-remap.json) | 93.40 s | 5.69 s | 8.30 s | 1.53 s | 1.57 s | [32](Tabphone-remap-motion.json) | 1.42 s |
| [Overflow for compiled blocks](Tabphone-spare.json) | 108.68 s | 6.14 s | 7.97 s | 1.53 s | 1.58 s | [33](Tabphone-spare-motion.json) | 1.62 s |
| [Protect earlier](Tabphone-guard.json) | 93.95 s | 5.65 s | 7.91 s | 1.47 s | 1.58 s | [31](Tabphone-guard-motion.json) | 1.62 s |

Clock reopens are the median of four verified launches. Swipe times are the median of seven verified returns from Clock or Settings. Changes are visible differences in the sampled icon rows during the central eight seconds of a drag. A fast initial canvas update can still be the previous app. The separate timing test below uses five swipes from Stopwatch to Home.

| Build | Next update | First submitted Home frame | JIT requests | Browser compilations | Total synchronous compilation |
| --- | ---: | ---: | ---: | ---: | ---: |
| Control | 133 ms | 1371 ms | 29,319 | 26,431 | 2.54 s |
| Revalidate mappings | 146 ms | 1395 ms | 29,637 | 26,645 | 2.63 s |
| Overflow for compiled blocks | 135 ms | 1366 ms | 27,070 | 24,614 | 2.71 s |
| Protect earlier | 143 ms | 1473 ms | 32,875 | 30,412 | 3.40 s |

The compilation columns cover each whole session up to the last periodic reading. They count requests, subtract module cache hits and sum time inside the browser's synchronous WebAssembly module constructor across workers. They exclude guest code generation, background browser optimization and subsequent execution. A longer session gives the VM more time to compile. None of these totals measures time saved on the critical path of an individual gesture.

Four of nine fresh sessions completed. The first remap and overflow attempts timed out with 503 and 501 Metal packets respectively. Each succeeded after a fresh start. Three repeat controls timed out at 502, 502 and 503 packets. All five failures had zero presentations. The successful control ran first. The additional controls were attempted after the final candidate, so there is no completed reverse-order pair. Boot times in the table exclude the failed sessions. Variations of a few seconds cannot establish a lasting benefit.

The four completed sessions opened Clock with one tap, launched Settings, displayed Control Center, executed the QuartzCore glass pipeline through WebGPU and returned to Home with the wallpaper after dragging. The test confirmed the input disks were unchanged. The overflow run lost a CollectionsPoster process to signal 9. The Weather widget showed unavailable in the control and earlier-protection screenshots. These checks cover the tested screens only.

| Build | Home | Control Center | After dragging |
| --- | --- | --- | --- |
| Control | [Grid](Tabphone-remap-control-home.png) | [Panel](Tabphone-remap-control-panel.png) | [Return](Tabphone-remap-control-return.png) |
| Revalidate mappings | [Grid](Tabphone-remap-home.png) | [Panel](Tabphone-remap-panel.png) | [Return](Tabphone-remap-return.png) |
| Overflow for compiled blocks | [Grid](Tabphone-spare-home.png) | [Panel](Tabphone-spare-panel.png) | [Return](Tabphone-spare-return.png) |
| Protect earlier | [Grid](Tabphone-guard-home.png) | [Panel](Tabphone-guard-panel.png) | [Return](Tabphone-guard-return.png) |

**Decision** — Keep all three CPU changes optional. The fastest completed cold start still missed 90 seconds by 3.40 seconds. Every median Clock reopen was below two seconds, while the initial app launches and Home gestures missed their targets. The drag showed 3.88 to 4.50 visible changes per second. Reusing compiled code in selected conflicts cannot close that gap alone. The most useful next measurements are startup service dependencies before the first presentation and the cost of running cold UIKit code before it qualifies for compilation.

The [updated lab source](Tabphone-lab-source.zip) contains the kernels as source patches, test cases, benchmark programs and build instructions. All 220 project tests passed. A fresh extraction reproduced the timing site with the prepared binaries, the diagnostic reports, the isolated and original benchmark summaries, the WebGPU checks, the visitor files and the launcher checks. The ordinary launcher and visitor site are unchanged.

