# Tabphone Lab

Use **Open Tabphone Lab.command** in the outputs folder, or run `node server.mjs --open` from this directory. Keep the terminal open. For system boot select **rootfs.img** and **data.img**. For comparison also select **Image**, the kernel used by Vetro. Choose the guest kernel in the selector. The 0.3.1 option is enabled when its separate build is present. The system mode is experimental. The existing Tabphone launcher still uses Vetro.

- **Compare with Vetro** creates a fresh one-core guest on each backend, runs the capability check and iOS tools, runs the Foundation test, then checks Metal. The two sets of 18 pixels must match. These are elapsed times in a dedicated Web Worker. Stop ends the current run.
- **Experimental system boot** runs four unkernel CPU workers and uses 3 GiB of guest RAM by default. It runs the Metal check before launchd. Use Power if the panel sleeps, swipe up on the Lock Screen and tap or drag on the display. Save & pause keeps a single checkpoint in the current worker. Resume creates a fresh VM with the saved memory and the existing disks and GPU resources. Stop, reload or closing the tab discards it. The console reports guest RAM, active processes and JIT counters.

The server supplies a fixed set of browser assets via loopback GETs and sets the isolation headers for shared memory. It has no endpoint for VM files or guest execution. Input files are File objects selected locally. Vetro and unkernel share the same LocalDisks implementation, with a read-only root volume and disposable in-memory data and scratch writes. Do not edit the selected files while a session is open. The browser needs hardware WebGPU, WebAssembly JSPI, shared memory and workers. Testing used desktop Chromium on Apple Silicon.

## Implementation

- `worker.mjs` boots the pinned Wasmdroid unkernel kernel with its bundled initramfs disabled and the prepared Carryseed ext4 Linux root as /dev/wdb. The data image is /dev/wda. /dev/wdc is the private Metal relay disk. Only the system guest runs kwbox for virtual socket connectivity to its own loopback panel. There is no Internet proxy.
- `fp/` and `fp16.inc` add a register-only floating-point fallback in the guest ikernel SIGILL path. kwemu still runs the ARM64 code. Only an unsupported FP operation is decoded by the existing Vetro FP library linked into the guest as ARM64. Memory and control-flow instructions are rejected. Both benchmarks load the identical guest ikernel in tmpfs. The lab uses the workspace Carryseed source at 8b8d85c, separate from the installed application.
- `build-ikernel.sh` adjusts the commpage clock in an isolated source copy. The pinned kwemu exposes a 1 GHz counter based on retired instructions on each CPU. A timer could stop when the thread went to sleep. The lab uses Linux CLOCK_MONOTONIC at this counter frequency, retaining Carryseed's normal conversion to a 24 MHz Darwin timebase. Vetro uses its original counter. This adapter is specific to these two emulators.
- `session.mjs` passes input and early software frames over guest vsock. A Metal present uses the same direct IOSurface path and guest shader translator as Tabphone. Live glass status only updates after the conformance process exits. No simulated Home Screen is provided.
- `client.mjs` collects measurements. `validate.mjs` rejects unsuccessful or incomplete tools, missing draws, duplicate readbacks and GPU errors. `benchmark.mjs` starts each trial in a new browser context, alternates backend order per pair and checks input sizes and modification times. Raw results include the byte hashes of both engines, the guest payloads and the shader translator. The one-core comparison measures this particular stack, including emulated clock behavior and the terminal exchange. It cannot predict system boot, animation FPS or UI latency.

## Reproduce

Use the existing built Tabphone workspace, or unzip the lab source and run `sh build.sh` in the Tabphone directory first. See the parent README for the original build dependencies. Put symlinks to the three local Carryseed files in `Tabphone/inputs` for the automated tests. Run the following in the unkernel-lab subdirectory. The browser launcher needs none of the compilers once built. For a rebuild use Node 24, Xcode with iOS 27 SDK, Android NDK r27b for macOS (ANDROID_NDK overrides the path), CMake, Ninja, Python 3, bsdtar and the workspace nightly Rust toolchain with rust-src. The first preparation can fetch pinned open-source dependencies. Browser tests use Playwright Chromium with hardware WebGPU.

```sh
bash prepare.sh
node --test test.mjs
cargo +nightly-2026-10-25 test --manifest-path fp/Cargo.toml
node benchmark.mjs 6 results.json
node check-ui.mjs
node check-ui.mjs --boot --clock
```

The last command explicitly requires visible stock Home landmarks on build 24B156, a live system glass draw and then a visible Clock screen. It fails on timeout. Set BOOT_MS to change the observation window and LAB_CAPTURES to change the directory for screenshots. That experiment is independent of the paired comparison. The raw comparison JSON includes console arrival intervals for the Foundation probe. The first dispatch callback and the messages after the delayed callback and timer loop identify the phases. Several lines of output can arrive in one packet.

## Optional Carryseed 0.3.1 guest

