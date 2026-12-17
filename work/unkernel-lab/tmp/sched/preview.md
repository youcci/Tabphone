### What SpringBoard does between pictures

I traced Linux context switches and counted guest ARM64 instructions during a [16-worker browser session](Tabphone-schedule.json). It used Carryseed 0.3.1, the experimental CPU with paired comparisons, ordinary touch delivery and the normal clock. The diagnostic build reached Home with wallpaper in 122.65 s. Clock opened in 5.91 s and Settings in 9.77 s. One CollectionsPoster process ended with signal 9. The session passed the QuartzCore glass check, showed [Control Center over Settings](Tabphone-schedule-panel.png) and returned to [Home after the drag](Tabphone-schedule-return.png). Weather was unavailable. Profiling adds overhead, so this run is excluded from speed comparisons.

The [scheduler report](Tabphone-scheduling.json) describes SpringBoard's main thread from the first input write through the matching frame in the browser worker. It tracked five process leaders over 93,383 events without a missing record or an invalid transition. The report corrected 1,832 short clock reversals across the five leaders, totaling 5.89 ms. The largest adjustment was 0.06 ms.

| Interval | Wall time | Scheduled | Runnable, waiting for CPU | Asleep | Complete slices | ARM64 instructions in those slices | Million instructions per scheduled second |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| First Clock | 5.861 s | 2.902 s | 21 ms | 2.938 s | 2.902 s | 571 M | 197 |
| Four reopens | 6.764 s | 6.237 s | 22 ms | 0.505 s | 6.236 s | 1,060 M | 170 |
| Five swipes from Stopwatch | 7.809 s | 7.534 s | 59 ms | 0.216 s | 7.450 s | 1,303 M | 175 |
| Continuous drag | 8.000 s | 7.918 s | 6 ms | 0.077 s | 7.781 s | 1,006 M | 129 |

Scheduled time includes emulation, guest kernel work, WebAssembly compilation and any host delay while the worker holds that virtual CPU. The instruction counts come from subtracting counters between switch-in and switch-out on the same virtual CPU. Each count excludes intervals clipped by a measurement boundary. For example, up to 40.3 million additional instructions could fall inside the drag. The [movement test](Tabphone-schedule-motion.json) detected 24 changed pictures in eight seconds.

The longest gap between changed pictures on the worker lasted 2.031 s. SpringBoard was scheduled for 2.010 s, asleep for 20 ms and waiting for a CPU for 0.37 ms. Adding a virtual CPU could recover little of this interval through shorter queueing. Holding the amount of work constant, the five swipes would need at least 521 million instructions per second on one thread to average half a second each, even allowing zero wait time. That is about three times the observed throughput. Reducing the work per swipe would lower that requirement.

The [thread samples](Tabphone-schedule-leaders.json) place 545 of 760 SpringBoard main-thread user samples in the interpreter during dragging. All 95 UIKit and 43 QuartzCore samples on that thread were interpreted. For the swipes, 551 of 699 samples landed in the interpreter. These are counts of time samples. The scheduler records and samples cannot establish a separate cost for each ARM64 operation.

Cold launch has a second constraint. During the first Clock launch, the SpringBoard leader slept for 2.94 s. Of this, 2.93 s began in a Linux futex call. The Clock leader itself retired 749 million instructions in complete slices. Its execution overlaps with SpringBoard. The samples also show 650 user-mode observations on icon service worker threads. A futex wait alone cannot identify the service responsible or prove the icon work delayed the launch. The scheduler table covers process leaders, so an idle or unobserved leader can coexist with active workers.

