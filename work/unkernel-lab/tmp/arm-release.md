## Two successful eight-worker boots

Both runs used the real guest clock. The browser drew the wallpaper, Calendar, Weather, Search and dock, then opened World Clock with one tap. The tests verified the Stopwatch screen and the Home grid after a swipe. Both runs preserved the input file sizes and modification times.

| Milestone | [Launcher run](Tabphone-ARM64-launcher.json) | [Profiled run](Tabphone-ARM64-profiles.json) |
| --- | ---: | ---: |
| Lock Screen and swipe | [151.2 s](Tabphone-ARM64-launcher-Lock.png) | [258.5 s](Tabphone-ARM64-Lock.png) |
| Full-color Home Screen from Start | [180.7 s](Tabphone-ARM64-launcher-Home.png) | [269.0 s](Tabphone-ARM64-Home.png) |
| Unlock to recognized Home grid | 29.4 s | 10.5 s |
| Tap to World Clock | [8.0 s](Tabphone-ARM64-launcher-Clock.png) | [9.3 s](Tabphone-ARM64-Clock.png) |
| Tap to Stopwatch | [2.1 s](Tabphone-ARM64-launcher-Stopwatch.png) | [2.1 s](Tabphone-ARM64-Stopwatch.png) |
| Swipe to Home | [2.2 s](Tabphone-ARM64-launcher-Return.png) | [1.7 s](Tabphone-ARM64-Return.png) |

These are elapsed times until the test recognized visible landmarks. Boot checks run about every three seconds, Clock checks every second and subsequent interactions every 350 ms, plus capture overhead. The test pauses eight seconds after it recognizes Home before tapping Clock. The Clock launch timing starts at the tap.

The unprofiled Lock Screen started with a black background. Two CollectionsPoster processes ended before the wallpaper appeared. The profiled guest logged separate launch and scene timeouts before a later attempt succeeded. Weather rendered its “Weather Unavailable” state. Both trials showed an early chronod breakpoint. Some services still miss deadlines, so a black background or incomplete widgets remain possible.

The browser logged actual translated QuartzCore draws including `glass_background_cr_lph`, `glass_background_sdf_cr_lph` and `glass_foreground_sdf_lph`. No Metal pipeline rejection or WebGPU error was observed in the successful runs. The test covers Home and Clock. Other apps and glass materials remain unverified.

## Try it locally

Close the native Carryseed app so the inputs stay stable. Double-click [Open Tabphone ARM64 Lab.command](Open%20Tabphone%20ARM64%20Lab.command) and leave its Terminal window open. Drag **Image**, **rootfs.img** and **data.img** together from Finder into Chrome, then click **Start**. Keep the tab in front. Wait for the date, flashlight and camera before clicking **Swipe up**. Give the icons and wallpaper time to fill in. **Stop** discards the in-memory disk changes.

