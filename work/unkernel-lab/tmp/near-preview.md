### Expanding ARM64 JIT coverage on a single page

The standard compiler builds a WebAssembly module for a frequently used block and can include other ARM64 blocks. It already looks for branch targets and neighbors that have accumulated a quarter of the compilation threshold. I used the previous paired comparison CPU as the control. The experimental version also remembers up to four frequently visited blocks from that same page with between 1/64 and 1/4 of the threshold. It gives the original candidates and branch targets priority and adds at most 64 more instructions. The added blocks use the existing checks for changed code, interrupt delivery and instruction budgets.

The [lab source](Tabphone-lab-source.zip) contains the opt-in CPU, benchmarks and matched profiling builds. The regular and instrumented control kernels rebuilt byte for byte. All 55 build steps succeeded. The native suite recorded 241 passes and 13 skips, including three new JIT-specific cases. All six WebAssembly test configurations reported 188 passes, one skip and zero failures each. These include stale instructions, priority of branch targets, room for only part of the list and revalidation after modifying code. All 217 project tests passed in the final lab build.

#### Isolated browser measurements

I ran ten ARM64 programs in Chromium 160 with guest JIT enabled. Each program ran under both CPUs in alternating order after two warmup pairs. The [first run](Tabphone-near-jit.json) and [reverse run](Tabphone-near-jit-reverse.json) give twelve measured pairs per program. Checksums and retired instruction counts matched across engines. The [comparison](Tabphone-near-jit-summary.json) uses the median paired change in throughput and median module counts and sizes. The last two programs use synthetic indirect calls to routines on 24 pages. One keeps using the four less frequent routines per page, the other stops using them after the first sixth of each loop.

| Workload | Throughput change | Modules, control → experiment | WebAssembly bytes, control → experiment |
| --- | ---: | ---: | ---: |
| Standard benchmark | +1.27% | 5 → 5 | 6,027 → 6,503 |
| Recursive Fibonacci | +26.35% | 7 → 3 | 14,156 → 6,859 |
| Repeated calls to nearby routines | +10.93% | 49 → 42 | 51,380 → 121,739 |
| Calls that stop early | −1.60% | 49 → 37 | 54,170 → 105,299 |

On the six other programs module counts and sizes were unchanged. Their median throughput changes ranged from −0.31% to +0.49%. Compiling more of a program at once helped recursion but more than doubled generated code size on the repeated-call workload. Fewer module requests alone do not establish that the generated code is faster.

#### Failures with profiling enabled

I used the 16-worker test with one boot per session and no automatic restart. Three sessions stopped short of the end. I kept these results separate from the completed timing comparison.

- The first experimental run reached full Home in 106.05 s. All six earlier returns to Home worked. The second return from Settings failed. The [input and scheduler record](Tabphone-near-missed-swipe.json) shows the browser wrote all 14 timestamped packets by 104.16 ms, and the next picture arrived after 1.56 s. Settings was scheduled for 1.93 of the next two seconds, compared with 0.66 s after the earlier successful return from Settings. SpringBoard was scheduled for 1.46 s during those same two seconds. They can run concurrently. [Settings stayed on screen](Tabphone-near-missed-swipe.png) through the 90-second deadline. These writes do not establish that the guest recognized the gesture.
- A [control boot](Tabphone-near-control-timeout.json) timed out after 115 s. The display never connected. Status checks from 17 through 107 seconds showed 502 Metal packets and zero presentations.
- A [second experimental run](Tabphone-near-texture-rejection.json) reached full Home in 98.92 s, opened Clock in 5.89 s and Settings in 8.70 s, then completed all seven Home swipes. It showed 36 changes in the eight-second drag interval. The browser then [reported an unsupported Metal texture](Tabphone-near-texture-rejection.png) before it could verify the return to Home. The last confirmed QuartzCore glass program was `glass_background_sdf_cr_lph`. The 760 SpringBoard leader samples for the drag contained 540 interpreted observations (71.05%). This is close to 545 of 760 (71.71%) in the earlier [completed control](Tabphone-near-control-sampled-tiers.json). The movements in the interrupted session do not establish a successful drag.

#### Full sessions without the CPU profiler

I used 16 workers, the ordinary guest clock, 3,840 MiB, the 1170 × 2532 display, the same foreground scheduler settings and a 262,144-instruction threshold. Automatic retries were off. The [comparison data](Tabphone-near-comparison.json) give the tests in chronological order. In the first pair the unkernel system CPU binary changed and all other binary asset hashes matched. Reopen is the median of four Clock reopens. Swipe is the median of all seven verified Home returns from the two apps. Movement is the number of visible changes in the sampled portion of the app grid in eight seconds.

| Build | Home with wallpaper | First Clock | First Settings | Reopen | Swipe | Changes | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Control](Tabphone-near-control-16.json) | 142.56 s | 8.85 s | 11.16 s | 2.30 s | 2.22 s | [22](Tabphone-near-control-16-motion.json) | 2.73 s |
| [Additional ARM64 blocks](Tabphone-near-16.json) | 141.64 s | 7.10 s | 8.81 s | 1.58 s | 1.71 s | [37](Tabphone-near-16-motion.json) | 1.61 s |
| [Additional blocks, second attempt](Tabphone-near-repeat-timeout.json) | No display in 115 s | — | — | — | — | — | — |
| [Control, second attempt](Tabphone-near-control-16-repeat.json) | 96.93 s | 5.66 s | 8.34 s | 1.56 s | 1.51 s | [34](Tabphone-near-control-16-repeat-motion.json) | 2.22 s |

In the first pair the experimental CPU showed [Home](Tabphone-near-16-home.png), [Control Center](Tabphone-near-16-panel.png) and [Home after the drag](Tabphone-near-16-return.png). The median time to the next picture during five Stopwatch swipes was 138 ms, compared with 174 ms on the control. That picture could still show Clock. The first submitted picture matching Home took 1.37 s and 2.05 s respectively. The first control lost one CollectionsPoster process to signal 9. The experimental run lost two.

Reversing the order resulted in a timeout for the experimental CPU at 501 Metal packets and no presentations. The repeated control booted without a wallpaper process exit. It was faster on all four app measures and boot than the earlier experimental session. Host load was uncontrolled. The timed-out repeat and this large variation limit what can be inferred from the initial gains.

