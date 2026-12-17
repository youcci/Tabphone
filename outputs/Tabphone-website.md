# Tabphone website

[Download the site](Tabphone-website.zip) · [See the launcher](Tabphone-website.png) · [Source and build guide](Tabphone-experimental-source.zip)

This is a private static website package. No public URL has been created. A visitor opens the hosted page in a recent 64-bit desktop Chromium browser with hardware WebGPU. A server delivers static files. The browser runs the guest, translates ARM64 instructions into WebAssembly and submits translated graphics commands to WebGPU. There is no remote phone or desktop companion.

## Starting a session

1. Choose your compatible prepared Carryseed files `rootfs.img` and `data.img` together or one at a time. This build was tested with 24B156. The site does not include iOS or prepare these files.
2. Select **Start** and keep the tab visible. Leave the original files unchanged until you stop. Boot can take several minutes.
3. When the Lock Screen shows the date, flashlight and camera, select **Swipe up**. Wait for the icons and wallpaper. Use the screen to tap or drag.
4. **Save & pause** can keep a single live checkpoint in the same tab. Select **Resume** there. Stopping, reloading or closing the tab discards changes. Checkpoints require additional RAM and can be refused if the guest is busy.

The browser needs cross-origin isolation, shared memory, WebAssembly JSPI and WebGPU. The guest reserves 3.75 GiB in addition to the browser’s memory, graphics buffers and private disk changes. A recent desktop with ample free memory is advisable. Neither image leaves the browser during the test. The console log may contain private information. Review it before sharing.

## Hosting

Unzip the 14 files together under one HTTPS origin. A local loopback origin also works during development. Keep disk images outside the site. Serve `.js` as JavaScript and the extensionless binary assets as `application/octet-stream`. Preserve the nested CPU worker and notices. Apply the response headers from `_headers` to the page and its assets. Configure these explicitly if the host does not read that file. Check the headers on the deployed URL. Double-clicking the HTML file on disk does not provide the required environment.

Before sharing publicly, review distribution rights for the runtime components and system images and provide corresponding source and notices where required. No installation of a compiler, extension or local server is required on a visitor’s computer.

## Verification

The ZIP is 9,478,593 bytes. Its SHA-256 is `06c39c542fc8bfb919917d0ffe74cee14307a1ab9b3d113252db77d7dec903ab`. All 14 files matched a fresh export from the extracted source package with the pinned SDK and prepared binaries. The build recipe is under **Website for visitors** in `unkernel-lab/README.md`. This package uses the original pinned Wasmdroid kernel, the normal guest clock, a 65,536-instruction JIT threshold, Metal resource batching and word-at-a-time module comparisons. Diagnostic telemetry is disabled.

## Browser results

On an Apple M4 Max, ARM64 Chromium 160 and [x86-64 Chrome 159 under Rosetta](Tabphone-website-x86.txt) opened the display and passed all 18 guest QuartzCore glass checks with the exported site. Both used the Mac GPU. The picker accepted both files together and individually. An incomplete pair or an empty second disk left Start disabled. Requests stayed on the test origin and used only GET. These checks do not prove compatibility or performance on native Intel or AMD PCs.

An ARM64 Chromium run from the unzipped site reached [Home with wallpaper](Tabphone-website-home.png), opened Clock, saved and restored the guest, opened [Stopwatch](Tabphone-website-stopwatch.png) and returned [Home](Tabphone-website-return.png). It also opened [Settings](Tabphone-website-warmSettings1.png) and displayed [Control Center](Tabphone-website-panel.png). The [measurement log](Tabphone-website-timings.json) includes the build hashes and timestamps. Both disks retained their original sizes and modification times.

| Measured action | Elapsed time |
| --- | ---: |
| Start to Home with wallpaper | 118.61 s |
| First Clock launch | 5.92 s |
| Pause and save | 0.53 s |
| Resume until the panel reconnects | 1.11 s |
| Resume through a tap to Stopwatch, including reconnection | 2.86 s |
| Reopen Clock, median of four | 1.81 s |
| Return Home, median of seven | 1.70 s |
| First Settings launch | 9.58 s |
| Reopen Settings | 1.88 s |

The busiest five seconds averaged 12.4 submitted updates per second. The peak one-second count was 33. These are canvas submissions. The test did not measure physical display latency. Weather was blank and Calendar initially showed an older date. One wallpaper process stopped during startup. Real-time interaction and full compatibility across apps remain unverified.

An earlier run needed two unlock swipes. It reached Home in 176.21 s and opened World Clock, but the test missed the selected globe at the resized display width. The revised detector includes the tab label and checks both clock rows. The earlier run was stopped during recognition. The site files stayed unchanged. Earlier full-system tests on x86-64 Chrome under Rosetta used the lab package and had incomplete wallpaper.

The [lab notes](Tabphone-browser-preview.md) include earlier full boots and separate experimental CPU trials. The lab ZIP also supports comparing engines. The visitor ZIP exposes only a system boot.