The following commands build [the newer guest ikernel](https://github.com/everettjf/carryseed/tree/bd87e21b3bb9a41fcab53dddb2c9ccc596fe2065) alongside the original, then select it only for the specified runs. Run the ordinary preparation above first. Both versions use the same local disks, virtual device, in-guest Unix socket relay and WebGPU translator. The macOS Metal host is outside this experiment. VideoToolbox host messages are unsupported.

```sh
LAB_GUEST_VERSION=0.3.1 bash build-ikernel.sh
LAB_GUEST_VERSION=0.3.1 node benchmark.mjs 2 results-0.3.1.json
node check-ui.mjs --new-guest
LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 BOOT_MS=740000 node check-ui.mjs --boot --clock
LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 node server.mjs --open
```

The larger system experiment reserves 3.75 GiB for unkernel RAM. Both versions always benchmark at 2 GiB and one CPU. Do not compare the two differently sized full-system runs as a version speed test.

## Normal-clock ARM64 experiment

Use Node 24 for the TypeScript imports. First build both regular guests as above. In the lab directory, build the additional 0.3.1 guest and run the checks.

```sh
LAB_FAST=1 LAB_GUEST_VERSION=0.3.1 bash build-ikernel.sh
clang++ -std=c++20 -Itmp/carryseed-new/kernel cache-test.cpp -o tmp/check-cache
tmp/check-cache
node --test test.mjs
LAB_FAST=1 LAB_GUEST_VERSION=0.3.1 LAB_CPUS=8 LAB_SYSTEM_MIB=3840 LAB_JIT_BUDGET=65536 LAB_REFRESH_HZ=30 node server.mjs --open
```

The optional **Open Tabphone ARM64 Lab.command** launches this experiment with the normal clock and requests a 30 Hz display. Keep Chrome in front. Wait for the date, flashlight and camera before swiping. Some app icons can remain gray while the icon service runs. The workspace guest, Vetro and the ⅛ clock launcher remain available.

- The accelerated system guest uses the LSE atomics advertised by kwemu. During launchd startup the loader applies Carryseed's existing plain instruction forms to private shared-cache mappings. Only small headerless executable stub mappings with an exact stub pair and selected hot libraries' instruction sections are eligible. The corecrypto image is excluded. No changes are written to the selected disk images. The compiled guest only runs inside the virtual machine.
- The scheduler hints run at guest process startup. This avoids periodically enumerating processes and gives the compositor, widgets and apps a head start. Timers, watchdogs and screen content remain under iOS control. The panel queue keeps press and release events in order and coalesces backlogged moves.
- `LAB_CPUS` accepts four, eight, twelve or sixteen system workers. The last option is the maximum supported by this SMP kernel. The browser comparison always uses one CPU per guest and the regular ikernel. Extra workers have independent code caches and require more host memory.
- `LAB_JIT_BUDGET` selects 131072 (upstream), 262144, 65536 or 32768 retired instructions for promotion. The browser expands the multi-core kernel before tuning, verifies SHA-256 and adjusts the four fixed-size immediates for initialization, reset and adaptive cost. The upstream cost adjustment still applies. Unknown builds fail validation. The original bundle stays intact. The optional budget applies to unkernel only.

To compare the JIT setting alone, run the following command. Each pair uses fresh one-core browser guests and the regular 0.3.1 ikernel. The order alternates, and the measurements include the cost of checking and loading the kernel.

```sh
LAB_GUEST_VERSION=0.3.1 LAB_JIT_BUDGET=65536 node benchmark.mjs 4 tmp/jit-pairs.json --jit
```

### Profiling a full boot

Run one system test at a time. Use a separate capture directory for each run. Profile snapshots are cumulative. The 50 Hz sampler has one tick bit per CPU. Missed ticks and dropped events are separate counters. The instruction counter samples every 5,000,003 retired instructions. Raw local logs may contain guest paths and process identifiers.

Only trace builds include `trap-samples.inc`. The counters log one line per 8192 emulations on a given path in a guest process. The count, Linux PID and sampled code address are hexadecimal. T indicates a time register, W a rewritten page, J a numeric conversion, S SHA3, G generic authentication, R RCpc, A address forms, H half precision and X a concurrent rewrite. These events are diagnostic samples. Processes below the threshold produce no sample.

```sh
export LAB_PROFILE=1 LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1
bash build-ikernel.sh
LAB_CAPTURES=tmp/baseline BOOT_MS=880000 node check-ui.mjs --boot --allow-grid --clock
export LAB_FAST=1 LAB_JIT_BUDGET=65536
bash build-ikernel.sh
LAB_CPUS=4 LAB_CAPTURES=tmp/four BOOT_MS=880000 node check-ui.mjs --boot --allow-grid --interactions
LAB_CPUS=8 LAB_CAPTURES=tmp/eight BOOT_MS=880000 node check-ui.mjs --boot --allow-grid --interactions
```

The test records the live WebGPU shader, Lock Screen, Home grid and wallpaper separately. The optional interaction sequence opens Clock, selects Stopwatch and swipes up to return. It retries the Clock tap once only if Home is still visible after 45 seconds. The measurement includes the first attempt. Omit `--allow-grid` to require the wallpaper. The guest watchdog logs distinguish delayed launches from delayed scene creation.

## Timing diagnostic

Double-click **Open Tabphone Glass Lab.command** next to **Open Tabphone Lab.command** to start with the 0.3.1 guest, 3840 MiB and the diagnostic clock already selected. The optional guest build above is required for this launcher. Leave Terminal open. Wait for the wallpaper, click Swipe up once and allow the phone time to respond.

The optional clock experiment gives system services eight wall seconds per guest second. It changes the Linux guest's WASI time sources on all four CPU workers at bundle time. It also scales the gaps between scripted input events. It leaves WebGPU, browser measurements and the comparison worker on their normal clocks. The guest clock will fall behind real time. This mode is for checking deadline failures and graphics compatibility. Do not use it to claim real-time speed. No vendor files are modified.

```sh
LAB_CLOCK_DIVISOR=8 LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 BOOT_MS=920000 node check-ui.mjs --boot --clock --allow-grid
LAB_CLOCK_DIVISOR=8 LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 node server.mjs --open
```

By default the full-system test checks the stock wallpaper as well as the icons. The optional `--allow-grid` flag can open Clock after an independent ten-icon grid check. If the wallpaper is missing the test labels that capture as grid only and saves it separately. The application never uses either screen detector. The boot timeout is in wall milliseconds. To save captures elsewhere set LAB_CAPTURES.

Run `node check-captures.mjs /path/to/outputs` to validate the recorded test images separately. The source archive includes the check, with no iOS screenshots or private files. It expects the eighteen named captures in the results folder.

## Sources

The [Wasmdroid v10 kernel checksum](https://github.com/Aditya1404Sal/wasmdroid/blob/2e83d866d3a5c948dceed47a72fcf9486005729f/site/android-kernel.sha256) and [pinned unkernel sources](https://github.com/Aditya1404Sal/unkernel/tree/865724bf6140b5d5edeb31db6306db4a5afd8d74) identify the exact build. See vendor/LICENSE, vendor/LICENSE-MIT, vendor/THIRD-PARTY.md, ../Vetro/LICENSE, ../carryseed/LICENSE and ../virtual-metal/NOTICE.md. This local lab is separate from the Tabphone release. No firmware or VM image is bundled.

## Browser-only site and checkpoints

System mode reads only `rootfs.img` and `data.img` from the local picker. The comparison also needs `Image` for Vetro. Use stable copies and close other applications writing these files. The browser never uploads a disk. Keep the page in front and click **Swipe up** once after the date, flashlight and camera are visible. A normal boot can take several minutes. Guest services can miss deadlines while the background and widgets load.

**Save & pause** takes a single-use checkpoint of the live guest. Wait for a quiet screen and release the pointer before saving. The kernel parks its tasks, seals the private disk overlays and saves RAM. A busy GPU relay or a guest task that cannot park can refuse the save. After a successful save, **Resume** recreates the kernel, reconnects the panel and continues with the same WebGPU device and overlays. Keep the tab open. Stop, reload, tab eviction or loss of the device discards the session. Saving temporarily needs room for a second copy of guest RAM. **Save local log** exports recent console output and error lines only when you click it. Review guest logs for private data before sharing.

### Installing an IPA

Boot the system, press **Power** if the screen is asleep, and swipe up on the Lock Screen. After the Home Screen appears, choose **Install IPA** or drop a single `.ipa` on the installer row. Use a trusted unencrypted ARM64 iPhone build. You can try the included Hello example by building it with `bash build-hello.sh` on a Mac with the iPhoneOS SDK. Select `tmp/TabphoneHello.ipa`, then **Open Hello** and **Say hello**.

The browser worker passes file chunks into the running Linux VM over the existing local pipes. The VM uses its own Python standard library. The website has no upload route. The importer accepts single-volume ZIP archives up to 128 MiB with one `Payload/*.app` bundle, up to 384 MiB unpacked and 16,000 entries. Use stored or deflated entries. Links, special files, encrypted archives and unsafe paths are rejected. The guest checks the executable and handles installation. App Store encryption, unavailable services, missing frameworks or unsupported graphics can prevent installation or launch.

Carryseed's installer sees the staged directory only after a complete transfer, validation and rename. **Installed** requires a matching success receipt. **Open** sends the app identifier to Carryseed and reports the request. The app can still fail to launch. If the receipt times out, check iOS before submitting again. Wait until the installer finishes before saving. Installed apps are in the private overlay of this session. Stop, close or reload discards them. Compatible prepared disks need the guest installer and a Linux root with Python 3.11 or later and its standard library.

LaunchServices can rebuild the app database during installation even for tiny apps. The installer reports the current stage every 15 seconds and watches the receipt for up to 12 minutes. Keep this tab open. If the screen sleeps, press **Power** and use **Swipe up** on the Lock Screen.

Run the following checks in `unkernel-lab`. The last command requires a normal system boot environment like the one below, a fresh output directory and the two prepared disks. Screenshots and console text stay in that directory.

```sh
python3 -B check-ipa.py
node --test check-ipa.mjs check-public-data.mjs
bash build-hello.sh
node check-ipa-browser.mjs tmp/hello-check
```

#### Apple Maps and embedded MapKit views

The browser translates VectorKit's specialized Metal programs from the attached iOS disk. The vector stages cover 2D tile fills, outlines, road ribbons, terrain shading, glow, icons and text. Stage-specific resource lengths come from the AIR loads. Text uses the guest glyph atlas and transformation textures. Terrain and glow passes read the previous multisampled attachment. Patterned roads use the library's non-fetch variant with fixed WebGPU blending, which can differ at translucent intersections.

The browser device copies IOSurface pixels between processes. When the kernel cannot announce a GPU write, the guest driver publishes a new IOSurface seed after copying the completed pixels. Otherwise the system compositor can keep showing an old grid even while Maps is drawing new tiles. The display also ignores the smaller offscreen location preview.

Rebuild both the guest device and the Metal compiler before packaging the website. From the lab directory, run the following checks with the matching guest data image.

```sh
bash ../virtual-metal/build-guest.sh
(cd ../metal-bridge && cargo test --locked --lib && cargo +nightly-2026-10-25 build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown)
node ../app/check-maps.mjs ../inputs/data.img
node --test ../app/metal-tests.mjs
```

The browser test loads the libraries directly from the selected disk. It checks specialization, pipeline validation, a polygon draw and pixel values on both sides of a multisampled tile boundary.

To check the cross-process display path, cold boot with internet enabled and open Maps. Dismiss notifications and decline the location prompt. The permission sheet should contain a small map preview. After tile downloads, check for roads, place names and terrain behind the Places sheet. Drag and double-click to verify that the map updates at new positions and zoom levels. The compiler tests alone cannot catch a stale image in the system compositor.

#### Internet access for the entire guest through a private relay

Use the **Tabphone Internet** package for a normal browser tab. It includes a static system build and a loopback-only server. Run `node start.cjs` from the package or use the Mac launcher. Keep the generated URL private. Select the disks, check **Internet access for all apps** before **Start**, then install IPAs normally. Each session starts offline by default. Terminate the server with Control-C when done.

The browser runs the guest, app installation, ARM64 translation and WebGPU. The guest uses its original networking and TLS libraries. `relay-net.mjs` connects unkernel's network device to the matching private WebSocket path in the same origin. unkernel handles the virtual Ethernet interface, TCP packets and DNS aliases, then multiplexes outbound streams over Wisp v1. The relay resolves the requested host and dials a checked public IPv4 address. It opens connected UDP sockets per destination. DNS names and unencrypted traffic are visible to the relay. The counts in the page describe guest flows and incoming data. They cannot establish HTTP status or app success.

The relay package excludes the website's old IPA adaptation function. This build uses the ordinary install path for every app, even with internet enabled. The original IPA stays read-only. Carryseed can still sign unsigned executables in the guest as part of its normal installation process.

The server checks the request path, host and WebSocket origin. It only listens on 127.0.0.1 and issues a fresh random path each time. It limits clients, flows, message size and pending writes. Public IP addresses are pinned after DNS resolution. Local, private, link-local, multicast, reserved and host interface addresses are rejected. Only run trusted guest software. Internet access also allows background services to send data. This development server has no remote authentication or TLS front end. Keep it private.

The guest sees IPv4 aliases and the destination resolves at connection time. Wisp v1 reports connection failures as stream closures and does not propagate TCP half-closes. Checkpoints retain the name mapping. Apps should reconnect after a pause. Inbound port forwarding, local discovery, raw IP, IPv6-only destinations and ICMP are outside this implementation. Apple services, graphics, device checks and app-specific authentication can fail independently of network connectivity.

From the prepared lab build, install the relay build tools once. The browser package bundles its Node dependencies. Use a fresh output directory for each build. The last test makes a public HTTP HEAD request to example.com and a UDP DNS request for that name to 1.1.1.1. Omit `--online` for the local browser checks only.

```sh
npm ci --prefix relay --ignore-scripts
node --test relay/check.mjs check-ipa.mjs check-public-data.mjs
python3 -B check-ipa.py
node relay/build.mjs tmp/internet
node relay/check-browser.mjs tmp/internet --online
node tmp/internet/start.cjs
```

Add `--boot` to the browser check to use the prepared disks under `../inputs`. This starts a separate offline VM, checks the display service and the 18 glass readbacks and checks that the tab opened no relay connection.

For a clean source build, run the parent build and `bash prepare.sh` first. Use `LAB_GUEST_VERSION=0.3.1 LAB_FAST=1 LAB_FOREGROUND=1 LAB_SCALAR=1 bash build-ikernel.sh` for Carryseed and `KW_FOLD=1 bash kw-rebuild.sh` for the combined instruction kernel. The package builder selects the 16-worker normal-clock configuration. See the kernel build requirements below.

#### Loading public data in moschee.io on the older static website

Select **moschee.io public data** before **Start** in system boot mode, then install a trusted moschee.io IPA. The option starts off. To change it, start a new session and install the app again. The status beside the option shows the count of successful HTTP responses and the latest result. A successful response alone does not confirm that the app displayed the data.

The installer recognizes `com.youcci.moschee.io` builds with a supported Hermes 98 or 99 bundle and one known API address. It edits the unpacked session copy only. It substitutes an equal-length virtual URL, updates the bytecode checksum and adds an App Transport Security exception scoped to that virtual name. Unknown layouts fail with a message. Other apps install unchanged. Use the original IPA for device installs.

The virtual HTTP connection ends in the browser worker. unkernel handles DNS and TCP locally. The browser then uses CORS and HTTPS to fetch from the service selected by the app. The stage address maps to `https://app.moschee-stage.de/api/public/` and the production address maps to `https://app.moschee.io/api/public/`. Apply the exported `_headers` policy to the worker as well as the page. A different host policy or a change to the API's CORS settings can block requests.

This is a session-wide permission. Any guest process can reach the two virtual service addresses. Only install trusted apps. The worker allows GET and HEAD under the public paths, including query strings and the app's public client header. It omits cookies, authorization headers and referrers, refuses redirects, and has no fallback for other destinations. The API sees the browser's network address and request data. This does not provide sign-in, writes, push notifications, arbitrary image hosts or general internet access.

The location prompt uses Metal RGBA16Unorm, which requires WebGPU `texture-formats-tier1`. Render targets and transfers retain the original 16-bit normalized format. For linear filtering, the GPU copies the required levels into temporary half-float textures. This can round sampled colors. Run `node ../app/check-surface.mjs ../inputs/data.img` to check normalized storage, filtered mipmaps and the existing surface paths. On devices missing this feature the test skips the normalized format and the dialog can still fail.

Public-data sessions set `CA_DISABLE_GPU_PATH_FILLER=1` for QuartzCore to rasterize vector paths without the unsupported keyboard mask shader. WebGPU still renders the glass and composites the screen.

#### Dynamic loader compatibility

The accelerated Carryseed 0.3.1 build answers `TASK_DYLD_INFO` using the live
`__all_image_info` section of the shared cache's dyld. Carryseed maps this
section at the same guest address in each process, with private writable data.
The standalone loader's copy disappears during startup. Code that enumerates
loaded binaries, including crash reporters, may read the loader header before
the app renders its first screen.

Rebuild the system kernel before exporting the site. For the IPA configuration,
run `LAB_GUEST_VERSION=0.3.1 LAB_FAST=1 LAB_FOREGROUND=1 LAB_SCALAR=1 bash build-ikernel.sh`.
The checks below use a synthetic Mach-O segment and a device probe respectively.
For the second check, supply an exported fast lab site containing `ikernel-system`,
Xcode's iPhoneOS SDK and the prepared local files in `../inputs`.

```sh
clang++ -std=c++20 -Wall -Wextra -Werror dyld-info-test.cpp -o tmp/check-dyld
tmp/check-dyld
node check-dyld.mjs ./site
```

The browser check uses the site's system kernel for a short Foundation run.
It requires a nonempty image list and a readable 64-bit `MH_DYLINKER` header
obtained through the guest Mach API. It also runs the Metal readback checks.
The probe runs only in the test and stays out of the website.

### Website for visitors

To build the two-disk launcher from a fresh shell, use the normal lab preparation and the 0.3.1 fast scalar build. The optional Docker CPU rebuild is unnecessary. The comparison page remains available through the normal lab configuration.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1
export LAB_CPUS=8 LAB_FAST=1 LAB_JIT_BUDGET=65536 LAB_REFRESH_HZ=60
export LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1 LAB_SHARE=1 LAB_MODULE_KIB=1024
export LAB_SCALAR=1 LAB_WORDS=1 LAB_BATCH=1 LAB_VISITOR=1 LAB_TELEMETRY=0
node site.mjs ./visitor
node check-site.mjs ./visitor
LAB_STATIC=visitor LAB_CAPTURES=tmp/visitor node check-ui.mjs --boot --interactions --cycle-clock --extended
```

This export has one boot option, one guest kernel and eight binary assets. There is no comparison kernel, benchmark page or instrumentation in use. The normal guest checks still run. The two local disk files are never part of the site. Select both together or select one and then the other. The form clears an existing complete selection when starting a new pair. Use the same HTTPS hosting and isolation headers described below. Keep all files, including notices, together. Use a fresh output directory for each export.

### Static export

Run `node site.mjs <new-directory>` with the same environment variables as the launcher. For example, after building the accelerated guest, use this command for a normal-clock export with the default eight-worker scheduler.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1
export LAB_CPUS=8 LAB_FAST=1 LAB_JIT_BUDGET=65536 LAB_REFRESH_HZ=30
node site.mjs ./site-preview
node check-site.mjs ./site-preview
```

The check loads only the exported files under a path prefix on a temporary static origin. It checks the two-disk picker, nested CPU workers, 18 guest glass readbacks and the panel connection. It also checks for modified input sizes and timestamps, non-GET traffic and requests outside that origin. It stops before the Lock Screen. Full interaction tests are separate.

A static host needs HTTPS (or loopback for development), JavaScript MIME types on `.js`, and the response headers from `_headers`. Configure them explicitly on hosts that ignore the file. Serve the directory contents together at one origin. Keep private disk images outside the web root. No Node process or desktop application runs on the visitor's machine. The guest depends on hardware WebGPU, WebAssembly JSPI, shared memory, nested workers, Atomics.waitAsync and a 64-bit browser with enough memory. For ASTC 4×4 uploads the Metal bridge can expand shared CPU blocks to linear or sRGB RGBA8 with a local decoder when the WebGPU device lacks the corresponding compression feature. It preserves Metal's block pitch and heap sizes, charges expanded storage separately and encodes copies at the original position. The fallback handles 2D LDR uploads. GPU-private block sources, overlapping writes earlier in the command buffer, HDR and re-encoding back into compressed blocks remain unsupported. A hosted runtime still requires the visitor's own prepared and compatible images. The export excludes the images and captured guest data. It is a private test build. Include corresponding source and applicable notices before distribution.

Use `LAB_STATIC=./site-preview node check-ui.mjs --boot --interactions` with the same build environment to load the actual export for a full system test. Each requested asset must match its expected build bytes. The smoke check and interaction test leave the visitor’s own browser windows alone.

### Additional checks

```sh
cargo test --locked --manifest-path astc/Cargo.toml
node check-astc.mjs
clang++ -std=c++20 -Wall -Wextra -Werror fp-run-test.cpp -o tmp/check-fp-runs
tmp/check-fp-runs
cargo +nightly-2026-10-25 test --manifest-path fp/Cargo.toml
```

The ASTC test creates a WebGPU device without optional compression, blits synthetic full-size 4×4 and 8×8 data, and checks cropped edge pixels for both color spaces. The new decoder uses [astc-decode 0.3.1](https://crates.io/crates/astc-decode/0.3.1). Its notices and license are in `astc/`. The FP checks compare register changes against Vetro, including NaNs, rounding modes and source and destination aliases. Accelerated builds execute at most four adjacent supported half-precision operations per exception. They stop at a 4 KiB boundary, a single-step request, a different instruction or a rejected mode.

### Performance experiments

All switches below are optional. The diagnostic ⅛ clock is unsuitable for latency comparisons.

- `LAB_HALF=1` selects a separately built accelerated 0.3.1 guest. Use the same switch during `bash build-ikernel.sh`. With hardware half arithmetic absent, CoreGraphics and RenderBox can call the register-only Vetro implementation for selected half-precision moves, comparisons, additions and indexed vector multiply-adds. The guest checks 96 cases first. Unsupported FP modes return to the original instruction. Run `python3 check-half.py` on an ARM64 Mac for a separate comparison against physical FP16 hardware.
- `LAB_JIT_V2=1` selects unkernel's per-block function format on the primary and secondary workers. The default uses its existing per-region format. To compare the layouts with the same instruction budget, run `LAB_GUEST_VERSION=0.3.1 LAB_JIT_BUDGET=65536 node benchmark.mjs 3 layouts.json --layout`. In that comparison, stock means v1 and tuned means v2.
- `LAB_WORDS=1` fingerprints and compares whole 32-bit words plus the final one to three bytes in the JIT module cache. A match still requires all bytes to be identical. A complete private copy made by the SMP worker can be retained once. Run `node check-lookup.mjs` for an isolated hot-cache comparison in Chromium. It does not measure application launch time.

- `LAB_SCALAR=1` selects a separately built accelerated 0.3.1 guest. Set the same variable during `bash build-ikernel.sh`. On the emulated CPU without PACG, three frequently used register combinations in CoreFoundation call Carryseed’s existing keyed calculation from the private guest mapping. The Android build checks the compiler-generated leaf and the guest checks 96 operand pairs before use. The normal handler remains in place for other operands. Full tests require the installation log for this option.
- `LAB_REFRESH_HZ=15|30|60` selects the guest heartbeat. Frame timestamps in the test report count display updates submitted to the canvas. A requested rate is not a measured frame rate.
- `LAB_NO_ASTC=1` omits optional ASTC texture compression when requesting the WebGPU device. This tests paths on hardware without that feature. It has no effect on the browser platform or host CPU.
- `LAB_TELEMETRY=1` collects worker compile, disk, device features, outstanding Metal commands, event waits and GPU counters. Fingerprints estimate repeated byte sequences. `LAB_MODULE_KIB=256|1024|2048` also enables a bounded cache per worker, with full byte comparison on each hit. `LAB_SHARE=1` sends modules that have repeated across CPUs through private message ports. Each instance gets the current worker's own import table and memory.
- `LAB_ROWS=1` uses the separate relay built by `bash build-rows.sh` after the original guest kit is built. For a single complete GPU write to a single-plane surface, the relay preserves the inter-row padding. A read or a second write in the same submission retains the full path. The final row never includes trailing bytes beyond the allocation. Run `node check-rows.mjs` to compare output bytes on real WebGPU. The two telemetry fields `isolatedRasters` and `omittedUploadBytes` count eligible surfaces and pixel bytes saved before row metadata.
- `LAB_ASYNC=1` waits on outstanding Metal header reads in the kwblk host. `LAB_POOL=1` reuses up to 48 MiB of exact-size GPU readback buffers. `LAB_READ_AHEAD=1` batches sequential file reads into slices of at most 1 MiB. The private overlay is always consulted first.
- `LAB_LATENCY=1` requires eight workers and a separate guest built with `LAB_GUEST_VERSION=0.3.1 LAB_FAST=1 LAB_LATENCY=1 bash build-ikernel.sh`. This trial changes Linux scheduling within the guest. The slower 12-worker and reduced display trials remain opt-in for reproduction.
- Run `node check-ui.mjs --boot --interactions --app-resume` for Clock, a checkpoint in Clock, Stopwatch and the swipe Home. Use `--resume` instead for a Home checkpoint. `--extended` adds Settings and Control Center. `--soak` repeats app openings until at least 800 seconds from Start. Use `LAB_BROWSER` to specify another Chromium executable. Use `LAB_CAPTURES` to select a fresh results directory. `--allow-grid` records a missing wallpaper separately. Use the default strict check for a full-color Home pass.

The virtual Metal completion ring uses an eight-byte padding header even if exactly eight bytes remain. Run `node --test test.mjs ../app/metal-tests.mjs` to exercise every legal alignment. With telemetry enabled, `completionWraps` counts padded wraps and `shortPads` counts the eight-byte case. The latter previously left the guest reader waiting at a stale header. The panel counters track transport writes. A successful write alone does not establish that an app handled an event.

### Metal and input measurements

The following flags are independent of the private website build. Apply them to the normal eight-worker 0.3.1 configuration, including `LAB_GUEST_VERSION=0.3.1 LAB_FAST=1 LAB_SCALAR=1 LAB_SYSTEM_MIB=3840 LAB_CPUS=8 LAB_JIT_BUDGET=65536 LAB_REFRESH_HZ=60 LAB_CLOCK_DIVISOR=1 LAB_ASYNC=1 LAB_POOL=1 LAB_READ_AHEAD=1 LAB_MODULE_KIB=1024 LAB_SHARE=1 LAB_WORDS=1`.

- `LAB_BATCH=1` advertises Carryseed's SubmitBatch feature on the unkernel Metal device. Every message must have the expected size and belong to the client before any message is posted. The bridge processes descriptors in order. Telemetry counts batches and operations. It does not enable queue publication or managed resources.
- `LAB_MACH=1` selects a separately built guest. Also set this flag during `bash build-ikernel.sh`. With a 1 GHz emulated counter, the fast Mach time entry reads the Linux monotonic clock and converts to the same 24 MHz timebase. It keeps the standard signal and suspension checks and falls back on a clock error. A probe compares 64 results with the ordinary implementation before activation.
- `LAB_PARALLEL_IO=1` lets kwblk read independent slices of the selected files through browser promises. Up to 32 file reads can be in flight per disk. Each caller waits for all its chunks before copying. Requests for the same chunk share the read. Reads involving the private overlay use the ordinary synchronous path. `parallelMs` is the sum of overlapping file-read durations, so it can exceed elapsed time.
- `LAB_CA_ASYNC=1` omits Carryseed's `CA_DISABLE_ASYNCHRONOUS` launch override on the selected 0.3.1 guest. This lets Core Animation choose its normal layer scheduling. It does not force any draw to be asynchronous.
- `LAB_PACE=1` subtracts time spent on writes and timer delays from the toolbar swipe's scheduled waits. All 14 events remain in order. Direct pointer gestures and key timing are unchanged.
- `LAB_TIMELINE=1 LAB_TELEMETRY=1` adds swap diagnostics, Metal round-trip counters and test-only input and received-frame timestamps. The Playwright test labels guest frames from small color samples. The trace contains times, counters and screen categories only. The test saves separate screenshots and local logs. The transition report measures the first frame matching the destination at the browser page, before canvas submission. Its worker, sampling and canvas intervals overlap. It cannot measure physical display latency.
- `LAB_ACTIVITY=1` requires the timeline and uses unkernel's CPU time sampler at 100 Hz per virtual CPU. Leave `LAB_PROFILE` unset for this mode. The report counts samples by process and CPU tier for each detected transition and its longest frame gap. Approximate 50 ms bins use the midpoint of the logging interval. A missed tick is not classified as idle. JIT counters are cumulative across workers and can overlap. Profiling adds overhead.

With these environment variables exported, use a fresh capture directory for every run. Remove the last command if activity sampling is disabled.

```sh
LAB_CAPTURES=tmp/trial node check-ui.mjs --boot --interactions --cycle-clock --extended
node report.mjs tmp/trial
node report-timeline.mjs tmp/trial
node report-activity.mjs tmp/trial
```

### Rebuilding the ARM64 CPU for a system boot

The optional source builds need an ARM64 Docker engine on the build machine, about 10 GiB of RAM available to it and several gigabytes of free disk. The browser does not use Docker. Run `bash kw-rebuild.sh` after the normal lab preparation. The script runs in a temporary Linux build container with no host directory mounts. It imports the pinned unkernel Git tree and build scripts only. It downloads the public compiler and test dependencies, Linux and LLVM. It exports the SMP WebAssembly kernels with local SHA-256 files. Keep those pairs together. The original Wasmdroid download and the one-core comparison stay unchanged.

- `LAB_ENGINE=base` selects a rebuilt ARM64 emulator with the usual block cache.
- With `KW_RING=1 bash kw-rebuild.sh`, `LAB_ENGINE=ring` doubles only the storage for compiled blocks to 262,144 operation slots per CPU. The lookup table, 1,024-region pool, 291,840-slot nursery and JIT promotion policy stay at the baseline values. CPU allocation grows by 2 MiB per core inside the existing memory budget.
- `LAB_ENGINE=wide` selects 65,536 decoded blocks, 2,048 compiled regions and a ring for 262,144 operation slots per virtual CPU. Per-CPU allocation grows from 9 MiB to 18 MiB inside the same guest RAM budget. Member identifiers use 32 bits for the one-based index. The test in `kw-wide-test.zig` exercises the last index through publication, reuse and reset.
- `LAB_ENGINE=linear` keeps the baseline cache sizes and groups the comparison of consecutive ARM64 instruction words on revalidation. A followed direct branch always uses the existing per-op checks. The extra tests cover every word of all lengths from 1 to 64 at a page boundary and a pair of followed branches with cancelling offsets.
- All variants require `LAB_JIT_BUDGET=65536` and compile that threshold into the kernel. A fresh memory snapshot is required for every engine. The compiler stays in the guest WASM module and the browser executes the generated modules. Only the diagnostic builds use the new kernels. The default still verifies and loads the original pinned bundle.

Use the same lab configuration for each run. Include `LAB_BATCH=1 LAB_TELEMETRY=1 LAB_TIMELINE=1` and use different capture directories. The build downloads can be substantial. Set neither engine flag for the original website preview.

### ARM64 instruction counts

For a separate diagnostic kernel, use `KW_DIAGNOSTICS=1 bash kw-rebuild.sh`. This adds `engine-stats.wasm` with the baseline cache sizes and the SDK's instruction counters. Use `LAB_ENGINE=stats LAB_JIT_BUDGET=65536 LAB_TELEMETRY=1 LAB_TIMELINE=1` with the normal boot options. `check-ui.mjs` stores aggregate counters every 200 ms in `cpu.jsonl`. No raw instruction table, register values or addresses are copied into the log. The diagnostic compiler counts operations and adds overhead. Avoid comparing its wall times with regular builds.

Run `node report-kw.mjs tmp/trial` on a completed interaction run without a checkpoint. The report counts retired instructions across all virtual CPUs, including concurrent services. It uses whole sample intervals from the first complete CPU sample until the unlock swipe, and again between each recognized interaction and its first matching frame. It lists the uncovered start and end times. A transition with fewer than two complete samples has no measured work. Never use a counter interval that spans a VM reset. The operation histogram measures decoded handler calls. The JIT percentage uses guest instructions, which can differ from handler counts. The two distributions cannot be added.

### Separating interpreter work from compilation

Use `KW_LAYOUT=1 bash kw-rebuild.sh` for two layouts of the same linked baseline. `LAB_ENGINE=compact` keeps the A64 decoder, slow block lookup and compilation out of the main execution loop. `LAB_ENGINE=split` also keeps the decoded-op interpreter in its own function. Both use the same Binaryen memory and table lowering passes as the baseline.

For Chromium worker diagnostics add `LAB_HOST_PROFILE=1` to an eight-worker system test with `--boot --interactions --cycle-clock --extended`. Use a new capture directory without a checkpoint or comparison. The script attaches the Chromium profiler to the new test browser's dedicated workers for this origin only, about 20 to 36 seconds after Start and during the interactions. `host.jsonl` contains aggregate leaf counts by function category, without stacks or URLs. Run `node report-host.mjs tmp/trial` after completion. This counts worker samples, including waits and background activity. Anonymous WebAssembly functions can include generated JIT code. Secondary CPU entry includes waits. JS compile hits exclude work in the browser's own helper threads. Profiling changes timings. Use a separate run without it for speed comparisons.

- `KW_RETAIN=1 bash kw-rebuild.sh` adds `LAB_ENGINE=retain`. On conflicting lookups the surviving uncompiled block loses one eighth of its progress towards compilation, rounded up, instead of half. The new test exercises expiry, ties and a threshold change. The compilation threshold and all instruction checks stay the same.
- `KW_MOVES=1 bash kw-rebuild.sh` adds `LAB_ENGINE=moves`. Register moves, constant loads into registers and immediate additions use the same decoded arithmetic in the interpreter. The compiler retains their separate operation tags. A test combines 32-bit and 64-bit moves, register-relative adds and thread-pointer transfers.

The four build switches for layout, cache retention, moves and diagnostics may be combined. Each engine runs independently.

### Optional touch timing

This lab source adds two further diagnostics. Use the same normal-clock 0.3.1 build as for the eight-worker timing runs. Add `LAB_STAMPS=1 LAB_TELEMETRY=1 LAB_TIMELINE=1` for timestamped input. This measures a clock offset using six short console round trips to the guest before it launches iOS. Browser pointer events use their own event times. Toolbar swipes use their 8 ms schedule, starting at the click. Each touch is preceded by Carryseed's IDTM time message in the same socket write. A stale event carries zero. The normal arrival path stays enabled if calibration fails, the alternate guest is selected, or a checkpoint is restored. The guest makes the final decision about freshness at delivery. No guest clock or system deadline changes. The timeline report counts sent timestamps, including the unlock swipe. It does not assert HID delivery.

Add `LAB_CATCHUP=1` with `LAB_STAMPS=1` to drain toolbar events whose scheduled times have passed as soon as the worker can write again. Each point still has its own time and write. The ordinary pointer and key path is unchanged.

### Local component diagnostics

This experiment uses the matching prepared 24B156 image and e2fsprogs on the developer machine. Run `mkdir -p tmp`, then `python3 stage-map.py ../inputs/data.img >tmp/ios-stages.json` in the lab. It uses read-only debugfs and checks for the known ARM64e cache format and 4 KiB filesystem blocks. Only selected executable __TEXT file ranges are indexed. Keep the map and all diagnostic builds private. The static export command refuses a build with this map.

Add `LAB_TELEMETRY=1 LAB_TIMELINE=1 LAB_ACTIVITY=1 LAB_LIBRARIES=1` to a local non-static test with a fresh capture directory. After completing the interactions run `node report-libraries.mjs tmp/trial`. The process breakdown and component counts use the same whole user-mode samples. The script checks that their totals agree and reports a sample only once per interval group. It covers concurrent services, omits kernel and idle time and cannot attribute a stall to a given library. The split between decoded and compiled samples describes time, not instruction counts. The component map contains file offsets and category labels, no machine code. Neither map nor disk belongs in an exported package.

### Foreground scheduling trial

Build with `LAB_GUEST_VERSION=0.3.1 LAB_FAST=1 LAB_FOREGROUND=1 LAB_SCALAR=1 bash build-ikernel.sh`. Select the same four variables with the eight-worker settings. This separate guest gives SpringBoard, backboardd and wallpaper work earlier access to virtual CPUs than general extensions. It uses the actual PosterBoard capitalization. It leaves all eight CPUs eligible and preserves the normal clock and guest service deadlines. The earlier `LAB_LATENCY` CPU affinity experiment is separate. Neither switch applies to the simple visitor site.

### Measuring motion during a real gesture

`node report.mjs tmp/trial` includes the busiest five seconds after the first Clock tap, separately from the busiest five seconds of the entire run. The latter can include Lock Screen animations after an unsuccessful unlock. `node report-timeline.mjs tmp/trial` also reports the rate from the input to the first submitted matching screen and the longest gap within that transition. Both include unchanged updates.

For a separate continuous motion measurement add `--drag` to an interaction run with a timeline. After the last return Home, Playwright moves a single pointer left and right for nine seconds across empty space below the icons. The middle eight complete seconds are counted. The measurement compares 3,072 RGB samples in the icon rows to the last accepted picture. It requires a change larger than 24 in at least one channel at 1% of sample points. Animated widgets and the dock are outside this region. The report stores counts, longest gaps, and whether the original Home grid was recognized again. This is a proxy for visible changes during motion. It cannot verify display scanout or measure touch-to-photon latency.

Add `LAB_SCANOUT=1` to an instrumented run to count Metal display requests, completed full-size copies, host presentations and software panel frames. The display worker samples cumulative counts every 200 ms. Each motion report gives the precise interval covered by the first and last sample within its eight-second window. A presentation without a staged image can cause a guest scan, even if the image has not changed. The counters distinguish consecutive requests for the same surface. They don't imply that its pixels stayed identical.

With `LAB_STAMPS=1 LAB_SCANOUT=1`, use `LAB_DRAG_HZ=15`, `20` or `30` to test a limit on physical pointer movement. The first movement and release are preserved. If a move is pending at release it goes out before release with its original timestamp. Toolbar gestures keep their own schedule. The rate limits sent events, not rendering.

As an alternative to a fixed rate, `LAB_SWEEP=1` with these same diagnostics enables a local Playwright run with eight consecutive drags. It compares normal delivery, 30, 15 and 20 Hz and then the reverse order, restoring the initial grid when needed. The worker must confirm the new rate on each press. The test stops early if it cannot connect to the guest display service within 90 seconds. This mode is excluded from static exports.

Use `node report-motion.mjs tmp/trial` on a completed local test directory to group results by rate. The report includes raw repetitions, the longest pause between visible changes, and how many times the original screen and wallpaper returned. Movement writes count samples within the middle eight seconds. Pointer counts cover the full contact.

### Early boot reliability comparison

After both the regular and foreground fast scalar builds have been prepared, run `node check-start.mjs 3 tmp/early.json` with the normal eight-worker timing settings. Use a fresh output file. Each pair alternates the order of the two guests in separate private Chromium instances, verifies 18 distinct guest Metal readbacks, records the panel connection and waits for one display update. The 45-second measurement window can be changed with `LAB_EARLY_MS`. A timeout is a failed observation and the remaining pairs still run. The test stops each instance after measuring startup. An early frame does not establish that the phone unlocked.

For local stall diagnosis, add `LAB_START_WATCH=1`. At 27 seconds after setting up the guest console, a Linux task query counts threads belonging to selected system processes by state and wait channel. The test closes normal instances on their first frame, so those usually finish before this query. The query is excluded from static exports.

### JIT eviction history and interface code preparation

`KW_HISTORY=1 bash kw-rebuild.sh` adds a separately built `LAB_ENGINE=history` option. On each CPU the trial uses 96 KiB of space from the decoded instruction nursery for 4,096 entries. A displaced, uncompiled block can leave its remaining instruction countdown behind after accumulating 512 instructions. An entry is used once, only on the same virtual and physical addresses, and discarded on a full cache reset. Execution still requires a normal decode and current execute permissions. The test suite checks that replacing the instructions changes the result even when the previous countdown is available.

For a separate test, build and run with `LAB_GUEST_VERSION=0.3.1 LAB_FAST=1 LAB_SCALAR=1 LAB_UI_PREP=1`. The loader applies its existing instruction substitutions to seven additional named shared libraries during launchd setup in the temporary guest mappings. They cover CoreGraphics, UIKitCore, IconServices, RenderBox, SpringBoard, SpringBoardHome and FrontBoardServices. The interaction test requires a positive count of prepared UI instructions. No image is modified. Use the regular emulator when measuring this change alone.

The interaction harness accepts an optional `LAB_PANEL_MS=90000` deadline in milliseconds for initial startup without a guest panel listener or picture. This is separate from the Home Screen deadline. The visitor page does not set a deadline.

The optional component report now lists the longest pause between frame arrivals for each transition and the longest gap between materially changed icon-row samples during each drag. The window includes time from input to first update. Component counts refer only to user-mode samples. Process counts include kernel samples. The `icons` field, when present, counts samples belonging to the system icon service. Summing across CPU workers is useful for ranking activity, but cannot establish which process a particular thread is waiting for.

For the extended UI library groups use `python3 stage-map.py ../inputs/data.img --ui >tmp/ios-stages.json` before bundling the local activity profiler. Combining the private map and scanout counters in `check-ui.mjs` enables the guest service listing unless `LAB_START_WATCH=0` is set explicitly. With `LAB_START_WATCH=1 LAB_EARLY_LIST=1`, the short startup comparison takes an extra list of named guest tasks 10 seconds after the console setup. A late observation runs after 27 seconds for instances that are still open. A question mark for the wait channel means the guest did not supply it.

For a late check with no extra guest process before launch, run `LAB_START_WATCH=1 LAB_START_INLINE=1 node check-start.mjs 4 tmp/inline.json` with the eight-worker settings. This replaces the 10- and 27-second diagnostic tasks with a service listing at the first routine 30-second status poll. Only a start still running at that point can have a late process list.

### Optional recovery before the first display connection

`LAB_RECOVER=1` is an experiment for the accelerated lab guest with the normal clock. It only acts on a fresh system launch before the guest offers a panel. It requires the validated Metal probe and the end of launchd's early boot stage. Over three consecutive 15-second observations, Metal packet count must be unchanged, disk reads must grow by at most 24 MiB, and the number of compiled blocks must grow by at most 320. At least 45 seconds must have elapsed in the VM. The elapsed time by itself never triggers a retry. The first panel listener, display frame, power message, input, checkpoint or recognized GPU failure disables this policy.

On a detected stall the page logs a retry, terminates the first worker, discards the unconnected guest and starts once more with the same selected read-only files. The browser stopwatch continues. Stop cancels startup. The same condition a second time reports an error. This is a heuristic and can mistake a slow guest for a stalled guest. It is disabled in the visitor export. For the short startup check, set `LAB_EARLY_MS=110000` to allow time for both attempts. The output preserves prior attempt samples under `retried`.

### Switching compiler feedback at the first contact

`LAB_PHASE=1` requires the accelerated lab guest, unkernel's standard engine, a 65,536-instruction base budget, a normal clock and telemetry. After each successful compilation before the first touch, the host requests the normal 2× multiplier used by unkernel for expensive compilation. The cost estimator continues to run. The first pointer press or the start of the unlock swipe switches all workers back to their usual feedback using one shared atomic flag. The change applies to new countdowns. The experiment keeps already decoded blocks, their countdowns and compiled modules, including those created before the first cost report. There is no change to iOS time or rendering. Check `jit.bootFeedback` and `jit.touchFeedback` in the telemetry and the first-contact marker in the interaction log.

For a full follow-up, combine `LAB_RECOVER=1 LAB_TELEMETRY=1 LAB_TIMELINE=1` with `node check-ui.mjs --boot --follow-retry --interactions --cycle-clock --extended --drag`. A successful first start is measured only through the first picture and writes `first-frame.json`. A guest that actually required the automatic retry continues through the normal Home and interaction checks. Only the latter writes `times.json`. The timer runs from the original click and both launches are recorded. No fault is injected. Use a fresh capture directory for every cold test.

### Adjacent ARM64 operations

Use `KW_PAIRS=1 KW_RUNS=1 KW_SPAN=1 KW_HARNESS=1 bash kw-rebuild.sh` to build the additional diagnostic and CPU options, plus local microbenchmark executables. Omit the options you do not need. These experiments run separately and do not change the default site. Rebuilds use the pinned vendor source in the temporary build container. Keep the system files outside the site.

- `LAB_ENGINE=pairs` with telemetry enables counts of adjacent decoded operations grouped by type. The CPU places 27 × 27 counters and 27 entry counts in the statistics space normally used for partially masked instruction encodings. Only this diagnostic kernel can write the format marker. No instruction bytes or guest addresses are logged. The regular kernel tests retain the upstream instruction table. The browser test checks dispatch totals against the independent operation histogram.
- `LAB_ENGINE=runs` handles repeated MOV, LDP and STP operations, as well as MOV-immediate followed by ADD-immediate and selected flag-setting arithmetic followed by a conditional side exit, without going through the main interpreter dispatch each time. It keeps the original operations and instruction accounting. This does not change compiled blocks.
- `LAB_ENGINE=span` changes the JIT. For up to eight adjacent, same-kind immediate loads or stores from one base, the generated code checks the full range against one page translation. It still executes the accesses in order. A base register change ends the group. A failed check gives control back at the first access before any part of the group executes. The tests cover reverse order, vector and integer memory operations, page faults and writes to the base register.

Run the following local tests with the normal eight-worker lab configuration, the 65,536 budget, a normal clock and the scalar guest. Each full test requires a fresh capture directory. Change `LAB_ENGINE` and the capture directory together to test another engine. Only the diagnostic run produces `cpu.jsonl`. A full pair report needs one uninterrupted run with no restarts.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_CPUS=8 LAB_FAST=1
export LAB_JIT_BUDGET=65536 LAB_REFRESH_HZ=60 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1
export LAB_SHARE=1 LAB_MODULE_KIB=1024 LAB_SCALAR=1 LAB_WORDS=1 LAB_BATCH=1
export LAB_TELEMETRY=1 LAB_TIMELINE=1 LAB_SCANOUT=1 LAB_RECOVER=1
LAB_ENGINE=pairs LAB_CAPTURES=tmp/profile-pairs node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-pairs.mjs tmp/profile-pairs
node check-interpreter.mjs tmp/harness-base tmp/harness-runs tmp/interpreter.json
node check-interpreter.mjs tmp/harness-base tmp/harness-span tmp/compiled.json --jit
```

The pair report counts dispatched operations inside each interpreter invocation. A repeated self-loop starts a new row. It includes synthetic block exits, faulting operations and simultaneous work from background services. It excludes compiled code and single stepping. Counters are sampled sequentially while the virtual CPUs run. The report rejects a difference over 0.1% between total dispatches and the matrix including entries in any measured window.

The microbenchmarks compare two isolated memory64 harnesses in Chromium. They use the same ARM64 Linux programs in both builds. The standard six tasks come from the pinned unkernel tests. The additional `stack` program exercises repeated register saves and restores and checks its running sum. The rebuild checks its output natively in the ARM64 container. The script runs two warm-up pairs then six measured pairs per task, reversing order each time. It checks all output and the retired instruction count on every run. `--jit` uses the pinned browser JIT host and also checks for successful compilation. The paired percentage is the median of ratios of guest instructions per second, expressed as a change from baseline. These figures do not predict iOS interaction times.

### Checking virtual CPU changes

For a separate local run, start from the timing settings above, select the stock ARM64 kernel and enable `LAB_ACTIVITY=1 LAB_LOCALITY=1`. Leave `LAB_PROFILE` and `LAB_LIBRARIES` unset. Keep the system clock at normal speed. Use a fresh directory, no checkpoint and no retry for this report.

```sh
LAB_ACTIVITY=1 LAB_LOCALITY=1 LAB_RECOVER=0 LAB_ENGINE=stock LAB_CAPTURES=tmp/locality node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-locality.mjs tmp/locality
```

The counter groups user-mode samples by guest process and whether the sampled task is the Linux thread-group leader. That designation does not prove which thread handles an event. A CPU change compares two consecutive user samples of the same task and can miss intervening moves. Each decoded block sample is classified according to prior samples at the same process and block address, including earlier activity before the current interval. Previously compiled code may already have been replaced. The counter keeps at most 131,072 block keys and 16,384 task keys in the worker. Only named groups and counts are recorded. Bins intersecting a time boundary are excluded, and group totals must agree with the SDK's user sample counts.

With `LAB_SCANOUT=1` on this locality run the worker also tracks the last display event for up to 64 recently seen surface IDs. The motion report splits missing frames into four counts. `afterHardware` follows a successful presentation, `afterMiss` follows an unsuccessful one, `afterCommit` follows a Metal commit for that ID, and `unseen` has no retained record. A display clear resets the history. CPU writes and surface ID reuse can change the pixels between events. All display calls and guest fallback decisions still run. The report excludes identifiers and pixel data.

### Testing fixed-function color transfer

After building the Metal translator, run the browser checks from this lab directory. The explicit compiler path tests the newly built WebAssembly even when the local HTML file contains an older compiler. The test reads the QuartzCore Metal library directly from the selected local disk. It fails on HTTP traffic or an unexpected color.

```sh
METAL_COMPILER=../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm node ../app/check-fixed.mjs ../inputs/data.img
```

The suite includes 30 fixed-function specializations. Two use a conditional in each iteration over RGB. Each checks all 1,024 pixels of a rendered image with an identity matrix and unit exponents. The one-arm variant subtracts 3/8 with a lower limit of zero. The two-arm variant adds 1/4 to that result. The input has one channel above the threshold and two below. Both preserve the original alpha.

For local troubleshooting only, `LAB_FIXED_TRACE=1` on both the build and the browser test records fixed fragment specialization parameters in `fixed.jsonl` in the capture directory. It records numeric feature flags and packed color selectors, not Metal library data or GPU resources. Leave it off on a site for visitors. Do not mix these captures with performance comparisons made without tracing.

### Recycling decoded blocks

Build the experimental cache, a matching build with counters, and the isolated ARM64 harnesses with `KW_SLIDE=1 KW_DIAGNOSTICS=1 KW_HARNESS=1 bash kw-rebuild.sh`. The two additional kernels are `slide` and `slidestats`. Both retain the CPU object size and standard JIT threshold. A one-slot header records ownership and length for each newly decoded block. As the write position wraps, the decoder discards older blocks only as their storage is needed. It checks ownership before discarding anything, so an entry that has moved to the compiled-code ring or now belongs to another block survives. Explicit cache resets clear both positions.

Use the environment exports in “Adjacent ARM64 operations”. Run these commands separately with fresh output paths. The isolated browser benchmarks need no iOS images.

```sh
node check-interpreter.mjs tmp/harness-base tmp/harness-slide tmp/slide-jit.json --windows --jit
node check-interpreter.mjs tmp/harness-base tmp/harness-slide tmp/slide-decoded.json --windows
node check-interpreter.mjs tmp/harness-base tmp/harness-slide tmp/slide-general.json --jit
for engine in base slide stats slidestats
do
  retry=1
  case "$engine" in stats|slidestats) retry=0 ;; esac
  export LAB_ENGINE="$engine" LAB_RECOVER="$retry"
  node site.mjs "tmp/site-$engine"
  LAB_STATIC="tmp/site-$engine" LAB_CAPTURES="tmp/cache-$engine" LAB_PANEL_MS=115000 BOOT_MS=550000 node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report.mjs "tmp/cache-$engine"
  if [ "$retry" = 0 ]; then node report-slide.mjs "tmp/cache-$engine"; fi
done
```

All three `--windows` programs make 786,432 indirect calls into 1 MiB of ARM64 code. One revisits the same 8,192 functions, one advances by 1,024 functions after each sweep of 8,192, and one uses all 16,384 each sweep. Each function has 15 additions and a return. The benchmark checks the printed sum against native ARM64, compares retired instructions across both builds, and alternates the order of the two Wasm instances in the browser. With `--jit` it also checks that the harness compiled guest code.

Use `base` and `slide` for elapsed time. The `stats` and `slidestats` sessions record complete measurement intervals on all guest CPUs, including background tasks. The report normalizes totals per million instructions. The boot interval ends at the unlock gesture. A missing block (`gone`) can come from either the temporary or the compiled-code store. The reset counter excludes incremental reuse. Discard profiles that restarted before reaching the display.

### Instruction page translations

Build `xlate` and its instrumented counterpart `xstats` with `KW_XLATE=1 KW_DIAGNOSTICS=1 KW_HARNESS=1 bash kw-rebuild.sh`. These are alternatives to the cache experiment above. The implementation uses 1,024 sets of two instruction page translations per CPU and a bitmap covering all sets filled since the last full flush. It takes 49,280 bytes per CPU from temporary instruction storage. All generation checks, permission checks, alias invalidations and page-table walks on a miss still apply. The generated code already derives the address mask from the number of sets.

Use the same normal-clock environment and full-site loop as above, changing the engine list to `base xlate stats xstats` and the diagnostic case to `stats|xstats`. Use fresh output paths. The counter report includes instruction translation walks (`walkX`), successful comparisons against saved instructions (`revalidated`), block lookups taking the slow path (`slow`) and their normalized rates. Include only completed sessions without a startup retry in that comparison.

```sh
node check-interpreter.mjs tmp/harness-base tmp/harness-xlate tmp/pages-jit.json --pages --jit
node check-interpreter.mjs tmp/harness-base tmp/harness-xlate tmp/pages-decoded.json --pages
node check-interpreter.mjs tmp/harness-base tmp/harness-xlate tmp/xlate-general.json --jit
node check-interpreter.mjs tmp/harness-base tmp/harness-xlate tmp/xlate-window.json --windows --jit
```

The `--pages` suite calls 786,432 eight-instruction functions, one per 4 KiB page, sweeping 128, 1,024 or 3,072 pages repeatedly. The first fits both translation caches, the second fits the new cache and the last exceeds both. A different page-dependent addend makes the checksum sensitive to incorrect dispatch. The Linux build checks every sum on native ARM64. The browser checks that same formula as well as equality of retired instructions. The general and moving-window suites check behavior outside the targeted workload.

### Cross-CPU instruction invalidation

`KW_BROADCAST=1 KW_DIAGNOSTICS=1 bash kw-rebuild.sh` builds an experimental `broadcast` kernel and an instrumented `bstats` kernel. This is a separate change to the stock emulator. Use the same normal-clock timing configuration with `LAB_ENGINE=broadcast` for full-system testing. Both modes retain the guest's instruction cache invalidation operation and the JIT's epoch check at block boundaries.

The eight most recent updates fit in the existing epoch variable's padding. Writers reserve a sequence, store a stamped record, then advance the observable epoch without allowing a slower writer to move it backwards. The low 20 bits of the host page number select all matching marked pages on the observing CPU, including any aliases. At a 4 GiB spacing a collision can retire additional pages. A gap of more than eight events, an incomplete record, an unmapped address or a sequence too large for the stamp sends readers through the original full invalidation path. No code bytes, page numbers or register values enter the counter log.

To compare short starts use the environment in “Adjacent ARM64 operations”, with recovery off. Use a fresh output file. Both kernels run in separate fresh Chromium sessions. The default here is 45 seconds per start. `--trial-only` skips the reference when repeating just the instrumented build.

```sh
LAB_RECOVER=0 LAB_EARLY_MS=45000 node check-start.mjs 1 tmp/early-broadcast.json --broadcast
```

The test requires the WebGPU display, a presented frame, all 18 guest graphics readbacks and unchanged input file sizes and modification times. It samples full intervals between 5 and 35 seconds after the first counter report from all eight CPUs. It cannot certify Home or gesture performance. `checks` counts observations of changed epochs. `overflow` and `missing` count fallbacks to full invalidation. `tags` counts page tags examined after combining consecutive duplicates. `marked` counts matching code marks. `unknown` counts unmapped addresses on writing CPUs. These six counters are populated only by the instrumented experiment.

### Publishing Metal completions in the relay

Use the normal eight-worker lab environment from “Adjacent ARM64 operations”. Keep the guest clock at 1. This experiment needs the prepared virtual Metal kit. It also needs Clang with Linux ARM64 and wasm32 targets, and LLD including both ld.lld and wasm-ld on PATH. Set LINUX_CLANG if Clang is outside /opt/homebrew/opt/llvm/bin. All output paths below should be new.

```sh
bash build-rows.sh completions
node --test check-completions.mjs
LAB_ENGINE=base LAB_SCANOUT=1 node check-completion-browser.mjs 2 tmp/completions.json
export LAB_ENGINE=base LAB_SCANOUT=1 LAB_RECOVER=1 LAB_COMPLETIONS=1
node site.mjs tmp/completions-site
LAB_STATIC=tmp/completions-site LAB_CAPTURES=tmp/completions-boot LAB_PANEL_MS=115000 BOOT_MS=550000 node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report.mjs tmp/completions-boot
```

The test-only Wasm module runs the same C writer as the Linux ARM64 relay and compares its result with the original JavaScript writer. The paired browser test uses the real ARM64 relay. It stops before iOS presents the first picture and requires identical readbacks. The measured duration covers setup and execution of the graphics probe within the guest. The packet count covers all relay traffic until the following two-second telemetry sample. A pair that has already started presenting the display is rejected.

The opt-in build sends message 11 with the ring size, optional waiter, sequence and records. The browser first checks the active grant. The relay checks the layout and available space before writing anything. A release store publishes the producer after all records, padding and any sequence update. Only one waiter may be notified in the same transaction, after publication and when no further command remains in the queue. A paused command keeps its old completed sequence. Unmapped memory and oversize batches use the original path. This build cannot be paired with the row transfer experiment or visitor export.

The worker counts successful transactions in combinedCompletions and included notifications in combinedWakes. In the full timing log the new operation uses the previously unassigned “other” transfer counter. The paired test labels it “complete”. These are guest command completions, which can include events for another queue. They do not measure displayed frames.

For the scale comparison, repeat the full browser test with LAB_REDUCED=1 set for both site export and the run, using new paths. It requests a 780 × 1688 guest display at 2× in place of 1170 × 2532 at 3×. Both represent 390 × 844 logical points.

Run `node report-motion.mjs tmp/completions-boot` for motion statistics. The intervals field counts completed gaps between successive changes sampled during the middle eight seconds. Updates with unchanged samples still contribute to the counter differences. The five longest gaps include cumulative worker time spent preparing, uploading, waiting and copying back across all Metal clients. A completion can cross the timing boundary. The gap duration includes that worker, guest execution, scheduling, transfer and presentation. Subtracting these counters cannot identify CPU time or physical display latency.

### Browser callbacks on the device worker

Build the optional devices kernel using `KW_DEVICES=1 bash kw-rebuild.sh`. The build verifies the pinned Linux source in the temporary container, uses the reference ARM64 engine library and restores that source after linking. In the full testing instructions above change LAB_ENGINE from base to devices, keeping the 65,536-instruction threshold. Use both display scales with fresh export and capture paths.

The kernel continues to account for the original instruction slices. At a user mode interrupt on CPU 0, it checks whether 2 ms have elapsed since the previous return to the browser. The original policy uses 20 ms. Secondary CPUs keep their 20 ms policy. Both use the same event loop mechanism and Linux interrupt ordering. These elapsed-time checks do not set a maximum latency for events. The kernel can still be doing work when a browser callback becomes ready.

### Mercury wallpaper at the 2× display scale

The lab can translate the Celosia vertex and fragment stages from the Mercury wallpaper extension on build 24B156. The Rust bridge checks the bytecode fingerprints and interface before lowering the guest programs. Use the same Rust build dependencies as the normal Metal bridge. The build prepares a separate source tree under tmp/mercury, leaving the ordinary compiler intact.

```sh
bash mercury/build.sh
node mercury/check.mjs ../inputs/data.img
```

The check reads the library directly from a local disk with the browser file picker and runs WebGPU draws in Chromium. It exercises four combinations of the two boolean constants at one, two and four samples. The test varies opacity, the input texture, geometry, an optional texture and the secondary texture set. It checks depth and resolve attachments, Metal heap sizes, physical WebGPU allocations and invalid descriptors. It uses test geometry and checks individual pixels, so it cannot establish a full wallpaper match on Apple hardware.

For a complete run use the common timing environment and the completion relay build above, including the devices kernel. Set these variables for both commands.

```sh
export LAB_ENGINE=devices LAB_SCANOUT=1 LAB_RECOVER=1 LAB_COMPLETIONS=1
export LAB_REDUCED=1 LAB_MERCURY=1
node site.mjs tmp/mercury-site
LAB_STATIC=tmp/mercury-site LAB_CAPTURES=tmp/mercury-boot LAB_PANEL_MS=115000 BOOT_MS=550000 node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
```

The 2× display scale sets the guest resolution. Independently, the Celosia pipeline requests two coverage samples per pixel on a BGRA8 sRGB target with 16-bit depth. The lab uses four WebGPU samples for that pair and resolves into the guest's single-sample target. This doubles the storage for the two multisampled attachments and can affect edges. The guest sees its original logical sizes and sample counts. The visitor export refuses LAB_MERCURY.

The reduced display experiment has reached a partial Home grid with missing icons and wallpaper. Keep the 3× visitor resolution for ordinary use. The screenshot checks in `node check-captures.mjs /path/to/outputs` also need the separate `Tabphone-mercury-partial.png` capture to check that this state never triggers a second unlock gesture. Guest screen captures are excluded from the source archive.

### Twelve workers and local disk reads

These are full-resolution experiments on a machine with 12 performance cores. Start in a fresh shell with the scalar guest and regular Metal relay prepared. The first run uses the synchronous reader with read-ahead. The second keeps the same JIT threshold but uses the asynchronous block interface to collect immutable slices for each disk. Each group uses a single synchronous browser file read in the device worker, up to 4 MiB. The reader can combine disjoint offsets without reading the data between them.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_CPUS=12 LAB_FAST=1
export LAB_ENGINE=stock LAB_JIT_BUDGET=262144 LAB_REFRESH_HZ=60 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1
export LAB_SHARE=1 LAB_MODULE_KIB=1024 LAB_SCALAR=1 LAB_WORDS=1 LAB_BATCH=1
export LAB_TELEMETRY=1 LAB_TIMELINE=1 LAB_SCANOUT=1 LAB_RECOVER=1
node check-groups.mjs
for name in late12 group12
do
  if [ "$name" = group12 ]
  then
    export LAB_GROUP_IO=1 LAB_PARALLEL_IO=1
  fi
  node site.mjs tmp/"$name"-site
  LAB_STATIC=tmp/"$name"-site LAB_CAPTURES=tmp/"$name"-boot LAB_PANEL_MS=115000 BOOT_MS=550000 node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report.mjs tmp/"$name"-boot
  node report-motion.mjs tmp/"$name"-boot
done
```

In the io counters, reads counts all calls to the synchronous reader. The grouped version also records the number of groups, the number of slices in those groups and the maximum size and slice count. The ms counter accumulates time in the synchronous reader. Asynchronous operations can overlap, so parallelMs cannot be used as elapsed time. Cache hits, overlay pages, writes and the scratch disk use the regular paths. The Chromium test uses synthetic bytes and checks a write while an earlier read is pending, disjoint slices, partial final chunks, small caches, the size limit and a retry after a truncated response.

### SpringBoard samples and ARM64 compilation history

Use the twelve-worker exports above in a fresh shell. Leave disk grouping and the CPU profiler off. The leader collector runs locally, with the original kernel and a private executable map. It groups samples by service and separates each process's initial thread using its process and thread IDs. Only aggregated counts are written to the role report. Full bins within the requested time windows count towards the totals. A prior time sample at the same shared library offset does not demonstrate a hit in the emulator's cache.

```sh
unset LAB_GROUP_IO LAB_PARALLEL_IO LAB_STATIC
mkdir -p tmp
python3 stage-map.py ../inputs/data.img --ui >tmp/ios-stages.json
node --test check-leaders.mjs
LAB_ACTIVITY=1 LAB_LIBRARIES=1 LAB_LEADERS=1 LAB_RECOVER=0 LAB_CAPTURES=tmp/leaders-boot LAB_PANEL_MS=115000 BOOT_MS=550000 node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-leaders.mjs tmp/leaders-boot
```

The separate CPU trial does not use this map. To include the new matched pair of local kernels, run the following from the lab on the ARM64 Docker build host. The site itself needs only the browser. The heat variant keeps one 256 KiB array of atomic tags per VM. After a successful hot block compilation, a later decode with a matching PC and translated page can start at a quarter of its normal instruction budget. Already shorter budgets are preserved. No executable code or memory mapping is taken from the table. The usual instruction lookup and validation still apply.

```sh
KW_HEAT=1 bash kw-rebuild.sh
for name in heat base262
do
  export LAB_ENGINE="$name" LAB_JIT_BUDGET=262144 LAB_CPUS=12
  node site.mjs tmp/"$name"-site
  LAB_STATIC=tmp/"$name"-site LAB_CAPTURES=tmp/"$name"-boot LAB_PANEL_MS=115000 BOOT_MS=550000 node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report.mjs tmp/"$name"-boot
  node report-motion.mjs tmp/"$name"-boot
done
```

### Display rate and single-contact input

For a 12-worker comparison with the normal clock, use the standard unkernel CPU and full resolution. Build the foreground scalar guest described above. Run each trial alone. The refresh setting requests the guest display cadence through Carryseed. The rate actually delivered is measured separately. The visitor package uses the original settings.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_CPUS=12 LAB_FAST=1
export LAB_ENGINE=stock LAB_JIT_BUDGET=262144 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1
export LAB_SHARE=1 LAB_MODULE_KIB=1024 LAB_SCALAR=1 LAB_WORDS=1 LAB_BATCH=1
export LAB_TELEMETRY=1 LAB_TIMELINE=1 LAB_SCANOUT=1 LAB_RECOVER=1
export LAB_FOREGROUND=1 LAB_STAMPS=1 LAB_CATCHUP=1 LAB_PANEL_MS=115000 BOOT_MS=550000
for hz in 60 30 120
do
  export LAB_REFRESH_HZ="$hz"
  node site.mjs tmp/rate-"$hz"-site
  LAB_STATIC=tmp/rate-"$hz"-site LAB_CAPTURES=tmp/rate-"$hz" node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  if test -f tmp/rate-"$hz"/times.json
  then
    node report.mjs tmp/rate-"$hz"
    node report-motion.mjs tmp/rate-"$hz"
  fi
done
```

For the separate control and test sequence, keep the same exports and use a fresh capture directory. The harness selects the input policy at each pointer press and checks that the worker acknowledged it. The comparison order is regular, display, display, regular, display, regular, regular, display. To use the display policy on its own, omit LAB_SWEEP. Leave LAB_DRAG_HZ unset in both cases.

```sh
LAB_REFRESH_HZ=60 LAB_SWEEP=1 LAB_FRAME_MOVES=1 LAB_CAPTURES=tmp/display-moves node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-motion.mjs tmp/display-moves
```

The display policy sends the first real move immediately. A subsequent frame releases the latest pending move. In the absence of a picture a timer requests delivery after 80 ms, subject to worker scheduling. A sharp turn, a movement of 7.5% of the width or height since the previous transmitted move, or a contact boundary also releases a sample. The original contact times, press, release and cancellation travel through the usual transport. The policy does not alter toolbar swipes, guest rendering, the guest clock or the canvas.

The test compares each drag frame against the rightmost icon column of a pre-contact Home frame. It searches from 10% rightward to 64% leftward in steps of 0.4% of the display width. The test discards ambiguous matches. Only the displacement estimate goes into the timeline. This measures visible horizontal travel relative to Home and cannot establish which individual input caused an update. Travel uses the entire contact. The older change count still uses the middle eight seconds. A separate screenshot check requires both the grid and the wallpaper before each new drag. The four-second post-release result is recorded before any additional settling time between trials.

### Comparing pairs recognized during ARM64 decoding

The opt-in `fold` kernel tags two kinds of adjacent instructions during block decoding. It recognizes a plain CMP followed by a conditional side exit, and a constant or address calculation followed by an in-place 64-bit ADD or SUB immediate. The interpreter can compute the result of either pair in a single dispatch. Both instructions stay in the block with their original immediates, for normal JIT compilation and per-instruction accounting. A tag never crosses a block boundary. The control is the same unkernel commit built with the same 262,144-instruction threshold.

Use a fresh shell in this directory on the ARM64 Docker build host. The harness commands below need no phone images. The final two commands compute the median of twelve paired throughput ratios in a common direction and require matching program bytes, execution counts, checksums and JIT module counts and sizes within each pair. The comparison program stresses the tagged sequences, including a branch taken on alternating iterations. It executes 2,097,152 loop iterations and must print 116391936. The other seven workloads provide a check against optimizing just that loop. Both harnesses receive identical program bytes and must agree on checksums and instruction counts.

```sh
KW_HARNESS=1 KW_FOLD=1 bash kw-rebuild.sh
node check-interpreter.mjs tmp/harness-base262 tmp/harness-fold tmp/fold-decoded.json --compare
node check-interpreter.mjs tmp/harness-base262 tmp/harness-fold tmp/fold-jit.json --compare --jit
cp tmp/harness-base262/{bench,kbench,stack,compare}.elf tmp/harness-fold/
node check-interpreter.mjs tmp/harness-fold tmp/harness-base262 tmp/fold-decoded-reverse.json --compare
node check-interpreter.mjs tmp/harness-fold tmp/harness-base262 tmp/fold-jit-reverse.json --compare --jit
node report-interpreter.mjs tmp/fold-decoded.json tmp/fold-decoded-reverse.json
node report-interpreter.mjs tmp/fold-jit.json tmp/fold-jit-reverse.json
```

For the full system runs use the foreground scalar guest, ordinary contact delivery, the regular Metal relay and the local images. Use separate capture directories and run these sessions sequentially after the builds finish.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_CPUS=12 LAB_FAST=1
export LAB_JIT_BUDGET=262144 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1 LAB_REFRESH_HZ=60
export LAB_SHARE=1 LAB_MODULE_KIB=1024 LAB_SCALAR=1 LAB_WORDS=1 LAB_BATCH=1
export LAB_TELEMETRY=1 LAB_TIMELINE=1 LAB_SCANOUT=1 LAB_RECOVER=1
export LAB_FOREGROUND=1 LAB_STAMPS=1 LAB_CATCHUP=1 LAB_PANEL_MS=115000 BOOT_MS=550000
for engine in fold base262
do
  export LAB_ENGINE="$engine"
  node site.mjs tmp/"$engine"-pair-site
  LAB_STATIC=tmp/"$engine"-pair-site LAB_CAPTURES=tmp/"$engine"-pair-boot node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report.mjs tmp/"$engine"-pair-boot
  node report-motion.mjs tmp/"$engine"-pair-boot
done
```

For the 16-worker test on the 16-core host, retain the previous environment and change the worker count. The launcher verifies the running VM reports all 16 CPUs. This setting is opt-in. Extra workers have independent caches and compete with paging, the graphics worker and the browser.

```sh
export LAB_CPUS=16
for engine in fold base262
do
  export LAB_ENGINE="$engine"
  node site.mjs tmp/"$engine"-16-site
  LAB_STATIC=tmp/"$engine"-16-site LAB_CAPTURES=tmp/"$engine"-16-boot node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report.mjs tmp/"$engine"-16-boot
  node report-motion.mjs tmp/"$engine"-16-boot
done
```

### Scheduling and instruction counts on the guest

Use a fresh shell in the lab. Build the foreground scalar guest as above. The following build adds a separate kernel called `sched` to the comparison. The `stack` experiment is independent and can be omitted by leaving out `KW_STACK=1`. The two options share the same source pin and compiler settings.

```sh
KW_SCHED=1 KW_STACK=1 KW_HARNESS=1 bash kw-rebuild.sh
node --test check-schedule.mjs
mkdir -p tmp
python3 stage-map.py ../inputs/data.img --ui >tmp/ios-stages.json
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_CPUS=16 LAB_FAST=1
export LAB_JIT_BUDGET=262144 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1 LAB_REFRESH_HZ=60
export LAB_SHARE=1 LAB_MODULE_KIB=1024 LAB_SCALAR=1 LAB_WORDS=1 LAB_BATCH=1
export LAB_TELEMETRY=1 LAB_TIMELINE=1 LAB_SCANOUT=1 LAB_RECOVER=0
export LAB_FOREGROUND=1 LAB_STAMPS=1 LAB_CATCHUP=1 LAB_PANEL_MS=115000 BOOT_MS=550000
LAB_ENGINE=sched LAB_ACTIVITY=1 LAB_LIBRARIES=1 LAB_LEADERS=1 LAB_START_WATCH=0 \
  LAB_CAPTURES=tmp/scheduled node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-schedule.mjs tmp/scheduled
node report-leaders.mjs tmp/scheduled
node report-motion.mjs tmp/scheduled
```

For scheduler measurements alone, omit the private stage map, activity, library and leader switches and the leader report. The SDK worker reads an optional 32,768-record ring using atomic publication counters. Linux records only switch and wake events for the leaders of SpringBoard, backboardd, MobileTimer, Preferences and iconservicesagent. The worker replaces task IDs with local aliases. Keep the trace and the map private. This kernel requires a local timeline and cannot be exported with `site.mjs`.

The scheduler report separates running, ready to run, asleep and unknown time. The running interval can include browser stalls, Linux kernel execution and WebAssembly compilation. The instruction counter advances only for retired guest ARM64 instructions. Only a matched switch-in and switch-out on the same virtual CPU can contribute a count. The throughput denominator uses the corresponding complete slices, in milliseconds. If a gesture clips a slice, the report lists its entire instruction count separately. Sleep groups use the Linux system call at the switch and the observed context requesting wakeup. They cannot identify the original reason the app waited. Clock reversals up to 1 ms are clamped per task and reported. The report rejects larger reversals, gaps in record numbers, overlapping leaders, changed clocks, restarts and incomplete windows.

### Grouping adjacent ARM64 register pairs

`KW_STACK=1` builds an interpreter variant on top of `fold`. It tags runs of two to eight adjacent non-writeback LDP or STP instructions with 64-bit elements and a common base register. Ascending and descending offsets are supported. Loads that change the base end a group. All instruction slots and branch targets remain available to JIT code. The interpreter checks the data translation for the entire range before doing any work. A cache miss, a page boundary or a store into a tracked code page falls back to the original path. The fast path keeps guest memory order.

After the build above, compare the two CPUs without scheduling instrumentation. Run these commands sequentially on an idle host. Each pair uses the same guest ELF, checks the output and counts guest instructions. The JIT comparison also requires equal generated module counts and sizes.

```sh
for mode in decoded jit
do
  flag=
  if test "$mode" = jit; then flag=--jit; fi
  node check-interpreter.mjs tmp/harness-fold tmp/harness-stack tmp/stack-"$mode".json --compare $flag
  node check-interpreter.mjs tmp/harness-stack tmp/harness-fold tmp/stack-"$mode"-reverse.json --compare $flag
  node report-interpreter.mjs tmp/stack-"$mode".json tmp/stack-"$mode"-reverse.json
done
```

To run the phone, keep the exported variables from the scheduling test. Use a fresh directory for each capture. Both engines use a compilation threshold of 262,144 instructions.

```sh
for engine in stack fold
do
  LAB_ENGINE="$engine" LAB_CAPTURES=tmp/"$engine"-pairs node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report.mjs tmp/"$engine"-pairs
  node report-motion.mjs tmp/"$engine"-pairs
done
```

For the second comparison, reverse the engine order and add a same-tab checkpoint after the first launch of Clock. The test starts the Stopwatch transition as soon as the panel reconnects. `resumeToStopwatchMs` includes the reconnect and the first verified transition. Compare the post-resume actions separately from the continuous sessions because restoring the VM rebuilds the live JIT cache.

```sh
for engine in fold stack
do
  LAB_ENGINE="$engine" LAB_CAPTURES=tmp/"$engine"-restore node check-ui.mjs --boot --interactions --cycle-clock --extended --drag --app-resume
  node report.mjs tmp/"$engine"-restore
  node report-motion.mjs tmp/"$engine"-restore
done
```

### Compiling additional blocks in the same JIT region

The `near` experiment uses the `fold` kernel as the control. During the original 4 KiB instruction-page search, the JIT also records up to four candidates that have accumulated at least 1/64 of the current threshold and less than the normal 1/4 threshold. Each candidate must pass the existing execution-page and code checks. The JIT adds them in order of decreasing instruction count after the original region and branch-target search. It adds at most 64 instructions in total and skips individual blocks over 32 instructions. The experiment leaves self-loops, small compilation thresholds below 65,536, entry validation and budget accounting unchanged.

Build with the same pinned checkout and toolchain described above. The harness runs in Chromium without phone images. Use a fresh output directory for each comparison. The first eight programs exercise the standard workloads and comparison loop. The other two call one popular routine and four less frequently used routines on each of 24 pages. One keeps using all routines. The other stops calling the less popular ones after the first 8,192 iterations of each 49,152-iteration page loop. The build separately verifies the expected checksums on ARM64 Linux.

```sh
KW_HARNESS=1 KW_NEAR=1 KW_SCHED=1 bash kw-rebuild.sh
node --test check-near.mjs check-schedule.mjs
node check-interpreter.mjs tmp/harness-fold tmp/harness-near tmp/near-jit.json --compare --jit --regions
node check-interpreter.mjs tmp/harness-near tmp/harness-fold tmp/near-jit-reverse.json --compare --jit --regions
node report-interpreter.mjs tmp/near-jit.json tmp/near-jit-reverse.json
```

The `--regions` comparison requires matching workload files, outputs and guest instruction counts. Module counts and sizes can differ by design and the report gives their medians in both engines. In ordinary mode the reporter still rejects any change in module count or size.

For a full-system profile, retain the exports and private UI map from “Scheduling and instruction counts on the guest”. Run one VM at a time. Both tracing builds are private and require a timeline. The JIT report matches the scheduler's gesture windows to complete guest sampling intervals. The global module and compile time counters cover all workers. The ARM64 throughput and execution tiers cover the SpringBoard leader. Time samples and retired instruction counts have different denominators.

```sh
for engine in near-sched sched
do
  capture="tmp/profile-$engine"
  LAB_ENGINE="$engine" LAB_CAPTURES="$capture" LAB_ACTIVITY=1 LAB_LEADERS=1 LAB_LIBRARIES=1 LAB_START_WATCH=0 \
    node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report-near.mjs "$capture"
  node report-schedule.mjs "$capture"
  node report-motion.mjs "$capture"
done
```

For separate runs without the diagnostic kernel or sampling, use `LAB_ENGINE=near` and `LAB_ENGINE=fold` with the full-system commands from the register-pair comparison above. Use new capture directories.

### Diagnosing ARM64 interpreter samples

The optional `reasons` kernel records why each decoded interrupt returned from the interpreter. It distinguishes a block still accumulating instructions toward compilation, a disabled or unsupported entry, and a return from compiled execution. The opcode describes the first interpreted instruction in that pass. A return with a supported opcode can have multiple causes. Only the diagnostic CPU adds 256 KiB per instance and extends the local stop record. The ordinary engines retain their original CPU size.

The command below builds three comparison kernels and the private profiler from the same unkernel checkout. Omit `KW_REASONS=1` for the CPU comparison alone. It takes no iOS image to run the synthetic benchmarks.

```sh
KW_HARNESS=1 KW_GUARD=1 KW_REASONS=1 bash kw-rebuild.sh
node --test check-reasons.mjs check-leaders.mjs check-schedule.mjs
```

For a private iOS profile, use the foreground guest, exports and `--ui` component map from “Scheduling and instruction counts on the guest”. Use an empty capture directory, one continuous session and the normal guest clock. Keep all raw traces and the map private. Static export of the profiler is disabled.

```sh
export LAB_YCBCR=1 LAB_PANEL_MS=60000 LAB_RECOVER=0
LAB_ENGINE=reasons LAB_ACTIVITY=1 LAB_LIBRARIES=1 LAB_LEADERS=1 LAB_START_WATCH=0 \
  LAB_CAPTURES=tmp/profile-reasons node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-reasons.mjs tmp/profile-reasons
node report-near.mjs tmp/profile-reasons
node report-schedule.mjs tmp/profile-reasons
```

The report groups samples from the SpringBoard leader by action. It checks all decoded samples against the corresponding leader counts. A prior compiled observation means the same executable file offset was sampled in compiled execution earlier. A separate 8,192-entry table on each virtual CPU records the most recent known release of a compiled block at its virtual address. A collision can erase this evidence. A different physical backing says nothing about whether the bytes match. No virtual addresses, host pointers or executable bytes enter the reason histogram. Sample counts cannot establish how much time an optimization would save.

### Keeping compiled blocks across remaps and collisions

Both experiments start from `fold` with the 262,144-instruction threshold. The `remap` variant resolves execute permission on the current mapping, compares every raw word in decoded control-flow order, and updates the page and write tracking on a match. The old backing may already be gone. A changed instruction forces a fresh decode. Tests also cover a branch destination, a prefilled write alias and an exact page boundary.

The `spare` variant adds 2,048 overflow entries to `remap`. A new block can use an uncompiled overflow entry when both ordinary ways hold compiled code. An installed block stays in place. Generated dispatch still probes two ways. The slow lookup can find a block in overflow and must revalidate it on generation changes. The extra entries use part of the decoded operation buffer, keeping the CPU at 9 MiB. The tradeoffs include more slow lookups and earlier recycling of decoded operations.

The `guard` experiment uses the same space as `spare`. It allows a new block to use overflow once both residents have accumulated at least 1/128 of the current threshold, with a floor of 2,048 credits. An equally warm or hotter overflow block stays in place. If both primary blocks are already compiled, the original `spare` rule applies. A successful diversion reduces the progress of uncompiled primary residents by 1/32 to age out unused entries. Subsequent hits in overflow do not repeat that charge. Set `KW_SPARE=1` in place of `KW_GUARD=1` to omit this final experiment.

Run both orders in Chromium. Each direction includes two warmup pairs and six measured pairs per workload. The three dispatch shapes use 8, 64 and 1,024 destinations. A separate pair places the same four routines in one cache set or four distinct sets. The loop counter itself shares a set with at least one routine in these layouts. Add `--isolated` to both directions to include two more layouts with 512 bytes of unexecuted padding before the caller. This moves the counter and the other caller blocks away from all four routines. The build checks their indices and ARM64 Linux results. The browser comparison requires equal outputs and guest instruction counts, and reports differences in generated module counts and bytes.

```sh
for pair in fold:remap remap:spare spare:guard
do
  left=${pair%:*}
  right=${pair#*:}
  node check-interpreter.mjs "tmp/harness-$left" "tmp/harness-$right" "tmp/$right-jit.json" --jit --compare --dispatch
  node check-interpreter.mjs "tmp/harness-$right" "tmp/harness-$left" "tmp/$right-jit-reverse.json" --jit --compare --dispatch
  node report-interpreter.mjs "tmp/$right-jit.json" "tmp/$right-jit-reverse.json"
done
```

Use the same exports as for the profile for full-system measurements. Keep the activity, leader and library sampling switches off. Run one browser at a time.

```sh
for engine in fold remap spare guard
do
  capture="tmp/timing-$engine"
  LAB_ENGINE="$engine" LAB_CAPTURES="$capture" node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
  node report-motion.mjs "$capture"
done
```

### Tracing a single startup

Use the prepared lab build with `fold` and the foreground scalar kernel. Use a fresh capture name for every run. These commands start one isolated Chromium guest. Each run ends after a successful WebGPU presentation or the test deadline. Reaching a first frame says nothing about unlocking, wallpaper, applications or glass.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_FAST=1
export LAB_TELEMETRY=1 LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1 LAB_REFRESH_HZ=60
export LAB_SHARE=1 LAB_MODULE_KIB=1024 LAB_SCALAR=1 LAB_WORDS=1 LAB_TIMELINE=1 LAB_BATCH=1
export LAB_CPUS=16 LAB_JIT_BUDGET=262144 LAB_SCANOUT=1 LAB_RECOVER=0 LAB_STAMPS=1
export LAB_CATCHUP=1 LAB_FOREGROUND=1 LAB_YCBCR=1 LAB_PANEL_MS=45000 LAB_ENGINE=fold
export LAB_BOOT_WAITS=1
bash build-ikernel.sh
capture=tmp/first-1
LAB_CAPTURES="$capture" node check-ui.mjs --boot --first-presentation >"$capture.log" 2>&1
node report-boot-waits.mjs "$capture"
node --test check-boot-waits.mjs
unset LAB_BOOT_WAITS
```

The test returns an error on timeout. The reporter still accepts that capture. The 45 second deadline uses elapsed browser time and is checked at the next poll. The timeline and telemetry must be enabled for the report. Leave recovery and profiling off. The trace kernel is private to local tests and `site.mjs` refuses to export it. Keep raw logs private.

The diagnostic kernel tags a small set of services. Its existing process observer takes at most five samples at or after 9, 13, 18, 26 and 35 seconds on the guest clock. `BOOTEXEC` marks entry into image setup. `BOOTJOB` records spawn and replacement progress at the time of each poll. `BOOTSTEP` reports up to eight incomplete proxies per poll using the step numbers in `boot-waits.py`. A pending proxy may be normal when a snapshot interrupts startup. Never infer a hang from one poll. The reporter drops incomplete rounds. An absent service record means unobserved, which can include a lost console line.

`BOOTWAIT` groups the last entered calls. An unchanged record means the same token appeared in successive samples. Calls that exit their thread may leave a record. The summary restricts these comparisons to the two UI leaders in `kevent_id`. IPC reply ownership is a hint and can change. No guest addresses or message contents are needed in the report. Diagnostics may change scheduling. For an ordinary comparison, unset `LAB_BOOT_WAITS`, repeat with a fresh name and then run the full interaction test.

### Testing an earlier display retry

The lab setting `LAB_QUICK_RETRY=1` adds a first-attempt check to `LAB_RECOVER=1` in the normal-clock 16-worker foreground environment. It uses the two-second telemetry from `LAB_TELEMETRY=1`. Leave CPU sampling, library maps, startup probes and the placement experiment off. This setting is optional in the WebGPU launcher. To run it explicitly on the prepared Mac build use `LAB_QUICK_RETRY=1 bash "Open Tabphone WebGPU Lab.command"`.

The check looks for six quiet polls beginning at or after 17.5 seconds and ending by 34 seconds. The GPU link must be inactive with no client, pending work or change in the relay and submission counts. Across about ten seconds, the guest must request at most 64 additional reads and attempt at most 96 additional compilations. The ordinary startup monitor still has to see all 18 Metal checks and the end of launchd's early phase. It also checks the previous regular status for disk and compilation progress. A panel connection, input, failure, first display event or cancellation prevents the early retry. Only the first fresh worker can take the shortcut. The original second-attempt deadline is unchanged.

For a first-frame trial only, use the same foreground `fold` or `near` environment as above. Repeat with fresh directories. The two commands below have different purposes. The first stops at the initial picture and cannot measure Home. The second replays only the worker's quiet-period condition on previous telemetry. It excludes resets and incomplete traces and counts a late picture after a positive signal as a possible false positive. Keep the underlying timelines private.

```sh
LAB_ENGINE=near LAB_RECOVER=1 LAB_QUICK_RETRY=1 LAB_YCBCR=1 LAB_CAPTURES=tmp/start-1 \
  node check-ui.mjs --boot --follow-retry --startup-only
node report-early-retry.mjs tmp/profile-near-sched tmp/profile-sched
node --test check-early-retry.mjs
```

### SpringBoard CPU placement

The virtual CPUs each retain their own compiled ARM64 blocks. Use the same normal-clock 16-worker foreground environment as the scheduler experiment. Keep recovery, startup probes and checkpoints off. The following trial uses the existing 30-second guest memory poll. On its second pass it locates exactly one SpringBoard process, sets its main thread's virtual CPU mask and verifies the result in that thread's Linux status. Existing workers retain their masks. New threads can inherit their creator's mask. This experiment does not control how the host schedules browser workers.

```sh
LAB_ENGINE=sched LAB_HOME_CPU=3 LAB_CAPTURES=tmp/bound-home LAB_START_WATCH=0 \
  LAB_ACTIVITY=1 LAB_LEADERS=1 LAB_LIBRARIES=1 \
  node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report-schedule.mjs tmp/bound-home --placement
node report-near.mjs tmp/bound-home
```

Omit `LAB_HOME_CPU` for the control. Use `LAB_ENGINE=fold` with the three activity switches off for timings. The placement report counts time on each guest CPU across the same verified actions and clips partial slices at both edges. It excludes changes of CPU between actions from its switch count and rejects any observed running time off the requested CPU. This is a local test only.

### Two-plane IOSurfaces

On this Mac, **Open Tabphone WebGPU Lab.command** launches the local 16-worker test with the normal clock, the `near` CPU, the foreground scalar guest and one automatic retry if the display fails to start. The user selects both prepared disk images in the browser. The launcher does not send files to a service. To reproduce it from the lab archive, first complete the setup above for the foreground scalar guest and the `near` CPU. Use `bash "Open Tabphone WebGPU Lab.command" --check` from the Tabphone directory to validate lab setup. The diagnostic scheduler, private library map and activity sampling are unnecessary for this launcher.

`LAB_YCBCR=1` enables read-only WebGPU conversion of Metal format 500 on the lab build. The guest must supply the extended RGFX IOSurface descriptor for plane zero of a 420f or 420v image. It supplies both pitches, offsets, the dimensions, the color range and the matrix. An unspecified matrix uses BT.601. The other accepted matrices are BT.601, BT.709 and BT.2020. Fetching texels uses the integer conversion and chroma reconstruction measured by [metal2vulkan](https://github.com/steelbrain/metal2vulkan/blob/ea3ae5c095719234b213ec521b67e16b5dffc6d5/crates/metal2vulkan/src/bind/ycbcr_convert.rs). It expands texel centers into an RGBA16Float texture on the GPU. Later bilinear sampling interpolates those colors, which can differ from sampling the two planes independently, especially near clipped colors or sharp edges. This implementation excludes writable views, blits, packed 10-bit video and other two-plane formats.

The following checks use generated pixels and no phone disks. The WebGPU test uses the browser's real command decoder for texture creation. It checks every output component against a scalar reference before and after a GPU write to the source buffer.

```sh
node --test check-ycbcr.mjs
node test-ycbcr.mjs
```

Add `LAB_YCBCR=1` to a full lab run with `--drag`. To exercise the page to the left of the app grid after recording the regular timing windows, also pass `--probe-420`. The latter gesture is separate from the drag measurement. A true `planeTexture` in the timing file indicates texture creation. A true `planeConversion` indicates a conversion in a completed and validated command buffer. The widget page can vary across launches. A completed run without these fields provides no evidence that the guest sampled this format.

### RenderBox Metal experiment

On the prepared Mac workspace, **Open Tabphone Icon Lab.command** launches the 16-worker configuration with shader tracing off. Run it with `--check` to verify local startup without opening Chrome. After extracting the source archive, build the fold engine, scalar guest with icon support and RenderBox translator before using the launcher. Keep the two disk images outside the site. Select them in the browser, click Start and wait for the Lock Screen before using Swipe up.

The guest normally uses software rendering for RenderBox while QuartzCore can still use the virtual Metal device. This optional experiment lets the browser handle a subset of RenderBox pipelines as well. It is not part of either visitor package. A rejected operation fails the browser check.

Build the normal lab dependencies, including the pinned Metal translator sources, first. The RenderBox build stages a copy under `tmp/renderbox` and checks the bridge revision. It uses the same Rust nightly and WebAssembly target as the main Metal build. The device check requires hardware WebGPU with `shader-f16`, `float32-blendable`, `float32-filterable` and `depth32float-stencil8`. The browser reads the RenderBox and IconRendering libraries from the selected build 24B156 image through the read-only disk reader. Supply the disk path as the first argument if it is outside the normal inputs directory.

```sh
bash renderbox/build.sh
node renderbox/check.mjs ../inputs/data.img
```

For a coverage comparison, append one or more local log paths after the disk path. Use logs captured with `LAB_RB_TRACE=1` from the same revision. The check compares the emitted shader names, stage constants, links, pipeline state and color attachment settings with positive test cases. The report counts distinct trace records across the files. A match measures descriptor coverage only. It cannot verify that a command completed or a picture reached the screen. Keep the original logs private.

The check compares 32 × 32 WebGPU readbacks with independent expectations for solid fills, single and multiple cubic segments, reversed winding, invalid paths, depth rejection, even-odd and nonzero opacity, simultaneous color and mask writes, distance field seeding, propagation, projection, signed distance, normals, blur, color multiplication, straight-alpha color matrices with a bias column and stretched image coordinates in normalized and pixel units. It rejects altered selectors and unverified linked functions. The result lists accepted variants by their four specialization words and their first attachment format. The 8-bit color comparisons allow a one-step rounding difference. The sampler check accepts LOD averaging only when mip selection is disabled and the minification and magnification filters agree. The guest supplies its own shader library. No material is inferred from screen position.

Additional cases cover line segments, resolving color into the third attachment while resetting the mask, masked color matrices, antialiased images, depth output, cubic gradients with four-byte aligned stops, and multiply blending with the guest's color transfer tables. For a linked effect the bridge checks the private function record and specializes the two AIR programs together in WebAssembly. A stage cache hit requires both immutable library identities. Tests change the symbol, alias, options and library, then reuse the original valid library. Pixel comparisons cover both `clampToEdges_v1` and `glassHighlight_v1`. The latter produces a coverage mask from a distance and normal texture. It is separate from the QuartzCore glass programs used by the visitor build. These checks use synthetic inputs with known results and cannot establish a full system boot.

The experimental image path also recognizes the guest's normalized filter 2 sampler with clamp-to-edge, no mip filtering and no anisotropy. It computes a 4 × 4 Catmull-Rom sample in WGSL for selected half-float and normalized textures, clamps the latter, and uses linear sampling for 32-bit float. Fractional weights and rounding can differ from Metal hardware. Unsupported uses outside the verified RenderBox programs still fail. Tests measure the lobes on a step in both axes.

The four verified `spill_fragment` variants consume a temporary layer in color slot 2 and clear the pixels they use. Two add half-float color to the primary target and saturate its alpha. One of those also subtracts the excess alpha from RGB. The other two blend the layer over the primary target with or without a coverage mask. All leave coverage unchanged. The bridge takes separate scissored copies of simultaneous framebuffer inputs and charges each copy against the existing fetch limit. The hardware tests read all three attachments after two overlapping draws. A separate image test exercises direct texture coordinates with mask and opacity.

Additional cases exercise tinted opacity with depth output, masked multiply blends, minimum blending, gradients that modulate existing coverage, and images written to the temporary layer with or without the guest's color transfer tables. The filter tests include a twelve-sample blur, plus a color transform with two tables, two 3 × 3 matrices and a translated clipping interval. The tests use zero and nonzero alpha and include negative channel values.

The rounded-corner tests compute expected distances in pixels, check the guest's antialiasing against neighboring pixels in each 2 × 2 group and cover the inverted linear falloff. The angular stroke test uses a reference angle from `Math.atan2` and independently evaluates the colored outline. The shader reproduces the guest's polynomial approximation and uses its wrap point. Both linear and angular gradients can write into the third color attachment.

The `path_edges_vertex` draw has no Metal fragment function. The lab records this as `vertex_only`. It accepts a missing function name only for the verified path with all color writes disabled and depth and stencil attached. The test paints through the resulting depth and stencil values and checks every pixel of the primary and coverage targets. The diagnostic trace also records function-name lengths and offsets if a different shader has a malformed descriptor.

The interior path uses each segment's endpoints and a guest-supplied anchor to build triangles. The winding test checks opposite signs for front and back faces. The alpha ramp uses the third color attachment as both source and destination, interpolates the guest's color stops and samples its noise texture. The test reads a pair of adjacent stops from a buffer starting at a 12-byte offset.

The straight exterior test covers both observed line selectors. The second appears beside straight interior triangles and the vertex-only pass. The first launch of Clock also requests a red-channel mask. The translated image shader clamps the coordinates before sampling, applies the tint and opacity in half precision and writes the resulting alpha. Its test varies source alpha along both axes to check all four clamp boundaries.

For a separate lab run on real system commands, prepare the fold engine and foreground scalar guest above. These examples use normal time and full resolution. Set `LAB_RB_ICONS=1` for the targeted guest. Omit it for a system-wide experiment with the standard foreground scalar guest. Always use new site and capture directories. The visitor exporter rejects the experiment.

```sh
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1 LAB_CPUS=12
export LAB_FAST=1 LAB_FOREGROUND=1 LAB_SCALAR=1 LAB_ENGINE=fold LAB_JIT_BUDGET=262144
export LAB_ASYNC=1 LAB_READ_AHEAD=1 LAB_POOL=1 LAB_REFRESH_HZ=60 LAB_SHARE=1
export LAB_MODULE_KIB=1024 LAB_WORDS=1 LAB_BATCH=1 LAB_TELEMETRY=1 LAB_TIMELINE=1
export LAB_SCANOUT=1 LAB_RECOVER=1 LAB_STAMPS=1 LAB_CATCHUP=1
export LAB_RENDERBOX=1 LAB_RB_AIR=1 LAB_RB_ICONS=1 LAB_RB_TRACE=1
bash build-ikernel.sh
node site.mjs tmp/rb-test-site
LAB_PANEL_MS=115000 BOOT_MS=550000 LAB_STATIC=tmp/rb-test-site LAB_CAPTURES=tmp/rb-test-boot node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
```

The paired icon-service runs use the stock unkernel engine, eight CPUs and the earlier JIT budget. Reuse the kernel from above.

```sh
export LAB_ENGINE=stock LAB_CPUS=8 LAB_JIT_BUDGET=65536
node site.mjs tmp/rb-icons8-site
LAB_PANEL_MS=115000 BOOT_MS=550000 LAB_STATIC=tmp/rb-icons8-site LAB_CAPTURES=tmp/rb-icons8-boot node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
```

For the full-resolution 16-worker test, keep the exported settings and the foreground scalar guest from the twelve-worker run. The first browser run saves a local diagnostic log. The second build omits the shader trace. The motion report measures changes to the icon area during the middle eight seconds of a pointer drag.

```sh
export LAB_ENGINE=fold LAB_CPUS=16 LAB_JIT_BUDGET=262144 LAB_RB_ICONS=1 LAB_RB_TRACE=1
export LAB_PANEL_MS=115000 BOOT_MS=550000
node site.mjs tmp/rb-icons16-trace
LAB_STATIC=tmp/rb-icons16-trace LAB_CAPTURES=tmp/rb-trace node check-ui.mjs --boot --interactions --cycle-clock --extended --drag >tmp/rb-trace.log 2>&1
node renderbox/check.mjs ../inputs/data.img tmp/rb-trace.log
unset LAB_RB_TRACE
node site.mjs tmp/rb-icons16
LAB_STATIC=tmp/rb-icons16 LAB_CAPTURES=tmp/rb-timing node check-ui.mjs --boot --interactions --cycle-clock --extended --drag
node report.mjs tmp/rb-timing
node report-timeline.mjs tmp/rb-timing
node report-motion.mjs tmp/rb-timing
```

The targeted kernel omits Carryseed's injected `RB_DISABLE_GPU=1` only when launching iconservicesagent. That gives the icon service the option of using Metal. There is no guarantee it chooses that path. The default guest, system clock and QuartzCore settings are unchanged. `LAB_RB_TRACE=1` is for diagnosis only. The test records recognized shader names, linked function names, typed specialization values and attachment or sampler settings. It allows outstanding clients 24 seconds to report more requests after an error, then fails on the original error. Disable tracing when timing a run. Keep guest libraries, Metal buffers and local logs out of the website.
