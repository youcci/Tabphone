### Where SpringBoard leaves the JIT

Two diagnostic builds followed the period between SpringBoard's first observed event dispatch and the first window geometry that matched the transition. Each ran three round trips with four cores. The first counted runs that executed at least one translated instruction. The table shows medians per action. A run can contain many linked regions.

| SpringBoard work before motion | Opening Clock | Returning Home |
| --- | ---: | ---: |
| Compiled ARM64 instructions | 159,909,564 | 144,645,356 |
| Interpreter instructions | 3,514,815 | 2,416,568 |
| Runs of translated code | 506,893 | 334,994 |
| Runs shorter than 32 instructions | 269,530 | 174,394 |
| Runs ending at an uncompiled target | 456,077 | 304,079 |

The second build classified cold dispatcher misses by the branch that preceded each lookup. Returns accounted for a median 81.2% on opening and 82.9% on closing. These are counts of transfers. The time spent executing the code between transfers may be much larger than the time spent on the transfers themselves. The two builds observed different runs, so the counts need not match.

Two experiments each ran six round trips without the diagnostic counters. Reusing the fetch translation across compatible cold branches gave medians of 4.012 seconds to reopen Clock and 3.163 seconds to return Home. Following the address after a call while discovering a user-mode region gave 4.751 and 3.369 seconds. Neither change produced a consistent improvement. Both are excluded from the build.

The same run counters were then tested with the two sets of hints from the controlled comparison. Each row gives the median of three event-to-geometry intervals in one diagnostic browser session per hint set. Counts are normalized to the SpringBoard instructions in each interval. These sessions overlapped compilation and tests, so their times are excluded. The main-core trace also missed the older ten-second opening threshold.

| Saved hints | Exits to cold code per million instructions opening | Same count closing | Interpreter share opening | Interpreter share closing |
| --- | ---: | ---: | ---: | ---: |
| Main worker | 3,630 | 2,459 | 2.65% | 1.76% |
| All workers | 3,263 | 1,621 | 2.22% | 1.22% |

These traces show fewer exits on the median action with all-core hints. On the third Clock reopening the main-only count was slightly lower, at 2,099 against 2,219. A hint changes the point at which the JIT compiles a region. It can add compilation work to the first visit even when it saves interpreter work on later visits.

