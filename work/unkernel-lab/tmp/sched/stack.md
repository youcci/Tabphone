### Sharing a memory lookup for ARM64 register pairs

The new lab engine recognizes consecutive pair loads or stores when decoding ARM64 code. A group can transfer up to eight register pairs with one check of the virtual-to-physical address translation. It preserves the original memory order. Page crossings, translation misses and writes to pages containing decoded code still use the per-instruction implementation. The comparison CPU already combines adjacent comparisons and branches. The new build keeps its JIT settings, compiled block layout and Linux configuration.

All 55 build steps succeeded, with 243 tests passing and ten skipped. Each of six WebAssembly test configurations reported 187 passes, one skip and zero failures. The new tests compare the register file, memory, instruction count and fault information with the reference interpreter. They cover descending and ascending offsets, changes of direction, changes of the base register, unaligned addresses and instruction budgets. All 207 project tests passed. The [lab source archive](Tabphone-lab-source.zip) contains both the scheduling and CPU experiments.

#### Isolated browser measurements

I ran each program under both engines in Chromium 160 with browser WebAssembly compilation enabled. Each table entry is the median change in throughput over twelve pairs, after warmup. The raw measurements include decoded runs with the [control first](Tabphone-stack-decoded.json) and [experiment first](Tabphone-stack-decoded-reverse.json) and guest JIT runs with the [control first](Tabphone-stack-jit.json) and [experiment first](Tabphone-stack-jit-reverse.json). Outputs and ARM64 instruction counts agreed across engines. With the guest JIT enabled, generated module counts and sizes matched as well.

| Workload | [Decoded interpreter](Tabphone-stack-decoded-summary.json) | [Guest JIT enabled](Tabphone-stack-jit-summary.json) |
| --- | ---: | ---: |
| Standard benchmark | +0.32% | −0.20% |
| Memory | −0.05% | +0.16% |
| Fibonacci | −0.07% | +0.56% |
| Floating point | −0.48% | +0.13% |
| SHA | +0.18% | +0.11% |
| Interpreter workload | −2.63% | +0.10% |
| Register saves and restores | +11.30% | +0.61% |
| Comparison loop | −1.84% | +0.12% |

The targeted save and restore loop ran 45,088,843 instructions. Its interpreter gains were 10.62% and 11.53% in the two orders. The two interpreter regressions above also appeared in both orders. With the guest JIT enabled every change was below 1% in magnitude.

#### Full iOS comparison

I ran Chromium once per build with 16 guest CPUs and a fresh overlay, starting with the new interpreter. The two runs used the full 1170 × 2532 display, normal clock, standard touch delivery, a 262,144-instruction JIT threshold and matching binary assets except for the CPU kernel. The profiler was off. The check for a completed boot required both the app grid and the wallpaper. Reopen is the median of four Clock reopens. Swipe is the median of all seven verified Home returns from the two apps.

| Session | Full Home | First Clock | First Settings | Reopen | Swipe | Icon changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Grouped pairs](Tabphone-stack-16.json) | 103.85 s | 5.89 s | 8.00 s | 1.51 s | 1.48 s | [29](Tabphone-stack-16-motion.json) | 1.78 s |
| [Previous CPU](Tabphone-stack-control-16.json) | 176.82 s | 14.45 s | 10.62 s | 2.04 s | 1.53 s | [59](Tabphone-stack-control-16-motion.json) | 1.55 s |

The new engine showed [Home](Tabphone-stack-16-home.png), [Control Center](Tabphone-stack-16-panel.png) and the [original grid after dragging](Tabphone-stack-16-return.png). The Calendar widget initially showed the wrong date, then updated. The previous engine displayed [Home](Tabphone-stack-control-16-home.png), [Control Center](Tabphone-stack-control-16-panel.png) and the [grid after dragging](Tabphone-stack-control-16-return.png). The guest executed the QuartzCore glass shader on both. Weather was unavailable on both.

The previous CPU reached the Lock Screen in 96.59 s. During the session six CollectionsPoster processes and eight widget processes received signal 9. The grid was visible with a black background before wallpaper recovered. The grouped build reached the Lock Screen in 98.24 s with no logged signal 9. These different startup conditions make the apparent boot and cold-launch gains unreliable.

For five swipes from Stopwatch the first verified Home picture was submitted after a median 1.37 s with grouped pairs and 1.42 s with the previous CPU. The first update came sooner, after 182 and 186 ms respectively. It could be from an earlier animation. Continuous visible movement averaged 3.63 and 7.38 changes per second, respectively. Neither test achieved 30 changes per second.

#### Reversing the order and restoring Clock

I repeated the cold starts in reverse order and added a checkpoint in Clock. Each run saved the live app, paused in the same tab, reconnected and tapped Stopwatch. Resume time starts at the click to restore the VM and ends when the screen checker recognizes Stopwatch. It includes the display reconnect. The subsequent warm actions use a rebuilt JIT cache. Reproduce this second test with the commands in the [lab README](Tabphone-lab-source.zip).

| Session | Full Home | First Clock | Save | Reconnect | Resume through Stopwatch |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Previous CPU](Tabphone-stack-control-resume.json) | 136.59 s | 6.24 s | 0.46 s | 0.76 s | [2.45 s](Tabphone-stack-control-resume-stopwatch.png) |
| [Grouped pairs](Tabphone-stack-resume.json) | 159.33 s | 26.44 s | 1.25 s | 1.73 s | [4.59 s](Tabphone-stack-resume-stopwatch.png) |

| After resume | First Settings | Median Clock reopen | Median Home swipe | Icon changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Previous CPU](Tabphone-stack-control-resume-return.png) | 10.98 s | 1.85 s | 1.88 s | [25](Tabphone-stack-control-resume-motion.json) | 1.29 s |
| [Grouped pairs](Tabphone-stack-resume-return.png) | 14.71 s | 2.27 s | 2.54 s | [7](Tabphone-stack-resume-motion.json) | 2.24 s |

Both runs opened Clock with one tap. The previous CPU lost one CollectionsPoster process to signal 9 before showing [Home](Tabphone-stack-control-resume-home.png). The grouped CPU lost a Stocks widget and two CollectionsPoster processes before [Home](Tabphone-stack-resume-home.png). Both showed Control Center after restoring, on the [previous CPU](Tabphone-stack-control-resume-panel.png) and the [grouped CPU](Tabphone-stack-resume-panel.png). Both passed the QuartzCore glass check. Weather stayed unavailable. The input disk sizes and modification times were unchanged in all four comparisons.

Both builds passed the five-second same-tab resume target once. The new interpreter improved the register-pair benchmark but had fewer changes during both drag tests. Its first-run advantage on Clock reopens reversed in the second comparison. These few sessions show substantial variation and do not establish a general speedup. The grouped engine remains an opt-in lab experiment. The visitor website and Icon Lab launcher are unchanged.

