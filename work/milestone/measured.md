### Core Animation and kernel work

This experiment uses the warmed Home checkpoint with a suspended Clock app, the compact display, four ARM64 workers and fresh desktop Chromium processes. Each run taps the same Clock icon and waits four seconds after a readable World Clock frame before using Swipe up. The timing starts at input. The first matching new guest surface after GPU completion ends it. The launch screen and interpolated frames cannot complete either measurement.

The isolated kernel-mode test checks a sequence of eight paired integer stores, four vector loads, four vector stores and eight paired integer loads. It verifies all 16 output registers both within one page and with the loads or stores crossing a page boundary. On this Mac the median time per 65,536 iterations was 2.7 ms before pair grouping and 1.1 ms with grouping. The measurements used eight timed samples per build. This loop covers just one portion of the emulated workload.

LIVE_RESULTS

The earlier build had medians of 21.518 s for Clock and 25.406 s for Home in separate tests. Host load varied substantially during this work. A separate compilation on the Mac was active during part of testing. The measurements do not establish an end-to-end speedup or a sustained frame rate. A separate trial of a scheduler that slowed other virtual cores took 47.5 s to return Home, so that policy is excluded.

An earlier diagnostic run without the range index visited roughly 304 million software TLB entries on the sampled core. A run with the index visited about 18 million. A comparison of the banked and single kernel caches showed roughly 2 million versus 24 million evictions on root switches. These counters cover different runs with different amounts of guest work. They describe the cache mechanisms and cannot predict app latency.

