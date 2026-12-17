# Tabphone

Tabphone runs the iOS user space from a prepared Carryseed installation in desktop Chromium. The page contains a Wasm ARM64 emulator, its just-in-time compiler, the virtual devices and the interface. The browser does all the emulation. No native VM or cloud service is needed to run it.

## Start on a Mac

1. Finish setup in [Carryseed](https://github.com/everettjf/carryseed). Quit Carryseed and keep it closed until you finish.
2. Keep `Open Tabphone.command` and `Tabphone.html` together. Double-click the launcher. It opens Chrome and a temporary Finder folder of shortcuts.
3. For a saved system, drag the three system shortcuts and your matching `.tps` checkpoint into the page. Select **System boot** and **Resume**. For a cold boot, drag just the three system shortcuts and press **Start**. Keep the tab open. An Apple logo is an early stage of startup.
4. Use the mouse or touch on the display. If the display is asleep, press **Wake**. On the Lock Screen, press **Swipe up** once. It sends a timed touch from the very bottom of the glass. The Home and Power keys send separate hardware events. Allow time for iOS to respond before repeating a gesture. App switches can still take tens of seconds, sometimes minutes.
5. To speed up future starts, open an app that you use, return Home, wait for the icons to settle and save a new checkpoint. If you have just mounted a fresh system, let background services finish as much work as possible.
6. **Pause** keeps the session in memory. **Save checkpoint** writes a private download. **Stop**, reloading and closing discard unsaved changes. Delete the temporary folder of shortcuts when done. To reopen the page, run the launcher again.

**iOS tools** runs two short tests in the serial console instead of starting the whole system. **Compact display** requests 640 × 1384 at 10 Hz on an iPhone image. Disable it for other device families or to use the original resolution at 15 Hz. Actual frame rates can be far lower. Four cores are recommended on a fast desktop with ample RAM.

### Local files and privacy

Use prepared images that you are authorized to run. This package contains no firmware, iOS binaries or guest disk images. The launcher uses Python 3 to serve only the self-contained HTML once, on a random loopback port with cross-origin isolation headers. It exits immediately after serving the page. Isolation lets browser workers share memory. Files selected in Chrome stay inside the browser. The virtual network has no bridge to the Internet.

Double-clicking the HTML directly also works in Chrome, with one CPU core. Use the file picker in two passes and press Shift–Command–G to visit the folders below. A multi-core checkpoint requires the launcher.

| Files | Default folder |
| --- | --- |
| Image and rootfs.img | `/Applications/Carryseed.app/Contents/Resources/vm/` |
| data.img | `~/Library/Application Support/Carryseed/` |

The launcher looks for a private `Tabphone.tps` beside the HTML first. In this workspace it then checks `../work/checkpoints/Interactive.tps` (the warmed Home Screen) and finally the original `../work/checkpoints/Tabphone.tps`. The shortcut is called `Tabphone.tps` in all three cases. You can always add a checkpoint file manually. A checkpoint includes guest RAM and temporary disk writes. It can contain private information. Keep it on your machine, load only trusted checkpoints and avoid sharing logs and screen captures without checking them. The system drive may already contain personal information. Avoid signing in or entering sensitive data.

Checkpoint restore checks the original three names, sizes and modification times. It depends on the same underlying bytes. Reopening Carryseed or updating its images can invalidate a checkpoint. Choose **Remove checkpoint** for a cold boot in that case. Copying a checkpoint elsewhere does not copy the base files. The saved core count, display settings and guest clock resume with the system. An interactive checkpoint uses fewer instructions per tick to advance UI timers sooner. Cold boot attempts a single wake if the display sleeps before the second frame. It leaves later idle locks and manual actions to you.

## Execution

The [iDroid architecture](https://github.com/tiann/iDroid/blob/9fdb11af7312f58b51f97d74412d2724e9c1663b/docs/architecture.md) relies on ARM64 execution, Linux processes, virtual memory, signals and seccomp. [Carryseed](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/docs/vm.md) packages a Linux kernel and a Debian environment for that workload. A modified [Vetro](https://github.com/1vcian/Vetro/tree/4d6d2f3d26e6ef44c8f9abfffaf2cdbaa4931eed) emulates the ARM64 computer inside Web Workers. It interprets instructions and translates frequently used code to Wasm shared among the workers.

After Linux starts, Carryseed's ikernel handles the Darwin system calls of real Apple binaries. System boot launches /sbin/launchd. Tools mode launches /bin/df and /usr/bin/vm_stat. This is a compatibility layer for iOS user space. Apple's XNU kernel and the physical iPhone boot chain are outside this design.

Browser File objects supply 128 KiB slices on demand. The root filesystem is read-only. Changes to the iOS data volume and swap go into separate sparse maps of 4 KiB pages outside the Wasm heap. The old 512 MiB data cap is gone. Tab memory and available download space still limit the session. System mode uses 2,688 MiB of guest RAM and a 3 GiB virtual swap disk. Tools mode uses 1,024 MiB. Allow several additional GiB for generated code, dirty pages, caches and checkpointing. The write counter measures unique data pages, excluding swap.

### Interactive performance

The isolated page signals a pending pointer or key event in shared memory. The emulator worker checks that signal between short execution runs. It sends the first packet immediately when the panel is ready. Continued touches use smaller runs, with packet spacing in guest time to preserve the shape of the stroke. The panel assembler copies each received slice from Wasm into its final frame buffer. Guest CPU time still governs when a new frame arrives.

The parallel JIT translates common scalar ARM64 atomic operations to Wasm atomics for aligned, permission-checked RAM. Other accesses fall back to the CPU interpreter. A range index restricts code cache scans on translation invalidations. The multi-core JIT divides a 288 MiB code budget among the cores. The browser also needs memory for compiled code and guest data.

New checkpoints can carry a bounded list of hot guest instruction addresses and translation flags. The cores use these hints to compile frequently used code on the first call after restore. They read and translate the instructions again from the restored guest. Older Tabphone checkpoints work with this build. Use this version for new saves, as older readers may reject the additional data.

The display service uses guest-local port 27042. The canvas consumes Carryseed's raw RGBA frames. The page sends touch and hardware key packets back over the same virtual link. The orange startup graphic is a waiting indicator. No screen recordings or iOS screenshots are embedded. Saving temporarily stops parallel execution and reconnects the panel.

## Measurements and limitations

The interactive build is still much slower than a physical phone. These are elapsed times from a local four-core Chromium test with a single active guest. Each build started in a fresh browser from the same saved Home Screen. Clock had previously been opened and sent to the background. The original build used a copy with the new translation hints removed. The saved machine bytes and disk pages were verified identical.

| Event | Earlier build | Interactive build |
| --- | ---: | ---: |
| Restore to first Home frame | 5.1 s | 5.1–5.3 s |
| Tap to readable World Clock | 35.2 s | 26.2–26.5 s |
| Swipe up to Home grid | 44.6 s | 24.9–33.1 s |

A separate out-and-back drag produced 30 pointer events per build. The median time from the browser posting an input message to its receipt in the emulator worker fell from 30.84 ms to about 0.3 ms. This measures a single part of the input path. It excludes guest input processing, rendering and presentation.

The app timings use the first matching guest frame painted on the canvas. Clock's black or white launch screen does not count. The Home frame is the point at which the app grid is visible again. Browser scheduling, guest load and JIT warmup can change these times considerably. The earlier column shows one run. The interactive column shows the range over two runs. Background CPU load was not controlled. The guest still has to execute billions of ARM instructions, handle virtual memory and draw the screen in software.

Using the original Home checkpoint, with Clock unopened, the same full-brightness World Clock frame took 104 seconds in the earlier build and 76 seconds in the interactive build. The earlier test overlapped other benchmark work, so these two values only illustrate first-launch cost. Settings, which had not been opened in the warmed checkpoint, first showed its title and account panel 72 seconds after tapping. Text wrapped heavily and overlapped the search field on this compact screen. Opening an app before saving the new checkpoint can improve its next launch. Other apps can take longer or fail to launch. A checkpoint keeps the state of all apps at the time of saving. The base system files are unchanged.

### Previous boot tests

Local tests used Carryseed 0.1.5 with a prepared iPhone OS 27.2.1 system (24B156), an Apple Silicon Mac and desktop Chromium. In compact mode, a four-core run produced the first live frame after about 162 seconds. The earlier single-core build took about 290 seconds. Restoring the four-core boot logo from a 769 MiB checkpoint took 5–8 seconds in separate tests. Both tuning runs reached the Lock Screen. After waking and swiping up, the continuous four-core cold run reached the first Home Screen in about 44 minutes, including manual checks and saves. A fresh browser restored the first 1.6 GiB Home Screen checkpoint in about nine seconds. Some icons were still loading at that point. All 15 app icons and all four dock icons were visible by minute 58. A 1.84 GiB private checkpoint of this fully drawn Home Screen restored its first frame in 6.5 seconds using the Mac launcher. In a separate restored run, a tap on Clock opened World Clock in roughly two and a half minutes. The compact screen can clip text or controls. On a separate Lock Screen checkpoint the Swipe up control took about two minutes to show the grid under load. These are elapsed times on one machine. Guest time can advance far more slowly.

The two iOS tools exited with code 0. The browser check verified the originals' modification times, drag and drop, pause and resume, zero HTTP requests in file mode and one in launcher mode. The stress test exercised 576 MiB of private writes. The live guest reached 591 MiB and kept running. The tests used real browser execution throughout. Separate offline QEMU/HVF diagnostics compared timing and icon loading in temporary overlays. No native VM, native snapshot or display stream participates in the browser app.

There is no Metal acceleration, Internet bridge, audio playback, raw IPSW importer or IPA installer. The CPU implements a subset of later ARM extensions and approximates address authentication for Carryseed's key-disabled configuration. Individual services can fail. The serial console helps distinguish service startup, a listening display and a guest crash.

## Build and test

This build uses Node 24, npm and the Rust nightly of 2026-10-25 with rust-src. The included build script overrides the older upstream toolchain pin. In the extracted directory run

```sh
rustup toolchain install nightly-2026-10-25 --profile minimal --component rust-src
LARGE=1 ./build.sh
```

This creates Tabphone.html beside the launcher and runs the component tests. LARGE enables the optional capacity test. The additional browser test uses a local Chromium executable and a directory with the three input filenames.

```sh
export CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node app/check-browser.mjs Tabphone.html /path/to/inputs
```

BOOT=1 waits for launchd, FRAME=1 waits for a guest frame and RESUME=/path/to/Tabphone.tps tests restoring. For parallel execution use the one-shot localhost URL printed by `./Open\ Tabphone.command --serve-test` as the first argument within 60 seconds. The automated test checks pixel delivery. Determining the content of a frame requires visual verification.

To reproduce the interactive benchmark on the tested compact Home Screen, check first that Clock is at 60% of the width and 42% of the height. The test taps there, looks for the dark World Clock view, waits four seconds and sends Swipe up. It identifies frame candidates by pixel colors specific to this layout. A different app, wallpaper, icon position, appearance or system version can invalidate the result. Inspect the screen separately when adapting the test. The timer for the worker message is independent of the framebuffer measurements. The test does not save guest images or a checkpoint.

```sh
node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

Set `DRAG=1` for the separate pointer handoff test. It sends a continuous drag below the icon grid, then prints the event count and median. Use a fresh loopback URL for each run.

The Vetro directory contains the Rust workspace and JS files used for this build. The separate changes.patch records the modifications against the pinned upstream tree. Application source lives in app. The standalone HTML is assembled by app/build.mjs.

## Attribution

Modified 14 December 2026. Vetro copyright © 2026 Lucian Medrihan (https://github.com/1vcian/Vetro). The emulator and this integration use AGPL-3.0-only. See LICENSE and Vetro/NOTICE. Changes include large-disk offsets on wasm32, scalar LSE atomics in the parallel JIT, jump cache indexing, translation hints, prioritized input handling, support for the guest's arm64e execution mode, scalar and vector half-precision floating point, worker-owned virtual disks, multi-core support for these disks, checkpoint streaming and a new browser frontend. This package contains no Carryseed or iDroid binaries. Independent of Apple, Carryseed and iDroid.
