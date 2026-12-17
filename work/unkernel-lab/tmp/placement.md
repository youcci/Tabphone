### Testing where SpringBoard runs

Each virtual CPU has an independent cache of ARM64 blocks. In the [16-worker control](Tabphone-near-control-sampled-placement.json), SpringBoard's main thread ran on 13 different CPUs over five returns from Stopwatch. It changed CPU 16 times within those gestures. Its busiest CPU accounted for 22% of its scheduled time. In the drag, it used three CPUs with two changes. In the [profile with expanded regions](Tabphone-near-sampled-placement.json), the same thread used seven CPUs during five swipes, with four changes. This motivated the local `LAB_HOME_CPU` experiment. It changes the Linux affinity of SpringBoard's leader about a minute into launchd. Existing workers keep their masks. Threads created later can inherit a mask. The host can move its own browser threads.

Three instrumented placement trials never reached the display service. The [scheduler records](Tabphone-near-stalls.json) include an earlier control failure as well. In all four, the last events on SpringBoard's and backboardd's main threads were futex sleeps between 9.32 and 9.86 seconds on the guest scheduler clock. The two longer placement trials confirmed CPU 3 at the second status poll, after both leaders stopped waking. The third ended at its 60-second deadline without confirmation. These failures preceded the intervention, so they cannot measure its impact on app interactions.

During the [first 55 seconds](Tabphone-near-services.json), all four stalled tests had zero CPU observations for runningboardd. All four tests that connected had runningboardd samples by 16 seconds and later wakeups on both UI leaders. The time sampler cannot establish whether a process is absent, asleep or running between samples. These observations identify when the starts diverged. They do not identify the dependency responsible.

The [unprofiled CPU 3 session](Tabphone-near-placement.json) connected and confirmed the requested mask in the guest. The closest [unrestricted control](Tabphone-near-control-16-repeat.json) used the same binary hashes, clock and runtime settings. The unprofiled session confirmed the affinity at the time of the request. Without a scheduling trace, we cannot verify the placement of every later slice.

| Session | Home with wallpaper | First Clock | First Settings | Clock reopen | Return Home | Changes in 8 s | Longest pause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Unrestricted | 96.93 s | 5.66 s | 8.34 s | 1.56 s | 1.51 s | [34](Tabphone-near-control-16-repeat-motion.json) | 2.22 s |
| CPU 3 | 108.78 s | 5.60 s | 8.82 s | 1.47 s | 1.57 s | [35](Tabphone-near-placement-motion.json) | 1.60 s |

The phone [returned to the app grid](Tabphone-near-placement-return.png) without a GPU rejection or a recorded signal 9 in either run. One comparison with mixed results gives little reason to restrict the scheduler. The default setting is unchanged.

