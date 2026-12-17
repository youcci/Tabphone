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

