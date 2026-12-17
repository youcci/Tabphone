A separate diagnostic build replayed three round trips with counters on the executed paths. For each region it also counted how many integer loads and stores the old shared entry and exit would have issued on the same invocation. The table shows median reductions across the three runs. It counts Wasm accesses to the integer register file including SP. It excludes registers passed as arguments, SIMD registers, condition codes, and guest data reads and writes. The instrumentation adds work, so its timing is excluded.

| Interval from input | Register loads avoided | Register stores avoided | Fewer loads | Fewer stores |
| --- | ---: | ---: | ---: | ---: |
| Opening to first geometry | 34.93 million | 12.42 million | 22.7% | 9.6% |
| Closing to first geometry | 37.04 million | 13.54 million | 23.1% | 9.9% |
| Opening to first matching surface | 202.60 million | 67.33 million | 18.8% | 7.7% |
| Closing to first matching surface | 154.25 million | 45.91 million | 20.8% | 7.6% |
