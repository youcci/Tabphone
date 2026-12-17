### ARM64 cache and branch checks

A diagnostic build of the preceding release counted work across four cores in three round trips. Before the first geometry message, the opening and closing medians were 287 million and 263 million ARM64 steps. There were 21.04 and 20.49 million attempts to chain to another compiled region. User-mode LSE operations accounted for 1.19 million and 1.09 million instructions. The previous code requested a helper to prepare the read and write mappings for about 47,200 and 41,300 of those operations. A separate event trace saw UIKit delivery before the first matching layer geometry. Its extra callbacks slowed the guest, so only the ordering is useful. Neither diagnostic was enabled in the timed build.

Three interleaved Chromium runs per build measured synthetic loops of 262,144 trips on one browser core. Each number is the median of three run medians. Each run used three warmups and seven timed samples. The last two tests pass a 32-bit test result between compiled pages. The last also transfers a value through a vector register.

| Loop | Previous | Current |
| --- | ---: | ---: |
| Skip two register blocks | 1.30 ms | 0.70 ms |
| Cross-page zero test | 1.70 ms | 1.10 ms |
| Zero test and vector transfer | 2.60 ms | 1.20 ms |

The threaded test alternated between pages separated by 4 MiB. It changed which pages competed for read and write permissions, then checked an exclusive update. Across two million instructions the number of load helper calls fell from 262,064 to 7. Both builds made two store helper calls and agreed on all eight memory values. The native tests also compared faults, the exclusive monitor, register state, carry and RAM with the interpreter. These loops deliberately amplify cache conflicts and skipped work. They do not predict a proportional improvement in app latency.

### Timing inside the guest

In a three-cycle diagnostic, compiled SpringBoard code recorded its first call to a layer position setter at median times of 191 ms on opening and 139 ms on closing. This call alone cannot identify a window. The first observed uniform scale change arrived at 968 ms and 550 ms. The current matcher sent the corresponding motion at 1,523 ms and 1,120 ms. These measurements start at worker input and use the next observation after the call. They can miss interpreted calls and include unrelated changes. Only the uninstrumented browser test above determines whether the interaction passed.

A second diagnostic sampled user-mode translated instructions in three cycles. QuartzCore accounted for about 80% of backboardd samples during opening and 82% during closing between motion and the next matching surface. A nearest-neighbor sampling loop accounted for 6.95% and 7.33% of those backboardd samples. The profile measures instruction distribution, not elapsed time. A two-cycle follow-up counted a one-pixel source step in 88% and 89% of that loop's visits, making contiguous rows a candidate for batching.

### Where to focus next

1. Measure the time spent waiting for event delivery and the time SpringBoard spends handling the event separately. Keep the probes out of frequently called layer setters. For an earlier presentation, require geometry from the guest that identifies the accepted transition.
2. Profile the guest drawing work between first motion and the next matching surface. Look for tile operations that can share a WebGPU submission without exposing incomplete results to the CPU. Verify page aliases, faults, memory ordering and CPU reads on the other cores before deferring a write.
3. Track elapsed time from input through the final surface, including the first cycle after restore. A faster animation by itself still leaves the user waiting for the app.

