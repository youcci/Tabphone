## Interpreting the profiles

[Sample counts and interaction measurements](Tabphone-ARM64-profiles.json) were collected from a 50 Hz sampler and a second sample every 5,000,003 retired ARM64 instructions. The figures below are cumulative for the first two minutes. The compatibility-layer share counts samples in the entire ikernel executable, including its libraries and trap handlers, as a fraction of guest user-mode samples. The denominator excludes Linux kernel time. MIPS estimates measure aggregate emulated throughput across all workers, including the cost of emulating compatibility routines.

| Build | Workers | Approximate aggregate MIPS | User time in ikernel |
| --- | ---: | ---: | ---: |
| Baseline | 4 | 452 | 30.3% |
| Accelerated | 4 | 539 | 11.3% |
| Accelerated | 8 | 709 | 11.6% |

Host load and swapping varied. An initial overlapping test stalled under memory pressure and was discarded. Final full-system runs were sequential. The input changes and host load also varied between runs. These are single boot observations, so the timings cannot isolate the effect of worker count.

The original 0.3.1 logs only showed signal 9. Inside the instrumented guest, runningboardd logged a 20-second process-launch deadline for CollectionsPoster followed by a 10-second scene-creation deadline. The widget watchdog is separate. A chronod breakpoint also recurred. The build keeps these deadlines intact.

## Isolating earlier JIT compilation

[Four alternating pairs](Tabphone-ARM64-jit.json) in Chromium 160 on the same M4 Max used one unkernel worker, 2 GiB and the identical regular 0.3.1 guest. This isolates promotion at 65,536 retired instructions versus 131,072. The threshold still adapts if compilation becomes expensive. The first pair was unusually slow. The table shows medians of all four pairs.

| Task | Stock threshold | Earlier compilation |
| --- | ---: | ---: |
| Linux shell | 65.3 ms | 74.3 ms |
| First iOS df | 201.6 ms | 219.6 ms |
| Warm df | 36.2 ms | 35.5 ms |
| Warm vm_stat | 31.9 ms | 32.5 ms |
| Foundation including timers | 1,270.7 ms | 1,269.4 ms |
| Metal workload | 2,799.3 ms | 2,717.2 ms |

Earlier promotion alone produced mixed results. The lab tests it as part of the experimental system preset. The standard launcher retains the upstream threshold. All eight comparison guests completed the same Metal sequence and matched all 18 QuartzCore glass readbacks. These checks cover translated shader variants and selected live surfaces. They cannot establish visual correctness across every iOS app.

Build and reproduction commands are in the [source archive](Tabphone-unkernel-source.zip) under `unkernel-lab/README.md`. This archive includes no Apple firmware, disk images or captured screens.
