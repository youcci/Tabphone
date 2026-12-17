| Visible result | First run | Second run |
| --- | ---: | ---: |
| Home with dock and wallpaper | 9 min 12 s | 10 min 23 s |
| World Clock | 24.5 s | 30.1 s |
| Stopwatch from World Clock | 4.2 s | 5.0 s |
| Home from Clock | 6.7 s | 6.7 s |
| Settings | — | 32.1 s |
| Home from Settings | — | 14.5 s |
| Control Center from Home | 13.9 s | 21.0 s |
| Home button to dismiss Control Center | — | 8.8 s |

The first run opened Control Center after Clock. A tap outside the controls failed to dismiss the panel within 110 seconds. In the second run the test opened Settings before Control Center and used the Home button to dismiss it. The second run needed one additional wake and recorded a breakpoint in the guest ChronoCore service. Both runs completed the background and foreground glass passes. The second run finished every check with no rejected GPU calls, command buffers or pipelines and unchanged modification times on the three input files.

These are two observations on one Mac. The emulator still takes seconds to react to gestures and tens of seconds to start apps. Timings include guest execution, display updates and the time until the next sample. They do not measure smoothness or guarantee that other apps or system builds will work.

For a separate controlled check I timed Start through the first launchd log entry in six fresh four-core Chromium sessions, with the same 28-buffer guest test in each run. The old build took 12.78, 12.58 and 12.48 seconds. The new build took 9.66, 9.70 and 9.70 seconds. Median time to launchd fell by 23%. Home and app initialization happen later.
