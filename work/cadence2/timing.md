### How much time the cold path takes

A separate instrumented build sampled about one in sixteen SpringBoard user-mode calls to the JIT. From the first observed event dispatch to matching motion it measured the call and the interval until the next JIT entry on that core within the same execution slice. For a call ending at an uncompiled target, that interval includes interpreter work, interrupt and timer checks, and preparation for the next entry. A zero-step lookup that returned the same outcome is also included. The time inside a call that ran translated code is excluded from the cold estimate, including any cost of leaving that code.

| Median of three actions | Opening Clock | Returning Home |
| --- | ---: | ---: |
| Sampled JIT calls across the workers | 59,242 | 31,701 |
| Instructions between a translated run ending at a cold target and the next JIT entry | 4.5 | 4.6 |
| Estimated cold work across workers | 282 ms | 167 ms |
| Cold share of sampled JIT calls and intervening work, by time | 19.6% | 17.7% |

The diagnostic used each worker's browser clock. It subtracted the mean time for back-to-back clock reads and capped individual durations at 100 microseconds to limit the effect of long pauses. For each of three groups it multiplied mean sampled durations by observed call counts. The groups were translated runs ending at a cold target, zero-step lookups ending at a cold target, and all other outcomes. More than 98% of sampled cold calls had a following entry in the same slice. Clock granularity, probes, compilation, scheduling and missing samples all affect the estimate. The workers overlap and their times cannot be subtracted from the interaction's wall time.

The estimated fraction was 19–24% opening and 15–20% closing. Reducing the cost of short interpreted runs is one opportunity. Most of the sampled time was inside other JIT work, including translated execution and compilation.

