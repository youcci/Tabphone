### Recognizing instruction pairs during ARM64 decoding

The experimental CPU marks a comparison immediately followed by a conditional side exit, or a constant or address calculation followed by an in-place 64-bit addition or subtraction. The interpreter can handle each marked pair in one dispatch. Both instruction slots remain available to the ARM64 JIT. The [lab source](Tabphone-lab-source.zip) includes the patch, tests and a matching unmodified CPU build procedure. The visitor website still uses its original CPU.

The two kernels use the same pinned revision, toolchain and 262,144-instruction compilation threshold. The rebuilt control matched the earlier unmodified kernel byte for byte. All 55 build steps succeeded, with 241 tests passing and ten skipped. Each of six WebAssembly test configurations reported 185 passes and one skip. The new cases check all 16 condition encodings at both operand widths, signed overflow, budget boundaries and nearby instructions that must retain their writes. All 200 project tests passed.

#### Isolated browser measurements

Chromium ran two warm-up pairs and six measured pairs for each program, alternating the execution order within each run. I then repeated each test with the two CPUs listed in reverse order. The table shows the median of twelve paired throughput changes, always relative to the control. Instruction counts and output checksums matched across CPUs and JIT settings. With the guest JIT enabled, the number of compiled modules and their aggregate sizes also matched within every pair.

The raw results include the interpreter runs with the [control first](Tabphone-fold-decoded.json) and [experiment first](Tabphone-fold-decoded-reverse.json), and the corresponding JIT runs with the [control first](Tabphone-fold-jit.json) and [experiment first](Tabphone-fold-jit-reverse.json).

| Guest program | [Interpreter](Tabphone-fold-decoded-summary.json) | [Guest JIT enabled](Tabphone-fold-jit-summary.json) |
| --- | ---: | ---: |
| Standard benchmark | +3.14% | +0.37% |
| Memory | +4.59% | +0.67% |
| Fibonacci | +2.13% | +0.29% |
| Floating point | +0.31% | −0.08% |
| SHA | +2.23% | +0.09% |
| Interpreter workload | +2.25% | −0.03% |
| Stack saves and restores | +4.94% | −0.34% |
| Loop designed for these pairs | +24.86% | +1.74% |

The last program repeats three comparisons and a constant calculation on every loop iteration. It is a stress test of the change. The seven existing workloads provide a better illustration of the range of results. These memory64 harness measurements do not predict the response time of the full browser guest.

#### Full iOS sessions

I tested the experimental CPU first, then the control. Only the system kernel differed between the two static sites. Both used the full-resolution screen, 12 CPU workers, the normal guest clock, foreground scheduling, 60 Hz display requests, timestamped contacts and the same WebGPU implementation. The sites reproduced byte for byte from the extracted source with the prepared binaries.

| Session | Full Home | First Clock | First Settings | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Experimental CPU](Tabphone-fold.json) | 104.21 s | 5.80 s | 8.38 s | 1.59 s | 1.57 s | 30 |
| [Unmodified CPU](Tabphone-fold-control.json) | 129.71 s | 7.87 s | 8.49 s | 1.64 s | 1.93 s | 30 |

Both sessions passed the guest QuartzCore glass check. The experimental session showed [Home](Tabphone-fold-home.png), [Control Center](Tabphone-fold-panel.png) and [Home after the drag](Tabphone-fold-return.png). The control reached [Home](Tabphone-fold-control-home.png), [Control Center](Tabphone-fold-control-panel.png) and [Home after the drag](Tabphone-fold-control-return.png). Weather showed “Unavailable” in both. The input images retained their sizes and modification times.

Two CollectionsPoster processes ended with signal 9 during the control boot. Neither termination appeared during the experimental boot. A single session per build with different startup behavior provides no reliable estimate of a boot or cold launch speedup.

The table reports screen recognition times for four Clock reopens and seven returns to Home. The separate frame timestamps for five swipes from Stopwatch give a median of 1.42 s until the first matching Home picture was submitted on the experimental CPU and 1.41 s on the control. Neither reached the half-second target.

During a real pointer drag, both sessions averaged 3.75 visible changes per second in the icon region. The [experimental run](Tabphone-fold-motion.json) had 37 canvas submissions and a longest gap between changes of 1.49 s. The [control](Tabphone-fold-control-motion.json) had 45 submissions and a longest gap of 1.67 s. One Metal submission completed in each of those two gaps, accounting for about 35 ms of recorded command work in each case. Once pictures reached the page, the 95th percentile time to canvas submission was under 1 ms in both sessions. These counters do not identify what held up the next guest frame. The interpreter improved on isolated workloads, with no demonstrated improvement in continuous motion.
