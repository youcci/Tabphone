#### Sixteen CPU workers

The lab now accepts the maximum of 16 CPU workers supported by the pinned SMP kernel. This host has 12 performance cores and four efficiency cores. I ran both CPU builds again with 16 workers and otherwise unchanged settings. The browser verified the CPU count. Within each build only the launcher and the kernel worker script changed compared with 12 workers.

| Session | Full Home | First Clock | First Settings | Median Clock reopen | Median Home swipe | Visible changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Experimental CPU](Tabphone-fold16.json) | 96.25 s | 5.66 s | 8.16 s | 1.61 s | 1.53 s | 24 |
| [Unmodified CPU](Tabphone-fold16-control.json) | 113.83 s | 10.62 s | 8.30 s | 1.55 s | 1.71 s | 29 |

The experimental CPU reached [Home](Tabphone-fold16-home.png), displayed [Control Center](Tabphone-fold16-panel.png) and returned to [Home after the drag](Tabphone-fold16-return.png). The control reached [Home](Tabphone-fold16-control-home.png) after one CollectionsPoster process ended with signal 9. It displayed [Control Center](Tabphone-fold16-control-panel.png) and [Home after the drag](Tabphone-fold16-control-return.png). Both sessions passed the guest QuartzCore glass check. Weather was unavailable on both Home Screens. I verified the sizes and modification times of the input images were unchanged.

For five swipes from Stopwatch, the median time to the first submitted Home frame was 1.36 s in both builds. The [experimental drag](Tabphone-fold16-motion.json) averaged 3.00 visible changes per second with a 1.47 s maximum pause. The [control drag](Tabphone-fold16-control-motion.json) averaged 3.63 with a 1.68 s maximum pause. The busiest five seconds after tapping Clock averaged 16.8 and 15.0 canvas updates per second respectively. These peaks can include repeated pictures.

The shortest boot was 6.25 seconds over the 90-second target. Increasing CPU workers did not improve continuous motion in either trial. Both CPU options and the larger worker count remain lab settings. The [visitor site](Tabphone-website-color.md) is unchanged.
