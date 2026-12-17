### Timing inside the guest

In a three-cycle diagnostic, compiled SpringBoard code recorded its first call to a layer position setter at median times of 191 ms on opening and 139 ms on closing. This call alone cannot identify a window. The first observed uniform scale change arrived at 968 ms and 550 ms. The current matcher sent the corresponding motion at 1,523 ms and 1,120 ms. These measurements start at worker input and use the next observation after the call. They can miss interpreted calls and include unrelated changes. Only the uninstrumented browser test above determines whether the interaction passed.

A second diagnostic sampled user-mode translated instructions in three cycles. QuartzCore accounted for about 80% of backboardd samples during opening and 82% during closing between motion and the next matching surface. A nearest-neighbor sampling loop accounted for 6.95% and 7.33% of those backboardd samples. The profile measures instruction distribution, not elapsed time. A two-cycle follow-up counted a one-pixel source step in 88% and 89% of that loop's visits, making contiguous rows a candidate for batching.

