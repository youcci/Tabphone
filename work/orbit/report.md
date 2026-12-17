Three additional round trips counted the instructions in successful groups that the previous JIT would have split. The lookup savings estimate compares the new grouping with the old width, addressing and register rules on those same groups. It excludes misses and possible extra work on other instructions. The counters add overhead, so these runs contribute no timing results.

| From input to first matching guest geometry | ARM64 operations in newly combined groups | Estimated page checks avoided | Compiled region entries | Returns from compiled regions via RET |
| --- | ---: | ---: | ---: | ---: |
| Opening | 10.37 million | 3.95 million | 22.12 million | 6.21 million |
| Closing | 10.03 million | 3.76 million | 21.13 million | 5.99 million |

A region entry can load several registers before the selected basic block runs. Most returns also require checking the address space and destination before jumping to the next compiled region. These are candidates for the next ARM64 profile. Region transitions are internal to the emulator and need not cross into JavaScript.
