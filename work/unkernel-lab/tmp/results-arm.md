### Full browser tests of both CPU builds

All three trials ran separately in Chromium 160 at normal guest speed. Each used eight CPU workers, the same compilation threshold and a 60 Hz display request. The columns for reopens and Home swipes show the median of four and seven verified interactions, respectively. A dash indicates a failed test.

| Static build | Full Home | First Clock | First Settings | Clock reopen | Swipe Home | Changes in 8 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Reference](Tabphone-sequence-control.json) | 158.65 s | 5.97 s | 8.17 s | 1.66 s | 1.60 s | 32 |
| [JIT memory checks](Tabphone-sequence-jit.json) | 127.55 s | 5.94 s | 8.18 s | 1.63 s | 1.65 s | 26 |
| [Interpreter sequences, incomplete](Tabphone-sequence-interpreter.json) | 126.56 s | 5.89 s | 7.95 s | 1.61 s | 1.49 s | — |

The reference boot includes a startup retry after 46.97 seconds. Both modified engines lost a wallpaper process to signal 9, then displayed the wallpaper on Home. These single runs do not establish a boot improvement. The JIT build rendered [Home](Tabphone-sequence-jit-home.png) and [Control Center](Tabphone-sequence-jit-panel.png). Its longest pause in visible icon motion was 1.99 seconds, up from 1.23 seconds on the reference. The register loop speedup did not carry over to app opening times. Neither CPU change is enabled in the visitor site.

The interpreter run reached both apps and returned to Home seven times. During the subsequent drag, the browser rejected a fixed-function QuartzCore fragment program with an AIR dynamic index error. The display service aborted. The incomplete record includes only earlier verified screens, and the final check of the selected disk files did not run. This shader translator was shared across all three builds.

