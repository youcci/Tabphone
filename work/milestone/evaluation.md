### Core Animation and kernel work

This experiment uses the warmed Home checkpoint with a suspended Clock app, the compact display, four ARM64 workers and fresh desktop Chromium processes. Each run taps the same Clock icon and waits four seconds after a readable World Clock frame before using Swipe up. The timing starts at input. The first matching new guest surface after GPU completion ends it. The launch screen and interpolated frames cannot complete either measurement.

The isolated kernel-mode test checks a sequence of eight paired integer stores, four vector loads, four vector stores and eight paired integer loads. It verifies all 16 output registers both within one page and with the loads or stores crossing a page boundary. On this Mac the median time per 65,536 iterations was 2.7 ms before pair grouping and 1.1 ms with grouping. The measurements used eight timed samples per build. This loop covers just one portion of the emulated workload.

The following measurements used the release HTML. The animation rates count different hashes of a downsampled canvas from the first to the last GPU-completed layer draw during the interaction. They can include long pauses between stages of a gesture. They exclude the wait for the first layer update and for the final guest frame. They are neither guest FPS nor a measurement of every frame reaching the physical display. Readbacks introduce overhead.

| Run | Reopen Clock | Return Home | Opening layers | Closing layers |
| --- | ---: | ---: | ---: | ---: |
| Screen capture | 23.531 s | 39.103 s | 47.6 FPS | 9.3 FPS |
| Launcher check | 58.850 s | 38.656 s | No matching animation | 29.0 FPS |

For the first run, motion began 11.69 seconds after the tap and 3.82 seconds after Swipe up. The compositor showed 123 distinct opening frames over 2.56 seconds. During the return it showed 149 over 15.90 seconds, with a gap of 11.73 seconds. The finished guest display arrived about 19.4 seconds after the last of those frames. Median SwapEnd transport and presentation took 2.58 ms. The launcher check under heavy CPU contention produced no extra opening frames. It recorded 117 distinct closing frames with a maximum gap of 0.57 seconds. The first appeared 20.65 seconds after the swipe. The targets of under 10 seconds per interaction and 15 FPS in both directions have not been reached together.

The build passed 412 Rust tests and 20 component tests. In Chromium, the launch and return checks classify the new guest surfaces independently of the layer pass. The test checks input-file timestamps and restricts page traffic to the loopback document. The display tests also cover the transition to Canvas on device loss, cancelling motion on a swap and reduced motion.

The earlier build had medians of 21.518 s for Clock and 25.406 s for Home in separate tests. The one-minute host load average was about 20 during the first run and exceeded 80 during the launcher run on a Mac with 16 logical CPUs. A separate compilation on the Mac was active during part of testing. The measurements do not establish an end-to-end speedup or a sustained frame rate. A separate trial of a scheduler that slowed other virtual cores took 47.5 s to return Home, so that policy is excluded.

An earlier diagnostic run without the range index visited roughly 304 million software TLB entries on the sampled core. A run with the index visited about 18 million. A comparison of the banked and single kernel caches showed roughly 2 million versus 24 million evictions on root switches. These counters cover different runs with different amounts of guest work. They describe the cache mechanisms and cannot predict app latency.

