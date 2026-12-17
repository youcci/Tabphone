# Tabphone browser build with conditional color transfer

[Static website](Tabphone-website-color.zip) · [Source and build guide](Tabphone-lab-source.zip) · [Test record](Tabphone-website-color-timings.json) · [Home Screen](Tabphone-website-color-home.png)

This private build runs the system in the browser. Serve all 14 files together over HTTPS with the headers in `_headers`. The [hosting guide](Tabphone-website.md) describes the setup. The original visitor ZIP in that guide is unchanged. This package has a newer Metal translator and retains the standard ARM64 emulator. It has no CPU profiler, benchmark controls or shader trace enabled. No site has been published.

A visitor needs a recent 64-bit desktop Chromium browser with hardware WebGPU, WebAssembly JSPI, shared memory and enough available RAM for a 3.75 GiB guest and browser overhead. No desktop companion or browser extension is needed. The visitor still needs to choose compatible prepared Carryseed `rootfs.img` and `data.img` files. They are read locally and are excluded from both archives. Closing or reloading the tab discards the session.

The translator handles two additional conditional color transforms in the guest QuartzCore shader. The previous compiler rejected both with the same error text seen during a failed drag. The [30-case WebGPU suite](Tabphone-color-checks.json) passed, including full pixel comparisons for those two programs. That test does not cover all Metal programs or all apps. See the [experiment report](Tabphone-browser-preview.md) for the failure, limits and a separate drag test.

## Verification

The site was rebuilt from the extracted [lab source](Tabphone-lab-source.zip) with the prepared binaries and pinned SDK, and compared byte for byte. The ZIP is 9,493,686 bytes with SHA-256 `37a2dd614d4ed32d46fefd049113fc0bdc71234e629c7c51e9a2aa7084da33b1`.

An ARM64 Chromium 160.0.8195.19 session used the static site at normal guest speed. It reached Home with wallpaper, opened Clock, paused and resumed, switched to Stopwatch, opened Settings and displayed Control Center. The input files retained the same sizes and modification times.

| Action | Measured time |
| --- | ---: |
| Start to full Home | 111.72 s |
| First Clock launch | 5.89 s |
| Save and pause | 0.63 s |
| Resume to panel connection | 1.34 s |
| Resume through a tap to Stopwatch | 3.12 s |
| Reopen Clock, median of four | 1.70 s |
| Swipe Home, median of seven | 1.72 s |
| First Settings launch | 8.81 s |
| Reopen Settings | 1.64 s |

The most active five seconds after tapping Clock averaged 12 canvas updates per second. Canvas updates can include duplicate frames. On the initial Home Screen the Weather widget was blank and Calendar showed an older date.

Chrome 159.0.8154.59 on macOS with x86-64 renderer processes translated by Rosetta connected to the display and passed all 18 guest glass readbacks. The x86-64 check stopped at the display connection. No native Intel or AMD PC test was performed.
