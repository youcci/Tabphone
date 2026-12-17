## Carryseed on unkernel

See [the lab guide](unkernel-lab/README.md) for the browser comparison and experimental system boot. Run the existing build.sh first and then bash unkernel-lab/prepare.sh. The rest of this document describes the original Vetro release.

# Tabphone

Tabphone runs the iOS user space from a prepared Carryseed installation in desktop Chromium. The page contains a Wasm ARM64 emulator, its just-in-time compiler, the virtual devices and the interface. The browser does all the emulation. No native VM or cloud service is needed to run it. See [measurements and limitations](#measurements-and-limitations) for the Clock and Home tests on the settled checkpoint.

**[Virtual Metal](#virtual-metal-device)** translates guest command buffers to WebGPU. The iOS test checks 16 glass background functions and two foreground functions. Cold boots on build 24B156 reached the Home Screen, Clock, Stopwatch, Settings, Calculator and Control Center with guest QuartzCore glass shaders running on WebGPU. Support remains experimental.

In the ordinary saved-session path, **[Liquid Glass](#liquid-glass)** translates four QuartzCore glass backgrounds from a compatible local iOS image to WebGPU. The software guest still supplies the rest of the display.

**Display.** New boots use the original device resolution. On this iPhone the display measures 390 × 844 points, backed by 1170 × 2532 pixels. An older 640 × 1384 save restores its narrow layout. For that case, use **Stop**, **Remove checkpoint**, then **Start** to boot at the original size. Removing a checkpoint from the picker leaves the file on disk.

**Performance.** The detailed timing comparisons below used the earlier 640 × 1384 display. The original panel has about 3.34 times as many pixels, and its interaction times can be longer. See [display tests](#display-tests) for the new configuration.

## Start on a Mac

1. Finish setup in [Carryseed](https://github.com/everettjf/carryseed). Quit Carryseed and keep it closed until you finish.
2. Keep `Open Tabphone.command` and `Tabphone.html` together. Double-click the launcher. It opens Chrome and a temporary Finder folder of shortcuts.
3. For a saved system, drag the three system shortcuts and your matching `.tps` checkpoint into the page. Select **System boot** and **Resume**. For a cold boot, drag just the three system shortcuts and press **Start**. Keep the tab open. An Apple logo is an early stage of startup.
4. Check the display header for **WebGPU** or **Canvas**. Use the mouse or touch on the display. If the display is asleep, press **Wake**. On the Lock Screen, press **Swipe up** once. It sends a timed touch from the very bottom of the glass. The Home and Power keys send separate hardware events. Allow time for iOS to respond before repeating a gesture. App switches can still take tens of seconds, sometimes minutes.
5. To speed up future starts, open an app that you use, return Home, wait for the icons to settle and save a new checkpoint. If you have just mounted a fresh system, let background services finish as much work as possible.
6. **Pause** keeps the session in memory. **Save checkpoint** writes a private download. **Stop**, reloading and closing discard unsaved changes. Delete the temporary folder of shortcuts when done. To reopen the page, run the launcher again.

**iOS tools** runs two short tests in the serial console. System boot uses the device’s original display at a requested 15 Hz. The optional **Reduced resolution** setting requests 780 × 1688 pixels at 10 Hz for iPhone images. The lower scale can still cause oversized controls. Keep this option off for accurate sizing and for other device families. Actual guest frame rates can be far lower. Four cores are recommended on a fast desktop with ample RAM.

## Virtual Metal device

**Metal test** starts a fresh, disposable guest from the three local Carryseed files. A selected checkpoint stays untouched. Click **Start** in desktop Chrome with hardware WebGPU and look for **Guest Metal verified**. The test uses an iOS command-line program and prints its results in the console. It does not open the Home Screen.

An iOS process calls `MTLCreateSystemDefaultDevice`, creates a queue on `RgfxMetalDevice` and commits 28 command buffers. The shaders come from the selected iOS disk. The test supplies small textures and constants. It checks these results inside iOS.

- A copy, fill and BGR5A1 texture round trip preserve all 4,096 expected bytes.
- The first glass draw uses a split red and blue texture and a circular signed-distance field. The guest selects depth clipping and exercises both default and explicit single-view mappings. The first draw depth-tests the fragments, resolves a 4× multisampled color target and checks that a Boolean visibility query writes 1 into guest memory.
- The next 18 draws use QuartzCore’s original glass shaders. Both `variable_blur_vert_lpf` and `variable_blur_vert_lph` run with their matching `glass_background` variants (`r`, `minimal`, `cr`, `c`, `e`, `re`, `ce` and `all`) and `glass_foreground`. The two background layouts use 320 and 240 bytes. Each foreground pass uses 80 bytes and a single-level source. The guest changes the green channel for each draw and checks the result in both a locked BGRA IOSurface and a copied buffer. The foreground pixels were `ff27f214` and `ff27f614`. The test also exercises indexed draws and premultiplied source-over blending.
- The guest exports and imports a shared event. A command buffer signals through one handle and waits for a new value through the other. The guest observes the first signal, releases the wait and checks the final value.
- `std_vert1_lph` and `luma_boost_lph` draw overlapping triangles. The guest changes offsets mid-pass and reads back the expected cumulative BGRA word `ff4e4e8e`.
- Buffer 22 uploads a fresh image, dispatches the MPSImage kernels `D8F18H` and `D8F18V` in sequence and copies the result to a shared buffer. The first dispatch covers 64 × 32 pixels. The second covers 63 × 31 and leaves sentinel values in the last row and column unchanged. The red and blue samples read back as `ff1622df` and `ffe67216`.
- Buffer 23 runs `U16P3F3H` and `U16P3F3V`, the filters requested by SpringBoard during startup. The guest checks an R8 mask converted to BGRA. All 1,953 pixels in the requested region must be `ffdf0000` and the other 95 must retain the sentinel.
- Buffer 24 uses a private heap and a 3D texture. It copies into slices 1–3, reads part of slices 2–3 back and checks the untouched row padding. It generates seven levels from a 128 × 128 mask, then checks the 2 × 2 and 1 × 1 levels and the bytes adjacent to a one-byte write. It also round-trips a single byte through two one-byte buffers and a mip view. It copies six distinct 8 × 8 cube faces to an array and compares all 1,536 bytes inside iOS. It declares heap residency, clears the 4 × 4 mip as a render target and reads it and the preceding level back to check that only the target changed.
- Buffer 25 runs the wake compositor’s `downsample_blur_vert_lph` and `downsample_8_frag_lph`. The guest draws the two halves of the output across a render barrier, changes the sampler LOD clamps and reads the BGRA surface. The three observed pixels were `ffff0000`, `ff800080` and `ff0000ff`.
- Buffers 26 and 27 exercise `alpha_threshold_lph` and `alpha_smooth_threshold_lph` using the sampler embedded in the Metal library. The guest reads back `00000000` and `ffff0000` on opposite sides of the alpha edge.
- Buffer 28 runs `brim_init_lph`, `brim_jump_lph` and `brim_outline_lph`. The guest checks all 2,048 coordinate pairs in the first RG16Uint texture, including the transparent border outside the image. One jump spreads the seed at (32, 16) to each immediate horizontal neighbor. The final pass must produce a red outer edge and a green inner edge. The test uses a single writable color target.

A separate browser test translated and dispatched 48 horizontal and vertical variants of the F, D2, D4, D8 and U-series image filters found on this disk. All preserved a constant color throughout a partial 63 × 31 grid and left all 95 pixels outside it unchanged. A second browser test compiled and submitted five SiriUICore shader pairs with synthetic inputs. It checked the output color of the nearest-neighbor blit. The other four checks cover WebGPU validation and submission only. A third test submits VectorKit’s Clear, Grid and ImageCopy pairs, including both settings of the Grid vertex constant. It checks the clear and copied pixels, visibility reset and accumulation, and neighboring bytes in the result buffer. Both Grid cases cover pipeline compilation and submission only. The test also draws a triangle beyond the far plane. It checks that clipping removes the triangle and that clamping keeps it visible on adapters with `depth-clip-control`. A fourth test renders eight fixed-function QuartzCore variants, including perspective interpolation. Five more draws check the coverage of transparent borders at a corner, at an edge and outside the texture, plus opaque white borders and mirror clamping. It checks opaque white, transparent black and a sampled color, including three specializations with unused inputs left unbound. The edge test uses function constants that the display service sent at wake. A synthetic shape must produce a transparent corner, an opaque center and a partially covered edge. Eleven additional transition variants check pipeline creation and resource selection, including the gamma lookup, mask, noise and second sampler. All twelve tested downsample, narrow-blur and upsample programs also preserved a constant input with the supplied RGB scale of 0.5 and unchanged alpha. Both threshold programs passed an additional 32 × 32 pixel comparison. These tests use controlled inputs and do not establish visual parity with an iPhone.

The expanded browser test in `app/check-blur.mjs` now runs 39 cases, including two checks of the single-pass blur. Five additional cases cover the Home indicator color lookup, two transparent-border downsampling passes, masked variable blur and displacement mapping. The displacement case tests a transparent region, an offset sample clamped to a second color and independent control of RGB and alpha. It runs 192 draws in one encoder. The other 18 use `sdf_filter_vert_lph` and `sdf_filter_vert_lpf` with their eight matching `glass_background_sdf_*` modes and two foreground programs. These use the guest's shape and material parameters to calculate distance and normals in the fragment program. A 32 × 32 test verifies a centered 20 × 20 shape, transparent exterior and antialiasing at the corners. The shader library comes from the attached iOS disk. These isolated draws are separate from the 28 command buffers submitted by the startup probe.

**Experimental Metal reached Home on iOS build 24B156.** Use the launcher with **Image**, **rootfs.img** and **data.img**. Leave out the checkpoint or click **Remove checkpoint**. Select **System boot**, four cores and **Experimental Metal**, then click **Start**. The guest runs its 28-buffer test first. Allow several minutes for launchd, SpringBoard and the Lock Screen. If the screen sleeps, click **Wake**. Wait for the clock and controls, then click **Swipe up**. It can take tens of seconds for a gesture to complete. The icons can appear before the wallpaper.

The cold boot uses a disposable disk overlay. It disables checkpoint saving and the saved session’s glass reconstruction. The Linux guest, Carryseed iOS user space, ARM64 translation and Metal translation run in Chromium. A local launcher serves the standalone page once to enable parallel WebAssembly. Rendering uses the browser’s WebGPU device. No separate graphics server is involved.

### Browser performance with Experimental Metal

#### Experimental Metal crash and ARM64 profiling

The failure reported in backboardd on build 24B156 came from the combination of `downsample_blur_vert_lph` and `single_pass_blur_3_lph`. The bridge now translates the fragment program from the supplied QuartzCore library. It binds the four sample locations, the narrow blur constants, the guest sampler and the EDR scale. Two browser tests exercise the reported four-attribute, two-slot descriptor with a four-color texture. They check every pixel with alpha division enabled and disabled. This covers that pipeline on this build. A different shader or resource layout can still stop the guest.

The ARM64 JIT used to discard all cached jumps in a 1 GiB range after a page invalidation. It now remembers whether each instruction translation came from a 4 KiB page, a 2 MiB block or a 1 GiB block. It invalidates every cached target in the affected mapping across address spaces. The shared Wasm dispatcher also accepts an already checked jump target and skips a second lookup after a branch miss. It still checks the current instruction limit, including requests from another core to stop.

| Chromium test with 32 code pages | Prior JIT | Updated JIT |
| --- | ---: | ---: |
| Invalidate a code page each lap | 6.1 ms | 2.3 ms |
| Invalidate the adjacent page each lap | 6.4 ms | 2.3 ms |
| Resolved branches for the code-page test | 507,649 | 16,376 |
| Resolved branches for the adjacent-page test | 507,649 | 0 |

Times are medians of seven samples of 65,536 branches after a warm-up. Resolution counts include all eight samples. Each build used the same shader fix. The test checks the final ARM64 register value and includes separate checks for address space invalidations. These short tests isolate cache behavior. They cannot predict app startup time.

Large uploads to WebGPU now reuse a staging buffer of up to 32 MiB. The relay clears each reused span, validates every grant and keeps command records in their own memory. The guest still supplies the current pixels on every request.


#### Cold boot and interaction

The release HTML has SHA-256 `f269c6d015481ed9d3b3923a79489928a900cdb774fb4bb64f92f1178353539c`. The comparison used four browser workers, build 24B156, the stock 1170 × 2532 display, hardware WebGPU and a fresh overlay without a checkpoint. All builds translated the new blur shader from the same guest disk. The earlier CPU build had temporary profiling instrumentation. The release includes the opt-in counters described below.

| First visible result | Prior JIT with blur fix | Updated A | Updated B | Settings first |
| --- | ---: | ---: | ---: | ---: |
| Full-color Home | 10m 35s | 9m 59s | 8m 18s | 8m 33s |
| World Clock | 38.0 s | 40.3 s | 32.5 s | — |
| Stopwatch from World Clock | 5.8 s | 5.0 s | 5.1 s | — |
| Home from Clock | 5.9 s | 6.3 s | 5.9 s | — |
| Settings | 34.1 s | — | — | 57.6 s |
| Home from Settings | 18.2 s | — | — | 14.5 s |
| Control Center from Home | 24.5 s | 25.2 s | — | 24.4 s |
| Home button to dismiss Control Center | 6.2 s | 7.8 s | — | 7.1 s |

Each column is one run. A dash means no valid measurement. The test samples the actual canvas about every two seconds at boot and every 0.75 seconds during interaction, plus capture time. It waits five seconds between steps. Some builds and tests ran during the earlier startup. The runs also differed in wake timing and the number of background tasks. The figures cannot isolate the effect of the JIT on boot time or predict animation frame rates.

- In A, the Settings detector matched the shrinking Home icons during launch. Both Settings timings have been excluded. The corrected detector requires the pale header and list background. Control Center opened after the interrupted launch.
- In B, tapping Settings after Stopwatch and Home produced a black launch screen with a status bar. The test timed out after 110 seconds. For roughly the last 80 seconds guest execution continued without a new Metal submission. There was no reported pipeline rejection during that interval.
- One more run of the updated HTML reached Home with black wallpaper. The guest reported that CollectionsPoster exited with signal 9. That run was stopped after 14 minutes without a full-color result. Both A and B recovered after similar process exits. The cause remains unknown. The test now waits for the Lock Screen before swiping, with a fallback after 70 seconds of lock compositor activity. When using the launcher, wait for the wallpaper and lock controls after Wake before using Swipe up.

#### Profile samples

| Window | Core 0 resolutions to compiled code | Core 0 cold exits | Command processing | Upload preparation | Submit and wait | Writeback |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Prior · World Clock | 6.55 M | 3.79 M | 4.77 s | 1.47 s | 1.57 s | 1.62 s |
| Prior · Settings | 3.53 M | 4.83 M | 9.09 s | 2.87 s | 2.62 s | 3.53 s |
| Prior · Control Center from Home | 5.09 M | 1.79 M | 2.66 s | 1.63 s | 0.61 s | 0.36 s |
| A · World Clock | 3.55 M | 3.52 M | 5.84 s | 2.23 s | 1.92 s | 1.65 s |
| A · Control Center from Home | 2.62 M | 2.49 M | 2.55 s | 1.47 s | 0.69 s | 0.36 s |
| B · World Clock | 4.19 M | 3.19 M | 5.60 s | 2.35 s | 1.72 s | 1.49 s |
| Settings first · Settings | 5.66 M | 3.35 M | 14.26 s | 5.42 s | 4.52 s | 4.27 s |
| Settings first · Control Center from Home | 1.87 M | 2.12 M | 2.90 s | 1.67 s | 0.64 s | 0.56 s |

The nearest two-second samples bound these windows. JIT counters cover the coordinating ARM64 core. A cold exit sends execution to the interpreter. WebGPU command time includes encoding, upload and readback preparation, validation, submission, queue and mapping waits, and writing shared data back. It can overlap guest CPU execution. These times are measured at the browser bridge and cannot be treated as GPU execution time.

Clock processed about 14.6 billion guest instructions in the baseline window and 22.0 and 21.4 billion on the two updated runs. Despite higher instruction throughput and fewer repeated target resolutions, app delays varied considerably. Control Center still spent several seconds preparing and completing GPU commands. Reusing the upload buffer reduces allocation churn but does not reduce bytes moved. Reducing the number of interpreted cold blocks and transfers of unchanged texture data are the next performance targets. Transferred textures need a reliable guest-side indication of changes before reusing prior contents.

Set `PROFILE_JIT=1` when running `app/benchmark-metal.mjs` to capture cumulative counters in `profile.jsonl` in the output directory. Subtract successive samples to obtain interval totals. The `elapsed` field uses milliseconds from Start. The `steps` field covers all cores. Set `SETTINGS_FIRST=1` to omit Clock and test Settings first. For manual collection, append `#jit-profile` to the launch URL before starting the VM and enable debug messages in the browser console. Normal launches do not collect this trace.

The separate Settings-first run reached the application list in 57.6 seconds with the corrected screen checks. It ran about 31.5 billion guest instructions in that window. The earlier baseline ran Settings after Clock and executed about 8.3 billion instructions. This difference in work and the timeout in B prevent a reliable app-launch speedup claim. The Settings-first run logged a breakpoint in the guest ChronoCore service. Clock and Control Center still take seconds to respond. Horizontal drags can also leave the page in its original position.

The updated browser reached Home with the dock over the wallpaper. The test recorded the original QuartzCore background and foreground programs completing in A. The Settings-first run completed background draws over the wallpaper in Control Center. This is coverage of specific programs and screens. It does not establish support for arbitrary Metal operations or every app.


#### Earlier measurements

These runs used the original 1170 × 2532 display, four ARM64 workers, hardware WebGPU and new private overlays on build 24B156. They started with the three Carryseed files and no saved session. Only the initial page came from the local launcher. The Linux guest, ARM64 emulation, shader translation and rendering ran in the browser.

The timed build has SHA-256 `425faa7ca2e58c434d1e53cb9222a7284d5b53189e4988fe810568ea836150ef`. The table gives wall time from Start or the individual input to the first matching screen. The test samples the actual canvas approximately every two seconds at boot and every 0.75 seconds during interaction, plus the time needed to capture the screen. App launch requires recognizable app contents. A blank launch view does not qualify. The five-second pauses between actions are excluded.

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

The previous successful build took roughly 11½ minutes to reach Home. Its screenshots were taken manually at different intervals, so they do not establish a precise percentage change for each app. A new run of that build stalled on the Lock Screen after a Metal integer overflow. The queue reader could decode an unwritten sequence field in a wrap marker. The new reader skips the marker before decoding the sequence. A test reproduces the failure with nonzero bytes left over from an older command.

#### Changes in the browser and the guest

- The Metal system boot now sets the multicore clock before the conformance process starts the workers. The first gesture can keep the same workers and their compiled ARM64 code. Revisited disk blocks become the last candidates for eviction, with up to 256 MiB of file data retained on this path.
- The guest relay puts messages of up to 496 bytes in the header sector. It gathers up to 62 independently checked spans per request. Transfers use up to 4 MiB at a time. Page-aligned transfers can use the client's own shared memory directly. Partial pages retain strict byte boundaries.
- The queue reader snapshots each published section once. Completion records are written in groups before advancing the producer. The worker yields when the guest posts a reply. GPU readbacks start together and finish before shared updates or events are acknowledged.
- Bounded caches reuse the compiled stages for the same library, profile and exact constant bytes. A separate cache reuses a WebGPU render pipeline only when the generated shader and render state match. Guest resources, bindings and dynamic variants remain separate. The first run recorded 306 stage hits in 536 lookups, 46 reused pipelines in 260 lookups and 3,203 reads grouped into 446 requests by the time the test tried to close Control Center.

#### Reproduce the timings

Run `./Open Tabphone.command --serve-test` alongside a built page. In a separate terminal in the source directory, run `node app/benchmark-metal.mjs "$url" /path/to/inputs /path/to/captures` with the printed one-shot URL assigned to `url`. Use a new URL and an empty capture directory for each run. The test requires the stock 24B156 icon layout, Playwright Chromium and hardware WebGPU. It checks the presented canvas, background and foreground glass submissions, unchanged input modification times and the absence of further HTTP requests. It stops on rejected GPU submissions or a missing screen.

### Previous standalone build

I used a fresh Chromium session with four browser cores, a 1170 × 2532 display, Experimental Metal enabled, no checkpoint and a disposable write overlay. The unmodified HTML completed the following sequence in a single boot. It took about 11½ minutes to reach full-color Home and about 19 minutes through the last return Home, including waits between test steps. The wallpaper appeared after the icons. Some apps took tens of seconds to open. These timings describe one run on this Mac.

| Screen or action | Verified on the previous page |
| --- | --- |
| Home | Loaded the wallpaper, app icons and dock and completed both distance-texture and analytical background draws. The display acknowledged a direct IOSurface copy. |
| Control Center over Home | The controls showed colors from the wallpaper. One submission using both background families contained 1,984 operations. |
| Calculator | Opened from Control Center in about 50 seconds. Entering 7 + 5 produced 12. The menu used `displacement_map_lph` and glass draws. Scientific mode reopened the menu over the keypad. Returning Home completed a 3,762-operation submission. |
| Clock | Opened World Clock. Switching to Stopwatch completed 617- and 928-operation submissions with `glass_foreground_sdf_lph`. Returned Home. |
| Settings | Opened Settings, scrolled the list and opened Control Center. The same controls showed a gray, blurred list beneath them. Dismissed the panel and returned to full-color Home. |

The browser log contained no rejected Metal buffers, calls or pipelines during this run. The harness saw one HTTP request for the page and no subsequent HTTP requests. All three input modification times were unchanged. The log still reported a guest breakpoint in the ChronoCore service. A successful run does not establish support for all apps, builds or GPU operations. The images of the stock interfaces show this run. The older startup probe and Apple logo images are separate.

### What the cold boots showed

All runs used four browser cores and the full 1170 × 2532 display. I used the original display images and a fresh write overlay each time. The launcher served the page once. The browser tests checked for subsequent HTTP requests and changes to the modification times of the three input files.

- During development I paused the emulation at failed requests, then recompiled and retried them in the browser. The first run reached Home and opened Clock. Switching to Stopwatch completed a 738-operation submission with `glass_background_sdf_minimal_lph` and `glass_foreground_sdf_lph`. Returning Home completed a 1,445-operation submission. The display then stopped changing during an attempted Settings launch.
- A separate, unmodified intermediate build reached Home in roughly 14 minutes and opened Settings. The wallpaper was still black when I tapped Settings. Scrolling exposed a missing sampler mode, and opening Control Center exposed an unsupported framebuffer read. I added both to the translator.
- The next diagnostic boot reached the full-color Home Screen without a retry. The browser completed a 715-operation submission containing `glass_background_sdf_cr_lph` and `glass_foreground_sdf_lph`. Launching Settings with the wallpaper loaded required a compressed wallpaper texture. That run decoded it using a second WebGPU device in the same browser because the first device had already been opened. The bundled build requests ASTC when creating its device and samples the original compressed texture directly.
- After implementing three Core Image passes and support for compact coverage draws, I scrolled Settings and opened Control Center. A 1,651-operation buffer completed with `glass_background_cr_lph` and `glass_background_sdf_cr_lph`. I dismissed Control Center, returned Home and opened it again. The controls picked up the colors behind them.
- Another automatic cold boot timed out with partially loaded Home icons over a black background. A separate boot opened World Clock and completed 657 operations with two glass passes. A subsequent transition failed to compile a fixed-function fragment variant. I reproduced this class of compiler error with two specializations, covering boolean masks and three-channel gamma lookup. Both now pass WebGPU pipeline creation. The browser test covers 28 fixed-function cases in total, including maximum-channel and angular texture coordinates.
- An uninterrupted four-core run on the unmodified standalone page passed the full Home → Settings → scroll → Control Center check. This was the version just before the new display handoff. I saw the icons over black first. The wallpaper arrived later, roughly 21 minutes after launch, with other test VMs running. Settings completed a 542-operation submission with `glass_background_sdf_cr_lph`. Control Center over the scrolled Settings page completed 1,735 operations with both background families. The test matched the Home icons, dock and wallpaper, the Settings header and rows and the Control Center sliders. It exited after roughly 24 minutes with zero reported Metal rejections, no page errors, no further HTTP requests and unchanged input modification times.
- With the display handoff enabled, an independent unmodified boot passed the same checks. This run took roughly 24 minutes to full-color Home and 26 minutes through Control Center, also with other VMs running. A 495-operation Settings submission and a 1,544-operation Control Center submission both used `glass_background_sdf_cr_lph`. The console confirmed direct display copies. These are elapsed times on this machine under load.
- The next diagnostic boot reached Home, opened World Clock and switched to Stopwatch without a retry. The browser completed a 674-operation submission with `glass_background_cr_lph`, `glass_background_sdf_minimal_lph` and `glass_foreground_sdf_lph`. The earlier intermittent Clock failure did not recur, so its exact specialization remains unknown. I returned Home, opened Control Center (1,928 operations with both background families), launched Calculator and entered 7 + 5. The phone displayed 12.
- There were four diagnostic stops after that calculation. The mode menu needed an integer coverage flag and `displacement_map_lph`. I updated the translator in the browser and retried the pending requests. The menu completed a 665-operation frame with `glass_background_sdf_cr_lph` and `glass_background_all_lph`. After selecting Scientific I reopened it over the keypad. Returning Home needed 192 small draws in a pass, then 701 scissored framebuffer copies in another pass. With the new budget checks, the 2,477- and 3,762-operation submissions completed and full-color Home returned. The Calculator menu and return were tested with those live updates. The final package includes the same fixes.
- With the menu and draw fixes bundled, the next cold boot reached full-color Home in about 10 minutes 40 seconds with no other test VM running. Calculator opened in roughly 90 seconds after two taps and computed 7 + 5. One mode-menu command then exceeded the 64 MiB allowance for temporary GPU storage. The new implementation pools alpha-mask textures and compute conversion targets across sequential passes. Gamma tables are shared within a render pass and refreshed between passes. A submission can borrow up to 128 MiB of unused space within the existing client and device limits, then releases it on completion or rejection.

### Display handoff

The four-core browser path implements Carryseed’s `kPresent` request. The worker keeps up to two complete copies from the existing mapped Metal readback. The display selects the IOSurface by ID after the guest’s event wait. Only then can it acknowledge a copy and release the compositor’s buffer early. A missing, unsupported or retired surface goes through the original panel connection. The guest still receives its shared-memory writes. A successful transfer prints `Metal display copied IOSurface` once. The normal panel handles power and input in either mode.

Read the serial console **after launchd**. A “Translated” entry means that the pipeline compiled. “QuartzCore glass executed” records a change in the set of glass functions used by completed draws. The device reports this after submission and shared-buffer readback. The startup conformance program uses its own controlled images. Its results alone do not verify a system or app screen.

**Limits.** The translator handles specific shader families and resource layouts. Native wallpaper sampling requires the WebGPU ASTC and unaligned compression features on this device. The Core Image path validates three linked AIR programs from this build. A different program is rejected. Shader-emulated color borders support one active mip level and matching minification and magnification filters. Other iOS builds, arbitrary app shaders, concurrent color outputs and some texture operations remain unsupported. A rejection can stop the display. The test guest also reported a ChronoCore breakpoint during startup. The browser has no pixel-for-pixel reference for an iPhone, and no test covers every app. App launches and gestures remain slow. The ordinary Home, Clock and Control Center images and performance measurements below refer to the saved session.

On supporting adapters, `app/check-surface.mjs` uploads 2,967,504 bytes of 4 × 4 ASTC blocks. It checks the original 1170-pixel width and the first and last visible colors, including a partial block at the right edge. The same test reads back both extended-range IOSurface formats, including an odd row width, independent alpha and padding. It checks A8 sampling, the two stages of luminance reduction, and the base and reduced mips produced by three QuartzCore imageblock kernels. The bridge checks AIR identities and interfaces before using the specialized WebGPU reductions. Render targets use half-float intermediates, so precision and rounding during blending can differ from Metal.

### How the virtual device works

1. The Linux VM extracts an open-source arm64e Metal driver, a small Linux relay and an iOS conformance program from a private scratch disk. It installs the driver only in the in-memory overlay. The relay serves the kernel's abstract GPU socket inside the guest. The scratch disk has separate regions for the tools, the mailbox and swap.
2. `app/guest-metal.mjs` and `app/virtual-metal.mjs` implement the Carryseed IGLK request and reply protocol. Each connected client gets an isolated object table and a sparse 256 MiB shared region. The coordinator reads the RGFX v3 submission ring, validates the referenced blocks and writes scheduled, event and completion notifications. The relay stays inside the emulated machine. No native GPU host, remote renderer or server processes commands.
3. `app/metal-commands.mjs` and `app/metal-render.mjs` translate supported buffer and texture transfers, fills, render passes, bindings, viewport, scissor and triangle draws into WebGPU commands. Shared buffer updates are limited to the ranges the commands use. A linear texture uses its guest buffer's pitch and offset. A command buffer can signal an event before waiting for a later value. The device submits the preceding work and publishes the signal after shared writes finish. The relay services other queues and display swaps until it can resume at the wait. Only the final submission advances the completion sequence. Shared event ports let clients import a common timeline. Completion notifications follow the WebGPU submission and guest readback.
4. `app/metal-pipeline.mjs` receives the guest's own library uploads. The Rust Wasm compiler parses the typed function constants, specializes the shader, checks the supported ABI and emits WGSL with guest texture dimensions and real fragment discard. For glass the virtual device binds the submitted vertex stream, textures, material parameters and target. The compiler verifies the counter, back edge and constant trip count for the three- and four-iteration sampling loops. It rejects other cycles. It does not search the final image for glass controls.
5. `app/metal-compute.mjs` binds the MPSImage kernel's source, sampler, destination and 128-byte parameter block. The compiler checks that the only thread index is the global pixel coordinate. The dispatch preserves the guest grid on 8 × 8 WebGPU workgroups. The WebGPU pipeline is cached per writable texture format. R8, RG8, R16Float, RG16Float and BGRA8 destinations use ordered GPU conversion passes to preserve pixels outside the dispatched area.
6. `app/metal-state.mjs` caches pipeline variants for primitive topology, winding, culling and depth/stencil tests. `app/metal-siri.mjs` binds geometry and textures for five SiriUICore shader pairs. The multisample framebuffer read takes a snapshot before a draw. It cannot observe overlapping primitives within that draw.
7. `app/metal-maps.mjs` binds VectorKit attributes and copies only the specialized buffer ranges. `app/metal-visibility.mjs` issues a WebGPU occlusion query per draw and reduces the results to 64-bit Boolean values at the offsets requested by the guest. The reduction supports reset and accumulation across render passes. Sample counting remains unsupported.

The browser snapshots the scissor region for framebuffer reads and reuses the storage within a command buffer. It splits triangles, strips and instances so later primitives see prior draws. Compact non-indexed QuartzCore point and line batches share one backdrop per instance. Overlapping coverage samples in such a batch can differ from Metal. The limit is 512 snapshots per render pass. An auxiliary mask can be cleared, written in its own pass and read by a later draw.

The device serializes submissions. It bounds retained resources at 768 MiB per client and 1 GiB across clients, with a 32 MiB buffer limit. It includes selected MPSImage filters, imageblock mip generation and two luminance reductions. BGR5A1 supports transfers only. The device allocates separate WebGPU objects for live private textures. Automatic heaps can recycle offsets after a resource becomes aliasable. Explicit placements must stay disjoint. It supports mip views, cube and array slice transfers, 3D transfers, selected 3D sampling, single-sample and 4× render targets, and a subset of depth and stencil state. It cannot run arbitrary Metal shaders, aliased heap textures, multiple writable color targets or dual-source blending. Like Carryseed's GPU boot configuration, it uses CPU RenderBox drawing and requests Core Animation render passes for blurs and backdrops. Some resources are copied through guest memory. No real-time performance claim follows from these small checks.

### Local files and privacy

Use prepared images that you are authorized to run. This package contains no firmware, Apple system binaries or guest disk images. The launcher uses Python 3 to serve only the self-contained HTML once, on a random loopback port with cross-origin isolation headers. It exits immediately after serving the page. Isolation lets browser workers share memory. Files selected in Chrome stay inside the browser. The virtual network has no bridge to the Internet.

Double-clicking the HTML directly also works in Chrome, with one CPU core. Use the file picker in two passes and press Shift–Command–G to visit the folders below. A multi-core checkpoint requires the launcher.

| Files | Default folder |
| --- | --- |
| Image and rootfs.img | `/Applications/Carryseed.app/Contents/Resources/vm/` |
| data.img | `~/Library/Application Support/Carryseed/` |

The launcher looks for a private `Tabphone.tps` beside the HTML first. In this workspace it then checks `../work/checkpoints/NativeDisplay.tps` (the original resolution), `../work/checkpoints/Settled.tps` (the earlier compact Home Screen), `../work/checkpoints/Interactive.tps` and finally the original `../work/checkpoints/Tabphone.tps`. The shortcut is called `Tabphone.tps` in each case. You can always add a checkpoint file manually. A checkpoint includes guest RAM and temporary disk writes. It can contain private information. Keep it on your machine, load only trusted checkpoints and avoid sharing logs and screen captures without checking them. The system drive may already contain personal information. Avoid signing in or entering sensitive data.

Checkpoint restore checks the original three names, sizes and modification times. It depends on the same underlying bytes. Reopening Carryseed or updating its images can invalidate a checkpoint. Choose **Remove checkpoint** for a cold boot in that case. Copying a checkpoint elsewhere does not copy the base files. The saved core count, display settings and guest clock resume with the system. An interactive checkpoint uses fewer instructions per tick to advance UI timers sooner. Cold boot attempts a single wake if the display sleeps before the second frame. It leaves later idle locks and manual actions to you.

The TAB3 checkpoint format stores repeated 4 KiB pages once per disk. A hash locates a candidate, then the writer compares all 4,096 bytes. Restored pages share immutable storage until the first write. A test saved 630,061,608 bytes across the two disk overlays and verified all 305,405 original pages after restoring. A separate Chromium session saved a 1,499,837,582-byte checkpoint after two Clock cycles. It restored successfully, though the next Clock launch took 16.315 s and the return took 20.784 s. The earlier TAB2 checkpoint remains available as a fallback. Keep the updated HTML for opening TAB3 saves. Downloads still depend on available browser memory and space.

## Execution

The [iDroid architecture](https://github.com/tiann/iDroid/blob/9fdb11af7312f58b51f97d74412d2724e9c1663b/docs/architecture.md) relies on ARM64 execution, Linux processes, virtual memory, signals and seccomp. [Carryseed](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/docs/vm.md) packages a Linux kernel and a Debian environment for that workload. A modified [Vetro](https://github.com/1vcian/Vetro/tree/4d6d2f3d26e6ef44c8f9abfffaf2cdbaa4931eed) emulates the ARM64 computer inside Web Workers. It interprets instructions and translates frequently used code to Wasm shared among the workers.

After Linux starts, Carryseed's ikernel handles the Darwin system calls of real Apple binaries. System boot launches /sbin/launchd. Tools mode launches /bin/df and /usr/bin/vm_stat. This is a compatibility layer for iOS user space. Apple's XNU kernel and the physical iPhone boot chain are outside this design.

Browser File objects supply 128 KiB slices on demand. The root filesystem is read-only. Changes to the iOS data volume and swap go into separate sparse maps of 4 KiB pages outside the Wasm heap. The old 512 MiB data cap is gone. Tab memory and available download space still limit the session. System mode uses 2,688 MiB of guest RAM and a 3 GiB virtual swap disk. Tools mode uses 1,024 MiB. Allow several additional GiB for generated code, dirty pages, caches and checkpointing. The write counter measures unique data pages, excluding swap.

### Browser graphics

Use the launcher, desktop Chromium with hardware WebGPU, and a multi-core guest. The initial picture travels over [Carryseed’s panel link](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/kernel/hostlink.cpp). **WebGPU · SwapEnd** over the phone means the most recent image came straight from a guest IOSurface. The serial console reports cumulative display and image-operation counts. The two counters cover different work.

| Guest operation | Browser implementation |
| --- | --- |
| IOMobileFramebuffer SwapEnd | After [Carryseed resolves the primary surface](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/kernel/iokit.cpp), Wasm snapshots the rows in their native format. WebGPU uploads BGRA8 or RGhA half-float data with the original stride and executes a full-screen render pass. This skips the emulated conversion, frame hashing and virtual TCP image transfer on successful swaps. |
| vImage premultiplied 8-bit source-over, alpha last | A WGSL compute shader combines foreground and background with the guest’s integer rounding and saturation. Small jobs use a Wasm SIMD implementation with a scalar tail. |
| vImage planar 16-bit float to 32-bit float | A compute shader expands finite half values, preserving signed zero and subnormals. Small jobs use the Wasm conversion. Nonfinite inputs stay with the guest code. |
| QuartzCore color and coverage-mask sampling | WebGPU interpolates four neighboring samples for each pixel. It supports horizontal, affine and edge-clamped spans. The two stages round separately, just as on the guest CPU. Short spans can use Wasm SIMD. |
| vImage planar 32-bit float to 16-bit float | WGSL packs two samples into each output word with round-to-nearest-even. Wasm tracks the inexact flag. Out-of-range values, nonfinite values, nonzero binary32 subnormals, odd counts and unsupported floating-point modes return to the guest. |
| QuartzCore half-float sampling | One WebGPU dispatch reads four packed RGBA neighbors per output, expands their custom 16-bit components, quantizes them to BGRA bytes and performs two separately rounded interpolation steps. Wasm uses a lookup table and SIMD for short spans. |
| QuartzCore premultiplied BGRA8 color transform | WebGPU unpremultiplies the source, applies a color matrix and bias, multiplies RGB by the transformed alpha and packs four clamped bytes. Wasm resolves uncertain pixels with single-precision fused operations. |
| QuartzCore corner distance and normal vectors | Wasm translates a row of up to 512 samples at a time and caches the computed bytes. The guest runs the last pixel of every row. |
| QuartzCore smooth distance-field merge | WebGPU computes a shared table for signed distances and pairs of normal components. Wasm combines the two live input fields and the guest finishes each row. |
| QuartzCore luma blend | WebGPU computes a pair of integer weights for every combination of background brightness and source alpha. Wasm applies the weights to the two live BGRA inputs. |
| QuartzCore color modulation and masked blend | Wasm SIMD processes four 8-bit BGRA pixels at a time, then handles any remaining channels individually. ARM64 executes the final pixel. |
| RenderBox color matrix | WebGPU applies a 4 × 4 matrix and bias to in-place four-channel half-float tiles up to 128 × 128. It rounds after each of four ARM64 fused operations per channel. |

The browser bridge recognizes specific ARM64 code on the tested Carryseed 0.1.5 and iPhone OS 27.2.1 build 24B156. Twenty-three graphics boundaries pass through the interpreter. They cover seven QuartzCore samplers, a corner rasterizer, a distance-field merge, three color compositing operations, a QuartzCore color transform, three vImage operations, one RenderBox transform, two display boundaries and four Core Animation observers. Wasm checks the instruction fingerprints, current privilege, layout, permissions and mapped RAM before it substitutes an operation. Unknown code or unsupported layouts continue in ARM64. The original guest files stay unchanged. These fingerprints identify versions and provide no security guarantee. Use only trusted inputs.

The modulation and mask operations require a supported caller and 8 to 256 pixels. Wasm translates every page in the accelerated part of the row before committing the destination and checks for physical aliases. For modulation, each channel is multiplied by one plus the matching byte in the color. For a masked blend, the two weights are 255 minus the mask alpha and one plus that alpha. Both operations divide by 256 and truncate. The caller needs the result immediately, so the browser uses local SIMD to avoid a WebGPU readback per row. The original loop finishes the last pixel to preserve pointer increments, temporary registers and condition flags. The worker reports both pixel counts on its `[composite]` line.

For the luma blend, a single WebGPU dispatch produces 65,536 pairs of weights. The first weight comes from two separately truncated quadratic steps on the background luma. The second depends on the source alpha and the first weight. Four cores share the resulting 256 KiB table. Wasm supplies the same table if WebGPU is unavailable. The table contains no guest pixels. The worker reports how many pixels used each backend on the `[luma]` line.

The bridge verifies the row loop and its pixel function, their executable and readable mappings, the input and destination spans and the temporary stack word. For supported rows of 8 to 256 pixels, Wasm stages the inputs before writing. It accepts exact in-place input and falls back on other overlaps, unsupported layouts or permission failures. Wasm reproduces the stack word, registers and flags after the last translated call. ARM64 handles the final pixel. Like other translated rows, the group can change interrupt timing and when other cores observe intermediate writes.

The merge uses a single WebGPU dispatch to cover all 65,536 signed depths and all 256 × 256 combinations of one component of the two normals. The 1 MiB table contains scaled distances, half-precision products and differences, and packed endpoint values. Four workers share this table for the lifetime of the VM. Wasm builds it locally if the GPU is unavailable. The table contains no guest pixels. The display counts the dispatch separately from image pixels. The worker log reports how many pixels actually used the table and which backend populated it. The final per-pixel interpolation still runs in Wasm.

The translation accepts in-place rows of 8 to 256 samples from the verified caller with a width parameter of 12. It checks the code, live constants, FP mode, cumulative exception flags, stack scratch bytes, and source and destination mappings including physical overlap. It stages the result before writing the row and tracks half-precision division overflow. The last sample executes in the original loop to update registers, stack bytes and condition flags. The browser never waits for a new GPU readback per row.

The corner rasterizer replaces the inner loop of one unrotated QuartzCore shape. The bridge checks the instruction bytes, stack frame, constants, register layout, FP mode, cumulative flags and writable memory. It computes a signed distance and two normal components per pixel. It keeps ARM rounding between operations, including the two reciprocal square root refinements. Unsupported values, changes to the normal transform, and rows that could introduce a new floating-point exception stay on ARM64. The last iteration still executes in the guest, preserving the temporary stack bytes, final register values and return.

Each core has up to 4,096 cached spans. A hash selects a slot. The origin, geometry, sample increment and length must all match before reusing bytes. The cache holds only results from the Wasm calculation. The worker reports both total translated pixels and the subset reused on its `[corners]` line. The eight existing WebGPU compute paths continue to handle larger image jobs. This short-row calculation uses Wasm so the guest can read the row immediately without waiting for a GPU readback.

The half-float sampler reads the actual texture pointer, pitch and transform after the guest sets up its loop. It verifies the loop, both conversion helpers and their shift constants. The conversion repeats mantissa bits when forming a 32-bit component. The integer shader reproduces the single rounding exception at `0x3aaa`. Nonfinite samples stay on ARM64. The final pixel runs in the guest so it performs the normal register updates and returns through its own epilogue.

The BGRA8 transform uses 21 fractional bits on WebGPU. The bridge accepts finite coefficients of magnitude at most two and requires the sum of absolute coefficients, including the bias, to be at most four for each output. Near a rounding boundary, or for non-premultiplied input, the shader asks Wasm to resolve the pixel. A 4,096-entry per-core cache checks the input color and resets on a matrix change. The last nontransparent pixel and trailing transparent pixels stay on ARM64. Both new operations require the expected caller, memory layout, floating-point mode and cumulative flags.

The RenderBox worker passes the tile number, job dimensions, image descriptor and matrix. Wasm checks the calling site and verifies the entire routine. It validates each row of the tile for reading and writing before submission. The shader uses integer significands and round-to-nearest-even so a GPU cannot round an intermediate product early. Its status words carry inexact and underflow flags. If any intermediate overflows, the worker discards the entire result and continues in the original guest code. The same fallback handles nonfinite inputs, unsupported FPCR modes, unavailable GPU execution and inaccessible memory. A successful operation changes only the tile's active pixels and reproduces the worker's exit registers and flags.

The Wasm graphics path validates each destination span and brings any deferred RAM pages into memory without copying the old destination into a throwaway buffer. Write permission, watched code, snapshot traps and overlap checks still apply. When a job needs destination colors for blending, it still reads them as an input. Every translated routine and the vImage packing table are reread through guest mappings. The first call checks the expected fingerprint. Subsequent calls compare every byte with the verified sequence kept privately on that CPU. Failure falls back to normal ARM64 execution.

For horizontal and edge-clamped sampling the worker reads contiguous spans. When the transform changes source rows, it keeps two small windows of up to eight pixels each. The windows are discarded after the draw.

For image operations, the guest can read the destination immediately. Every GPU call therefore needs a readback. Each CPU worker has a separate bounded shared buffer. The browser uploads packed input and writes the completed GPU result back to that buffer. Wasm commits only the active bytes of each row. For vImage and QuartzCore sampling, workers use the measured round trip and an estimated CPU cost of 8 ns per pixel to choose a size threshold per operation. They periodically measure it again using an eligible call. For BGRA8 transforms, each worker samples an eligible span of at least 128 pixels and waits 256 to 4,096 calls between submissions depending on observed latency. A timeout retires that worker’s GPU channel and leaves the input available to Wasm. Thousands of narrow tiles can run faster locally than waiting for thousands of GPU completions.

Each core keeps a bounded cache of GPU results for small, repetitive jobs. The cache uses a short signature to select one of 256 slots per operation. It compares all source bytes and interpolation weights before copying any result. It also checks the destination again. Reusing an output requires no GPU readback. The console reports completed WebGPU jobs, Wasm jobs and cached draws separately. The cache stays in worker memory for this session and is excluded from saved checkpoints.

For display, Wasm keeps the newest complete swap. The browser retains one texture for redraw and uses four filtered taps when downscaling. Output alpha is opaque. If the device is lost, the page redraws the last image via Canvas 2D and reconnects the ordinary panel. Single-core sessions use the panel for images. GPU presentation can still be active there.

This is a small, version-specific graphics translator. In standard mode the prepared guest uses a software compositor and exposes no Metal device. This build cannot translate general Metal command buffers, arbitrary shaders or complete Core Animation layer trees. SwiftUI, app lifecycle, layout, most drawing and the Linux guest still execute on the emulated CPU.

The bridge is in `Vetro/crates/vetro-machine/src/panel.rs` and `blend.rs`. The worker transport is in `Vetro/web/node/blend.mjs` and `app/swap.mjs`. The WGSL and GPU objects live in `app/blend.mjs`, `app/color.mjs`, `app/tint.mjs`, `app/half-span.mjs`, `app/merge.mjs`, `app/luma.mjs` and `app/display.mjs`.

### Core Animation presentation

In a multi-core WebGPU session the display header can switch from **SwapEnd** to **Layers** during a transition. The Wasm emulator observes a small subset of QuartzCore on the prepared iPhone build. It checks instruction signatures and reads the guest’s position, bounds, corner radius, opacity and uniform scale, together with the available velocity samples. These calls still execute normally. A bounded mailbox carries typed values to the coordinator. The worker matches modifiers, their owning layers and the background within one address space. The matcher can carry a set of bindings updated within 350 ms across one swap boundary. Another swap without fresh motion or a second of inactivity expires those bindings. The worker sends normalized geometry and velocities to the page. A tap or swipe alone cannot start the compositor.

When the matching icon and mask receive the same square model, a distinct centered background in the same process can confirm the launch before presentation modifiers attach. On a return gesture, the worker looks for a pair of window planes moving together. If those same planes receive the same square destination, the renderer can start the release toward that icon. It requires fresh guest geometry for each gesture.

The WebGPU pass moves the outgoing surface while waiting for the next iOS frame. It uses a damped spring for early model or drag samples and bounded cubic interpolation for subsequent values. Position, window size, clipping, opacity, background and radius each track their own interval and velocity. Mask packets arriving between two scale updates leave the timing of the scale interpolation intact. A spring settles over at most 1.18 seconds, with about half the distance covered in the first 200 ms. New geometry can retarget it immediately. Guest frames are never held until a spring finishes. On an app launch it can shrink and dim Home. When returning it can follow the app window’s center, clip and scale. The pass uses the current display texture only. It applies the guest's animated corner radius when it observes a write on the window or on a plane in the same process with matching position, bounds and scale. The shader approximates the mask with a rounded rectangle. Without a matching value it estimates the radius from the scale. When the guest has already exposed some background around the app, WebGPU moves that area separately using the observed background scale. A second pass filters the two edges of the current swap once into a 2 × 640 half-float texture. It fills the area obscured by the app from those colors. The compositor refreshes those colors on a new surface and discards the texture on cancellation. Cropping and the edge of the mask can still be approximate. Incoming app pixels and obscured wallpaper require a guest swap. An unrelated swap, a pause, display sleep, device loss or session end cancels interpolation. Reduced motion skips the extra presentation.

For up to a second after a direct swap, the Wasm coordinator can skip a redundant transfer after checking the complete pixel layout and every byte of the image. An intermediate surface may also arrive while a registered window is shrinking. The renderer compares samples inside the proposed window against the previous surface before recycling its buffer. A match lets the WebGPU pass use the new texture at the current animation position on the next scheduled frame. Before release, one intermediate swap can use the pose of two matching window planes reported less than a second ago. The first matching pair of release endpoints permits a fresh swap even if an earlier swap interrupted the drag. At most two updates can span a release, each requiring recent motion. A late removal of the window scale after an intermediate swap clears the early model so it cannot restart the drag. After a release proposal, late modifiers may update only a layer that survived the pixel comparison. Once the release proposals expire, the next swap retires the bindings. The renderer submits the texture upload when the swap arrives. It draws the new surface on the next scheduled layer frame or immediately if no frame is scheduled. A moving track that receives a new destination retains up to one 60 Hz frame of elapsed time since the last draw. This test is heuristic. An unexpected layout or weak match immediately shows the new image without interpolation.

The guest still performs the remaining software compositing work. Unsupported motion stays on the regular display path. The page can redraw between swaps but cannot make an app accept input earlier. The extra draws are excluded from the launch and return timings and from the iOS frame count. Only the guest can complete the transition.

The observer, matcher and WebGPU pass are in `Vetro/crates/vetro-machine/src/panel_motion.rs`, `app/motion.mjs` and `app/layers.mjs`.

### ARM64 and input performance

The ARM64 JIT translates PC-relative SIMD loads of 32, 64 and 128 bits. The instruction address is known at compile time. The data still comes from the current guest mapping on every execution. A short load clears unused bits, and a fault in either part of a 128-bit load leaves the register unchanged.

Multicore Experimental Metal starts the guest graphics check at the interactive clock rate and keeps the workers running. Other system boots use a slower virtual clock while services start. At the first user input those sessions stop the cores, switch to the interactive rate, restart the workers and deliver queued events in order. The guest process priority scan stops once the display services have been prioritized, or after 36 passes. These startup changes apply to new boots. Resuming an earlier checkpoint also restores any background processes that were already running when it was saved.

In parallel sessions each core reports its completed instruction count when its execution slice ends. The UI samples their sum about twice per second. It excludes the virtual time allocated to sleeping cores and idle jumps. It also excludes work removed by graphics translation. Earlier parallel builds inferred instructions from a virtual clock that advanced faster when other cores slept. Their instruction counts and MIPS can overstate CPU work. Wall-clock launch times and GPU timings are independent of these counters.

Tabphone opts the browser system into a Carryseed 0.1.5 compatibility path for the ARM64 PACGA instruction. On this build the guest normally delivers SIGILL, runs its software implementation and returns from the signal. After the ordinary interrupt and instruction-fetch checks, Wasm can compute the same SipHash-2-4 result directly. It verifies the executable handler and reads the enabled flag and per-guest state through the current user mapping on every operation. No key is cached or sent to JavaScript. Other handlers, non-matching code, privileged instructions, unreadable state and unrecognized addresses retain normal exception handling. The accelerated path counts one instruction. It does not reproduce time spent in Linux's signal machinery.

Each emulated core caches up to 256 decoded SIMD operations with their register usage. Lookup checks the entire 32-bit instruction. Guest register values and rounding state are read fresh on every call. The scalar FP16 path accelerates fused multiply-add, division by a nonzero finite operand and selected signed and unsigned conversions. All results retain the guest's cumulative exception flags.

The JIT's SIMD helper handles selected finite half-precision arithmetic, conversions, reciprocal and inverse square root refinement steps, and extrema in default floating-point mode. The fused multiply-add path checks that the intermediate sum preserves every bit and falls back to the ARM64 interpreter when it cannot guarantee correct rounding. It touches just the operand lanes and writes the destination only after every lane passes validation. A double-precision intermediate can exactly represent the product of two finite halves and the subtraction from 2 or 3 in the refinement step. Explicit rounding restores half precision and accumulates the ARM exception flags. Exceptional multiply and refinement lanes use the ARM reference routines. Other unsupported operations retain the interpreter path. The default-mode reciprocal square root estimate uses the same integer table for 16- and 32-bit lanes. Repeated pairs of half-precision inputs can share their result and cumulative flags within an instruction, except when the operation also reads an accumulator.

The JIT distinguishes lower-address jump targets by address space identifier (ASID) as well as table base. With 4 KiB granules, ASIDE1 and ASIDE1IS retire the matching lower contexts. The other processes keep their lower jump targets. The kernel can select the ASID from either table register and use eight or sixteen bits. The JIT still retires all shared upper contexts and flushes data translations on either operation. A missing invalidation record or a full flush retires all contexts.

The generated Wasm handles signed and unsigned shifts of 32-bit SIMD lanes and selected half-precision moves, sign operations and conditional selects directly. The jump cache combines the full program counter and address space using a 64-bit multiplication. The high bits of the product select a pair of entries. This spreads out targets with regularly spaced addresses. Full tags still determine a hit. Each core computes the address of the active software TLB bank once at binding time so translated loads and stores share the calculation.

When a register is used in just one basic block of a compiled region, the JIT can put its loads and stores inside that block. Other paths skip those accesses entirely. Two blocks can each access the register at the point of use if at least one writes it and only two accesses remain after eliminating redundant stores. A loop or a register used more widely keeps the existing allocation. When a later instruction always overwrites an earlier result and nothing can exit between them, the JIT skips the intermediate store. It still commits the result before a possible fault or a write to watched code. It also tracks which fields of the deferred ARM64 condition flags can change and omits stores for fields that remain valid.

When EQ or NE needs the zero flag across blocks, generated Wasm tests the previous arithmetic or logical result directly if it is still available. Otherwise it reads the bit in the packed flags. Later instructions can still read carry or overflow. A region can skip loading the original arithmetic operands when it neither needs them to calculate incoming flags nor writes new operands. Chained regions with SIMD now check whether the vector bank is live before calling the runtime to load it.

Linked system JIT regions pass X0, X1, the link register X30, the stack pointer SP, the instruction count and the next block index as Wasm tail-call arguments. Exits write back the architectural state. Two banks in the kernel translation cache remember separate upper page-table roots. Two banks for user translations retain the most recent lower table roots. A temporary copy in another process can leave the first process’s cached pages intact. Each bank holds 1,024 entries per access table. The total storage is unchanged. An index groups data translations by virtual range so a partial invalidation can visit just the affected bucket and compare full range tags. The cold interpreter caches decoded words and still fetches and checks the instruction on every step.

When the kernel unmasks interrupts, the parallel dispatcher can keep the live register file if the interrupt line is known to be low, no system error or machine request is pending and there is room before the timer deadline. The deadline check includes deferred steps and the maximum remaining budget. The normal device check handles uncertain cases.

The JIT probes both cached translations of a page slot inline for aligned user-space scalar, pair and 128-bit transfers. In kernel code it uses both inline probes for reads aligned to at least eight bytes, 128-bit transfers and grouped transfers. Other kernel operations retain the smaller first-way check. Neither probe changes the mapping or invalidation records. Misses, unaligned addresses and pairs crossing a page boundary retain the checked fallback.

The JIT groups four trips through a loop that fills memory with the same 128-bit vector. It requires a budget of 20 instructions, a counter greater than 256 and a writable page covering the entire group. Wasm reuses both halves of the vector and writes the same 64-bit values in order. Smaller budgets and page boundaries retain the original instruction path.

The JIT recognizes a horizontal nearest-neighbor sampling loop by the decoded operations and their register dependencies. When the source step is one pixel, Wasm can group eight samples. Each group checks the budget for 56 ARM64 instructions, the signed coordinate range and the read and write translations. The original 32-bit loads and stores remain in order even when the addresses overlap. The last subtraction sets the flags at the loop boundary. The original body handles partial budgets, page edges, other steps, cache misses and faults. This path is local to the Wasm engine and needs no GPU readback.

The ARM64 JIT can share a page lookup across successive integer and SIMD transfers of different widths. It tracks pre-indexed and post-indexed changes to a common base, including aligned stack saves and restores. The fast path checks both entries of the selected cache slot as needed. It verifies the entire address range, permissions and alignment before issuing the original transfers in order. It updates the base once. A page crossing, write watch or cache miss uses the individual instructions so faults preserve prior writes, the current base and the correct instruction address. A load into its own integer base ends the group.

Cold register arithmetic and branches run before the interpreter prepares a data bus or copies the translation registers. The processor still checks instruction fetches, interrupts, alignment and execution state. A taken system branch applies the top byte rule to its target. A branch that falls through preserves the tag.

The isolated page signals a pending pointer or key event in shared memory. The emulator worker checks that signal between short execution runs. It sends the first packet immediately when the panel is ready. The four-core browser limits a normal panel run to 1.4 million shared steps. Continued touches use smaller runs of 240,000 steps, with packet spacing in guest time to preserve the shape of the stroke. The panel assembler copies each received slice from Wasm into its final frame buffer. Guest CPU time still governs when a new frame arrives.

The parallel JIT translates common scalar ARM64 atomic operations to Wasm atomics for aligned, permission-checked RAM. Other accesses fall back to the CPU interpreter. The JIT calculates the page slot and tag once per operation. An LSE instruction looks for a read translation in either cache entry and independently selects a writable entry. A store-exclusive checks the write entries after the monitor matches. A miss still targets the primary entry, where the JIT can populate both the read and write translations for atomic operations on ordinary shared RAM. It checks access rights, alignment, physical page identity and whether writes have to be tracked. The probe never writes guest data. The actual load and update remain a single Wasm atomic operation. The interpreter retains device, watched-page and fault handling.

The JIT translates privileged reads and writes of the VBAR_EL1, FAR_EL1 and ESR_EL1 exception registers in place. It transfers scalar registers directly to the aligned Wasm register area and defers the vector bank until the first SIMD instruction. A range index restricts code cache scans on translation invalidations. The multi-core JIT divides a 288 MiB code budget among the cores. The browser also needs memory for compiled code and guest data.

The ARM64 JIT emits direct forward branches and a local Wasm loop for a block that jumps back to its own start, even inside a larger region. When both outcomes of a conditional branch stay in the region and the next instruction is the next block, they share one instruction-count update. Every block still checks the instruction limit on entry. Other backward branches use the dispatch table.

Instruction lookup uses the page table selected by the program counter. Changing the lower table for a user copy can leave upper kernel jump targets valid. The generated Wasm can handle aligned ARM64 LDTR and STTR hits after the first permission check binds the user translations. Page faults, tracked writes, device access and changes of address space retain their checks.

Each core remembers more cold addresses and can skip a repeated compilation lookup for an instruction the interpreter must handle. While waiting for compilation, consecutive ordinary instructions on one page can reuse a checked fetch translation. The worker still reads every instruction from current guest RAM and checks for interrupts. The instruction budgets, virtual time settings, number of cores and WebGPU paths are unchanged.

The threaded browser build uses a 131,072-entry jump cache per core. An index tracks only nonempty groups of branch targets. When an ARM64 TLBI invalidates one address, the MMU checks its direct page slot plus any larger block mappings. With 4 KiB granules, the JIT records the original mapping size when it fills either way of its data cache. Invalidating a page removes all cached slices of any block mapping it overlaps. Other pages can stay resident. Jump targets still use a conservative 1 GiB range. The single-page case needs no list allocation. Cores reuse their request queues, acknowledge invalidations after applying them and signal the sleep lock only when a worker might be waiting.

Before entering compiled code, a core checks an atomic flag for writes to executable pages. It takes the queue lock only when there is work. A branch still below the compilation threshold can return directly to the interpreter on an exact cache hit. The JIT refreshes the memory mapping before it can run any translated region. In the generated Wasm, a register that is unconditionally overwritten before any read or possible exit can skip its initial load. Paths that leave the condition flags unchanged preserve the old flags, including on early exits.

The JIT recognizes two successive Newton refinements of a four-lane FP16 reciprocal square root inside one basic block. The six operations still count as six guest instructions. A per-worker table indexed by all 16 input bits stores the intermediate and final results and exception flags using the ARM reference routines. The helper verifies the incoming estimate in every lane before writing either destination. Nondefault FPCR, profiling or a mismatch takes the original six instruction paths.

QuartzCore uses reciprocal square root estimates when drawing masks. The emulator precomputes the 384 possible significand estimates with the same integer algorithm as the ARM64 interpreter. The SIMD helper reads just the input vector and stages the destination before updating the cumulative floating-point flags.

When the cores stop, each worker collects the guest instruction addresses and translation flags of its compiled regions before releasing the JIT. The main worker merges those lists with its own, sorts and removes duplicates. At the next parallel start, the workers receive both restored hints and the starts learned since restore. A checkpoint keeps the starts learned in this session. A restored hint that was never compiled can then fall out. Both the secondary workers' shared hint list and the checkpoint sample across sorted addresses if the list exceeds 131,072 entries. This keeps high addresses, including kernel code, represented.

On the first visit to a hinted region the JIT checks the current mapping and translates from the current guest memory. A checkpoint carries no compiled Wasm or worker-specific module handles. The save format has not changed. Old checkpoints can be opened as before. To capture new hints, use your usual apps, return Home and save a new checkpoint.

The display service uses guest-local port 27042. The page sends touch and hardware key packets over this virtual link even when direct display swaps are active. The orange startup graphic is a waiting indicator. No screen recordings or iOS screenshots are embedded. Saving temporarily stops parallel execution and reconnects the panel.

## Measurements and limitations

### Liquid Glass

**Liquid Glass** uses material requests from iOS to prepare browser-rendered glass before Carryseed draws its solid substitute. Use the launcher with a multi-core guest and hardware WebGPU. The switch appears beside the session controls and defaults to on unless the browser requests reduced transparency or forced colors. Turning it off restores the original display.

To see the effect, drag from the top-right edge of the phone past the middle. Allow time for Control Center to open. Try it over both the Home Screen and World Clock. The same 12 controls pick up the colors underneath them. The browser can reuse the early blur where the screen still matches, even when iOS updates a widget elsewhere.

**The new path translates four original QuartzCore background functions.** When glass is enabled, a browser worker reads the framework's Metal library from the attached data disk and translates compatible AIR fragment programs to WGSL in Wasm. WebGPU compiles them once per session. Hover over the Liquid Glass switch to check whether the last frame used a translated pipeline. The HTML and source archive contain no Apple shader libraries or generated shader programs.

**Coverage is partial.** Carryseed's software renderer does not submit Metal command buffers. The browser chooses a function from the detected control shape, supplies an estimated distance field and material parameters, and samples a single filtered backdrop level. The blur, lighting, tint and foreground preservation still use Tabphone's own code. Missing libraries, unsupported functions and devices without WebGPU retain the existing fallback paths. This does not reproduce the entire Apple rendering pipeline.

The restored dock and Search were already solid when the session began. Clock's offscreen tab bar still needed a nearby-color estimate. Some shapes can be missed or misidentified. Unrecognized controls and Canvas keep their original pixels. Gestures and launches can still take seconds.

I tested the native 1170 × 2532 display in four-core Chromium. The dock, Home Screen Search, World Clock bar and selected tab used translated programs. Control Center drew 12 tiles. On the Settings page, iOS emitted glass and backdrop requests, but its floating Search control had no recognized mask and still overlapped the list. These checks cover rendering correctness. They do not measure gesture latency.

A separate WebGPU test translated the library on the same disk. It verified all four pipelines, matching BGRA and RGBA output, color changes on a split background, white levels and preservation of icon and text pixels. Clearing the Metal face color matrix changed a white sample from RGB (250, 253, 255) to (72, 75, 77). The test also checked the fallback for an invalid disk and invalid shader.

#### Implementation and verification

The six observer sites are specific to Carryseed's [24B156 software paths](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/tools/fwprep/cache.go). The browser does not run Carryseed's Android GPU host. All guest execution and rendering stay in the tab.

1. The threaded ARM64 JIT yields at the software decisions. `vetro-machine/src/material.rs` checks the instruction window and continuation, plus the backdrop result or glass witness where applicable. It sends a four-byte command over the existing per-core graphics queue. Commands are coalesced by kind until the next display swap. The queue acknowledges submission without a GPU readback. A disabled effect, an unrecognized build or a timeout leaves guest execution intact.
2. `app/material-pass.mjs` generates reusable optical profiles with refraction, reflection and edge lighting. When a suitable visible underlay exists, WebGPU reduces that texture, applies horizontal and vertical Gaussian filtering and prepares the material before the software replacement. The original guest operation still runs. The profiles are shared by material family. They do not establish the identity of a particular CALayer.
3. `blend.rs` samples both operands of a qualified QuartzCore source-over draw before dispatch. `backdrop.rs` prefers the row nearest the center of each 8 × 8 cell and discards batches above 131,072 samples. `panel.rs` verifies destination pages and the final BGRA fill on the submitted IOSurface. Ambiguous pages, padding, overwritten fills and unsupported formats are excluded. The optional grid follows the original image payload with bit 8 set on the swap command. No guest addresses cross into the display.
4. `app/materials.mjs` locates rounded controls in the resolved frame. The browser checks the screen before using a prepared app backdrop. The exposed samples must agree and every plate must have fresh matching evidence underneath. A candidate expires after six seconds or four swaps. Offscreen layers and app transitions can fail these checks. Control Center separately verifies the dimmed underlay, with a 30-second limit on the opening capture. A gesture can supply a reduced grid when only flattened panel frames are available.
5. `app/glass.mjs` skips the later blur passes on a full match. On local changes, a region mask excludes changed areas and their neighbors from the prepared blur. The shader fills those areas from current draw samples and visible pixels. The foreground mask, refraction and highlights are applied on the display before layer animation. Screen changes, visibility loss, power events, disabling glass and closing the session invalidate pending captures. No WebGPU textures or sampled color grids are serialized into checkpoints.

#### Metal translation

The independent compiler in `metal-bridge` uses the [metal2vulkan-air decoder](https://github.com/steelbrain/metal2vulkan/tree/ea3ae5c095719234b213ec521b67e16b5dffc6d5/crates/metal2vulkan-air) pinned in Cargo.lock. See `metal-bridge/NOTICE.md` and the adjacent license files. The first build needs Cargo access to that revision. The delivered page has no runtime package downloads.

1. `app/quartz-library.mjs` walks ext4 extents for `/root/System/Library/Frameworks/QuartzCore.framework/default.metallib` on the selected base disk. It reads a fixed path and rejects links, holes, malformed entries and files above 32 MiB. Only use trusted inputs. The compiler runs in an isolated worker with a 15 second time limit. Its Wasm instance has no imported memory or host functions.
2. `metal-bridge/src/lib.rs` validates the stage, argument names, types, slots and buffer sizes. It lowers a bounded acyclic subset of the specialized typed AIR graph to WGSL. It handles branches and phi joins, vector operations, comparisons, constant-buffer loads, half rounding, sampling, texture dimensions, a checked distance derivative and selected math intrinsics. No guest code or symbol names are interpolated as WGSL. Unknown operations reject that variant.
3. `app/metal.mjs` binds a filtered backdrop and analytical signed distance field. The WebGPU uniform block packs Metal buffers 1, 9 and 6 at byte offsets 0, 320 and 352. The shader adapter hoists the derivative before the ink test. A discarded sample leaves Tabphone's ordinary background in place. Half values use f32 with explicit half rounding. Sampling, color management and numeric behavior may differ from a Metal device.
4. `app/glass.mjs` selects `glass_background_r_lpf` for bars and platters, `glass_background_minimal_lpf` for Home Search, `glass_background_cr_lpf` for Control Center modules and `glass_background_c_lpf` for selections. This is Tabphone's mapping. The guest supplies no original pipeline choice or bound textures. Missing variants use another compatible background. If all fail, the WebGPU approximation stays active. Stop and device loss release the resources.

The canvas exposes these diagnostics for local tests.

| Attribute | Meaning |
| --- | --- |
| `data-material-requests` | Number of coalesced material events received |
| `data-material-kinds` | Observed types, with bits 1 for CoreMaterial, 2 for view glass, 4 for tab selection, 8 for module treatment and 16 for the overlay |
| `data-prepared` | Number of early background filters submitted |
| `data-early-backdrop` | 1 when the current surface uses a prepared background |
| `data-mixed-backdrop` | 1 when the early background and newer draw samples are combined |
| `data-material-shapes` | Shapes using a command-generated optical profile |
| `data-glass` | Total recognized shapes |
| `data-metal-state` | loading, ready or fallback |
| `data-metal` | Shapes submitted with a translated fragment program in the latest redraw |
| `data-metal-variants` | Bit mask of submitted programs, 1 for r, 2 for minimal, 4 for cr and 8 for c |
| `data-backdrop` and `data-captured` | Usable grid cells and the subset delivered by the current swap |

### Display tests

The earlier compact option requested 640 × 1384 pixels at 2×, giving the guest 320 × 692 logical points. Some icons and controls kept their larger sizes. Scaling that whole frame in the browser also scales the existing overlap. The new default leaves the panel choice to the device. It uses 1170 × 2532 pixels at 3× on the tested iPhone, giving iOS 390 × 844 points. The browser now fits the inner screen to the guest aspect ratio with the bezel outside it. Pointer coordinates follow the same image.

In separate four-core Chromium boots from the three local files, the native and reduced displays both reached Home. The optional 780 × 1688 mode asks for the same point dimensions at 2×. The Lock Screen clock and controls still appeared oversized and dock spacing was tight at that scale. Use the original resolution for this image.

At the original resolution a horizontal pointer swipe reached the page with Weather, Stocks, Find My and Home at the top. No adjacent page intruded at the right edge, the labels fit and all four dock icons were separate. Clock showed the heading, two city names, the times and the selected World Clock tab. The remaining tab icons were missing and the Weather widget showed Unavailable.

Before the glass effect was added, a fresh Chromium session restored a private checkpoint saved after opening Clock and returning Home. With four browser Wasm workers and WebGPU, one Clock reopen took 8.742 seconds from input to a matching image. The swipe back to Home took 8.426 seconds. The median time from worker post to GPU completion was 3.04 ms over 51 direct swaps. These figures are a single functional test. They do not establish an average or a controlled speed comparison. A separate restore verified Canvas recovery after simulated WebGPU device loss, pause and resume, one loopback page request and unchanged file modification times. An older 640 × 1384 checkpoint passed the same compatibility check.

### Current interaction tests

The target is a first matching visible layer change within 250 ms, Clock in under two seconds and Home in under one second. Every animation needs at least 60 frames per second with no interval over 25 ms between changed frames. The target remains open.

#### Earlier compact display

The last six round trips before the display change ran on the 640 × 1384 checkpoint, in two fresh Chromium sessions with four Wasm workers and hardware WebGPU. These timings include the latest ARM64 translation work. The JIT indexes aligned instructions within one page during region discovery. The index lasts for one discovery, and the next translation must read and validate guest memory again. Both builds used the older display layout.

| Median from input | Previous JIT | With page index |
| --- | ---: | ---: |
| Clock reopen | 4.301 s | 4.151 s |
| Return Home | 3.212 s | 3.081 s |
| First opening motion | 1,551 ms | 1,456 ms |
| First closing motion | 1,109 ms | 1,158 ms |

Each build ran six round trips, in the order previous, indexed, indexed, previous, with three trips per session. The closing response was slower with the index in this sample. Ten of twelve indexed animations met the frame requirements during motion, but all twelve actions missed the response requirement. A separate three-cycle pointer test returned to Home each time. The old checkpoint still works, including the overlapping icons produced by the narrow guest layout.

### Checkpoint training on four cores

Workers used to discard any hot region starts that only they had compiled. In a separate instrumented session from the settled checkpoint, one save after three Clock round trips recorded 52,970 distinct region starts on the main core. The other three workers contributed 38,691 additional starts, bringing the total to 91,661. The 131,072-record limit excluded none of these. These counts describe the code still known to each JIT at shutdown. They exclude locations that were only present in the input checkpoint and were never compiled.

To isolate the effect of those records, a test harness constructed two local Files from the same saved Home Screen. Only the length field in the header and the trailing JIT hints differed. The guest RAM and both disk overlays were identical. Four fresh Chromium sessions used the same previous release of the emulator in the order main, all, all, main. Each ran three round trips with WebGPU enabled. The training session and the traces below are excluded from elapsed times.

| Sample | Clock | Home | Opening response | Closing response | Clock instructions | Home instructions | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main core, all six | 5.489 s | 3.405 s | 1838 ms | 1234 ms | 2,172 M | 1,176 M | 9 of 12 |
| Main core, first after each restore | 7.398 s | 3.604 s | 2747 ms | 1326 ms | 1,934 M | 1,149 M | 3 of 4 |
| Main core, four later trips | 5.214 s | 3.308 s | 1737 ms | 1203 ms | 2,222 M | 1,241 M | 6 of 8 |
| All cores, all six | 5.174 s | 3.434 s | 1677 ms | 1210 ms | 1,936 M | 1,252 M | 10 of 12 |
| All cores, first after each restore | 7.220 s | 4.142 s | 2928 ms | 1267 ms | 1,652 M | 1,464 M | 4 of 4 |
| All cores, four later trips | 4.545 s | 3.183 s | 1637 ms | 1176 ms | 2,092 M | 1,210 M | 6 of 8 |

The times are medians. The two instruction columns estimate work in millions from periodic samples across all cores. They vary with background activity and the position of the last sample. The frame counts require at least 60 FPS and gaps no greater than 25 ms, calculated before rounding. They cover the animation interval only. No interaction in this comparison met all three response, completion and frame requirements.

The all-core list lowered the sample median for reopening Clock by 315 ms. Home took 29 ms longer. In the first trip after each restore, opening motion began 181 ms later with all-core hints. These small samples do not establish a consistent latency gain. The build keeps all-core collection because it preserves regions that were otherwise lost whenever guest work moved between CPUs. The original, unchanged settled checkpoint remains the default.

### Where SpringBoard leaves the JIT

Two diagnostic builds followed the period between SpringBoard's first observed event dispatch and the first window geometry that matched the transition. Each ran three round trips with four cores. The first counted runs that executed at least one translated instruction. The table shows medians per action. A run can contain many linked regions.

| SpringBoard work before motion | Opening Clock | Returning Home |
| --- | ---: | ---: |
| Compiled ARM64 instructions | 159,909,564 | 144,645,356 |
| Interpreter instructions | 3,514,815 | 2,416,568 |
| Runs of translated code | 506,893 | 334,994 |
| Runs shorter than 32 instructions | 269,530 | 174,394 |
| Runs ending at an uncompiled target | 456,077 | 304,079 |

The second build classified cold dispatcher misses by the branch that preceded each lookup. Returns accounted for a median 81.2% on opening and 82.9% on closing. These are counts of transfers. The time spent executing the code between transfers may be much larger than the time spent on the transfers themselves. The two builds observed different runs, so the counts need not match.

Two experiments each ran six round trips without the diagnostic counters. Reusing the fetch translation across compatible cold branches gave medians of 4.012 seconds to reopen Clock and 3.163 seconds to return Home. Following the address after a call while discovering a user-mode region gave 4.751 and 3.369 seconds. Neither change produced a consistent improvement. Both are excluded from the build.

The same run counters were then tested with the two sets of hints from the controlled comparison. Each row gives the median of three event-to-geometry intervals in one diagnostic browser session per hint set. Counts are normalized to the SpringBoard instructions in each interval. These sessions overlapped compilation and tests, so their times are excluded. The main-core trace also missed the older ten-second opening threshold.

| Saved hints | Exits to cold code per million instructions opening | Same count closing | Interpreter share opening | Interpreter share closing |
| --- | ---: | ---: | ---: | ---: |
| Main worker | 3,630 | 2,459 | 2.65% | 1.76% |
| All workers | 3,263 | 1,621 | 2.22% | 1.22% |

These traces show fewer exits on the median action with all-core hints. On the third Clock reopening the main-only count was slightly lower, at 2,099 against 2,219. A hint changes the point at which the JIT compiles a region. It can add compilation work to the first visit even when it saves interpreter work on later visits.

### How much time the cold path takes

A separate instrumented build sampled about one in sixteen SpringBoard user-mode calls to the JIT. From the first observed event dispatch to matching motion it measured the call and the interval until the next JIT entry on that core within the same execution slice. For a call ending at an uncompiled target, that interval includes interpreter work, interrupt and timer checks, and preparation for the next entry. A zero-step lookup that returned the same outcome is also included. The time inside a call that ran translated code is excluded from the cold estimate, including any cost of leaving that code.

| Median of three actions | Opening Clock | Returning Home |
| --- | ---: | ---: |
| Sampled JIT calls across the workers | 59,242 | 31,701 |
| Instructions between a translated run ending at a cold target and the next JIT entry | 4.5 | 4.6 |
| Estimated cold work across workers | 282 ms | 167 ms |
| Cold share of sampled JIT calls and intervening work, by time | 19.6% | 17.7% |

The diagnostic used each worker's browser clock. It subtracted the mean time for back-to-back clock reads and capped individual durations at 100 microseconds to limit the effect of long pauses. For each of three groups it multiplied mean sampled durations by observed call counts. The groups were translated runs ending at a cold target, zero-step lookups ending at a cold target, and all other outcomes. More than 98% of sampled cold calls had a following entry in the same slice. Clock granularity, probes, compilation, scheduling and missing samples all affect the estimate. The workers overlap and their times cannot be subtracted from the interaction's wall time.

The estimated fraction was 19–24% opening and 15–20% closing. Reducing the cost of short interpreted runs is one opportunity. Most of the sampled time was inside other JIT work, including translated execution and compilation.

### Previous graphics release

Desktop Chromium ran the compact 640 × 1384 display with four Wasm workers and hardware WebGPU. In the first comparison, two fresh sessions each reopened a suspended Clock app three times. Each endpoint requires a new matching iOS image. First response counts only matching layer motion. The rate and gap measurements cover changed WebGPU canvas samples between the first and last layer draws. They exclude the waits at either end and do not measure physical display scanout.

| Session and cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.1 | 7.153 s | 3.378 s | 2392 ms | 1117 ms | 59.99 | 60.01 | 18.6 ms | 26.1 ms |
| 1.2 | 3.834 s | 3.104 s | 1302 ms | 1237 ms | 60.00 | 60.09 | 19.3 ms | 24.4 ms |
| 1.3 | 3.876 s | 2.873 s | 1253 ms | 852 ms | 60.14 | 60.07 | 18.7 ms | 33.6 ms |
| 2.1 | 6.098 s | 3.318 s | 2385 ms | 1184 ms | 59.98 | 60.07 | 18.9 ms | 24.0 ms |
| 2.2 | 3.922 s | 3.241 s | 1387 ms | 968 ms | 60.06 | 60.08 | 18.7 ms | 25.4 ms |
| 2.3 | 4.704 s | 3.001 s | 1341 ms | 902 ms | 60.01 | 60.09 | 25.5 ms | 36.2 ms |
| Median | 4.313 s | 3.172 s | 1364 ms | 1042 ms | 60.00 | 60.07 | 18.8 ms | 25.8 ms |

5 of the twelve animations met both frame requirements using unrounded measurements. The longest interval between distinct frames was 36.17 ms. The final guest swap arrived a median 1.86 seconds after the last opening layer draw and 0.43 seconds after the last closing draw. 12 actions missed the first-motion deadline and 12 missed the matching-surface deadline.

The previous ten-second and 15 FPS requirement passed in a separate three-cycle test with median times of 6.611 seconds for Clock and 2.982 seconds for Home. The earlier captures came from the last cycle, four seconds after a matching Clock image and three seconds after a matching Home image. Clock still shows clipped controls at the bottom. Recognizing an image cannot establish that all controls are drawn or the app is ready for further input.

On the busier Interactive checkpoint the launcher test exercised the eight direct GPU pixel operations on 2,770,004 pixels, including 394 RenderBox matrices, 58 QuartzCore tints and 9 half-float spans. Two additional compute passes generated the luma and merge tables once each. The SIMD routines handled 9,929,934 modulated pixels and 6,609,623 masked pixels. This coverage test overlapped local regression tests and is excluded from the settled comparison. The last worker sample reported 1,534,952 pixels using the WebGPU luma table, 875,155 pixels using the WebGPU merge table and 1,541,404 translated corner pixels including 502,821 reused results. Clock took 11.727 seconds and Home took 8.324 seconds. The largest interval between changed frames in this test was 3050.90 ms.

### Earlier direct gesture test

A separate three-cycle test started a mouse stroke at 99.7% of the display height, then moved up in twelve steps before release. Timing began at pointer down. All three gestures returned to a live Home surface. The median stroke took 197 ms, the first matching return motion appeared after 949 ms and Home arrived after 3.001 seconds.

An earlier horizontal drag test showed part of the neighboring page at the left edge while the Home icons remained in place. Horizontal paging remains unverified on this version.

### Repeated comparison on the settled checkpoint

Two fresh Chromium sessions per build each ran three round trips with identical input files. The first two builds ran in alternating order. Subsequent builds ran in sequence. Both timed sessions of the current build ran without a concurrent build or profiler. The table shows medians in seconds for six actions per direction, then the two first actions after restore and the four later ones separately.

| Build | Clock | Home | First Clock | First Home | Later Clock | Later Home | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Four-register JIT baseline | 4.267 | 3.484 | 7.237 | 3.542 | 4.053 | 3.383 | 8 of 12 |
| Two-way probes and merge table | 4.269 | 3.230 | 6.728 | 3.401 | 4.122 | 3.192 | 6 of 12 |
| With local loops | 4.245 | 3.256 | 6.877 | 3.469 | 4.188 | 3.116 | 8 of 12 |
| With local loops and two SIMD operations | 4.237 | 3.197 | 7.301 | 3.540 | 3.890 | 2.921 | 7 of 12 |
| With two-way atomic lookups | 4.087 | 3.416 | 7.234 | 3.574 | 3.962 | 3.300 | 7 of 12 |
| With two-way atomics, register, flag and SIMD changes | 4.115 | 3.120 | 6.485 | 3.447 | 3.941 | 2.949 | 9 of 12 |
| With grouped fixed-point sampling | 3.859 | 3.206 | 6.939 | 3.505 | 3.740 | 3.047 | 10 of 12 |
| With grouped fills and WebGPU luma weights | 4.313 | 3.172 | 6.626 | 3.348 | 3.899 | 3.053 | 5 of 12 |

Median first motion changed from 1403 to 1364 ms on opening and 1020 to 1042 ms on closing. Guest work varied between cycles. Two sessions per build cannot establish a consistent improvement.

| Stage, median ms | Input to guest geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
| Clock | 1356.00 | 13.17 | 4310.01 | 2.94 |
| Home | 1025.19 | 14.80 | 3169.45 | 2.94 |

Most of the delay to first movement preceded the first matching guest geometry.

### Follow-up comparison with the previous build

Another four Chromium sessions ran in the order previous, current, current, previous. Each used the same saved Home Screen and three round trips with no build, profiler or other test running concurrently. The last two columns before the frame checks estimate ARM64 instructions across all cores in millions. These estimates come from periodic worker samples. They vary with guest scheduling, background work and the time of the last sample.

| Build and sample | Clock | Home | Opening response | Closing response | Clock instructions | Home instructions | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Previous, six follow-up trips | 4.091 s | 3.106 s | 1422 ms | 1135 ms | 1,913 M | 1,340 M | 8 of 12 |
| Current, six follow-up trips | 4.064 s | 3.029 s | 1413 ms | 1103 ms | 1,813 M | 1,212 M | 8 of 12 |
| Previous, all twelve trips | 3.901 s | 3.129 s | 1405 ms | 1094 ms | 1,894 M | 1,387 M | 18 of 24 |
| Current, all twelve trips | 4.078 s | 3.077 s | 1370 ms | 1103 ms | 1,813 M | 1,334 M | 13 of 24 |

The combined rows include the initial comparison above. They exclude the pointer test, the earlier 15 FPS check, the busier checkpoint and diagnostic builds. No action met the 250 ms response requirement in the current build. All 24 actions also missed their matching-surface deadlines. Across all twelve trips the median changed by +177 ms for Clock and −52 ms for Home. The six follow-up trips alone showed a small decrease in both times and the same number of passing animations. This comparison does not establish a consistent launch speedup. The short-row tests measure the work saved inside two specific loops. App launches and gestures also depend on how much code the guest runs before it submits the next frame.

### From touch delivery to window motion

A diagnostic build observed ten UIKit method entries in SpringBoard, including event dispatch and gesture recognition. It ran three round trips with the same four cores and saved Home Screen. The worker recorded the first observation of each method after the input arrived. The first matching motion message still required the window geometry checked by the normal browser code.

| Median from worker input | Clock | Home |
| --- | ---: | ---: |
| First UIApplication sendEvent | 142 ms | 219 ms |
| First tap end or pan movement | 362 ms | 336 ms |
| First qualifying uniform layer scale | 935 ms | 561 ms |
| First matched window geometry | 1,467 ms | 1,137 ms |

The median interval from the first observed event dispatch to matching geometry was **1,324 ms opening and 810 ms closing**. The emulator counted about 269 million and 223 million ARM64 steps across all cores in those intervals. Each interval was computed within its own action before taking the median. Other processes contribute to the steps. Event dispatch can include unrelated events. The trace cannot identify the exact time spent waiting in a queue. The probes add overhead and are excluded from the delivered page and the acceptance tests.

Two further JIT experiments ran six round trips each. The first added a direct branch for the original entry of a compiled region containing at least four basic blocks. The second shared address checks across consecutive byte indices into a table of 256 halfwords, a pattern observed in CoreFoundation. Both used the normal WebGPU renderer. Neither showed a consistent gain across the interaction.

| Browser build | Clock | Home | Opening response | Closing response | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: |
| Direct branch to original entry | 4.053 s | 3.131 s | 1,413 ms | 1,102 ms | 9 of 12 |
| Grouped table lookups | 4.122 s | 3.111 s | 1,470 ms | 1,136 ms | 9 of 12 |

Three interleaved runs per build reduced the median for 1,048,576 synthetic table lookups from 1.4 ms to 0.7 ms. The interpreter comparison covered overlapping inputs, partial register updates, page faults and both exception levels. Chromium also checked changes to a base register, a misaligned table and thirteen instruction limits.

A separate two-cycle diagnostic counted 2,807,066 grouped lookups before opening motion and 1,085,190 before closing motion. These were 99.58% and 99.29% of the eligible indices in compiled runs. Multiplying the isolated difference per index by the mean count gives about 0.94 ms per opening and 0.36 ms per closing before motion, or 1.77 ms and 1.13 ms through the matching surface. These figures illustrate scale only. The diagnostic overlapped a native test build, and the synthetic loop uses different memory and scheduling. Both experiments remain outside the release.

### Luma blends and repeated vector fills

The final worker samples in the first two timed sessions reported 6,524,862 and 7,165,253 luma pixels using WebGPU weights. The measurement requires exactly one dispatch per session and zero pixels using a locally built table. That dispatch computes weights. The remaining reads, color arithmetic and writes run in Wasm.

Chromium checked all 65,536 GPU weight pairs. A separate Wasm test exercised the local fallback for the same input domain. In a separate browser session the test deliberately failed only the luma shader compilation. The last sample recorded 1,870,589 luma pixels using the Wasm table and 830,522 merge pixels still using WebGPU. A private differential test compared 1,494 rows against the original ARM64 loop, including 195,714 accelerated pixels, page crossings and exact in-place blends. CPU registers, flags, stack and memory matched at the start of the final pixel. Fifteen unsupported cases left state and memory unchanged.

On 65,536 contiguous synthetic pixels, the ARM64 JIT took a median 1.5 ms. The isolated Wasm routine including local table generation took about 0.1 ms, close to the browser timer granularity. This comparison checked every output byte on ten passes, alternating the execution order and timing the last seven. It ran alongside a separate browser test and excludes mapping checks, GPU initialization and the guest's final pixel per row. It cannot predict app latency.

The repeated vector fill test wrote 64 MiB in a median 1.8 ms, down from 2.5 ms over three interleaved runs per build. Each run used three warmups and seven timed samples. Separate cases covered unaligned faults, the end of a page, a 256-byte counter and eight budget cuts around the four-trip boundary.

### Branch and compilation experiments

In two diagnostic round trips a fourfold increase from 131,072 to 524,288 jump-cache entries per core left the proportion of miss exits near 3–4% over a complete action. An experiment making short runs of interpreted code eligible for earlier compilation if a worker had published a matching address yielded medians of 3.901 seconds for Clock and 3.274 seconds for Home. The release keeps the smaller cache and the previous 96-visit threshold for unseeded code.

### Horizontal pixel sampling

The single-core Chromium test sampled 4,096 rows of 256 pixels with an integer source step. For 1,048,576 pixels, median time fell from 2.00 ms before grouping to 0.40 ms with grouping. Each build ran three times in interleaved order. Each run used three warmups and seven timed measurements. The test checks all 256 outputs, including a separate overlap case where one write supplies the next read.

A separate two-cycle diagnostic counted 14,135,704 samples (89.6%) in groups of eight between input and the matching Clock surface. The two returns to Home used 8,679,896 samples (83.3%) in groups of eight. Each denominator counts all trips through the matching compiled loop in that direction, including scalar fallbacks. These counts cover all four cores. The profiler is excluded from the delivered page.

### ARM64 cache and branch checks before grouping

A diagnostic build with local loops and two SIMD operations counted work across four cores in three round trips. Before the first geometry message, the opening and closing medians were 287 million and 263 million ARM64 steps. There were 21.04 and 20.49 million attempts to chain to another compiled region. User-mode LSE operations accounted for 1.19 million and 1.09 million instructions. The previous code requested a helper to prepare the read and write mappings for about 47,200 and 41,300 of those operations. A separate event trace saw UIKit delivery before the first matching layer geometry. Its extra callbacks slowed the guest, so only the ordering is useful. Neither diagnostic was enabled in the timed build.

Three interleaved Chromium runs per build measured synthetic loops of 262,144 trips on one browser core. Each number is the median of three run medians. Each run used three warmups and seven timed samples. The last two tests pass a 32-bit test result between compiled pages. The last also transfers a value through a vector register.

| Loop | Previous | Current |
| --- | ---: | ---: |
| Skip two register blocks | 1.30 ms | 0.70 ms |
| Cross-page zero test | 1.70 ms | 1.10 ms |
| Zero test and vector transfer | 2.60 ms | 1.20 ms |

The threaded test alternated between pages separated by 4 MiB. It changed which pages competed for read and write permissions, then checked an exclusive update. Across two million instructions the number of load helper calls fell from 262,064 to 7. Both builds made two store helper calls and agreed on all eight memory values. The native tests also compared faults, the exclusive monitor, register state, carry and RAM with the interpreter. These loops deliberately amplify cache conflicts and skipped work. They do not predict a proportional improvement in app latency.

### Timing inside the guest before grouping

In a three-cycle diagnostic, compiled SpringBoard code recorded its first call to a layer position setter at median times of 191 ms on opening and 139 ms on closing. This call alone cannot identify a window. The first observed uniform scale change arrived at 968 ms and 550 ms. The current matcher sent the corresponding motion at 1,523 ms and 1,120 ms. These measurements start at worker input and use the next observation after the call. They can miss interpreted calls and include unrelated changes. In a follow-up that matched layer identities, the first position change for the opening layer occurred 1,711, 819 and 651 ms after input. The first position writes belonged to other layers. Only the uninstrumented browser test above determines whether the interaction passed.

A second diagnostic sampled user-mode translated instructions in three cycles. QuartzCore accounted for about 80% of backboardd samples during opening and 82% during closing between motion and the next matching surface. A nearest-neighbor sampling loop accounted for 6.95% and 7.33% of those backboardd samples. The profile measures instruction distribution, not elapsed time. A two-cycle follow-up counted a one-pixel source step in 88% and 89% of that loop's visits, which led to the eight-sample implementation.

### Where to focus next

1. Profile time inside the translated runs that end at [uncompiled return targets](#how-much-time-the-cold-path-takes). Separate compilation, register transfer and memory translation costs. Compare those with a small decoded-instruction cache for short interpreted return paths that preserves fetch validation, invalidation, interrupts and faults. Compiling past every call already failed to improve the full interaction.
2. After geometry arrives, measure the largest remaining QuartzCore drawing passes. Look for adjacent passes that can keep an intermediate texture on WebGPU until the guest actually reads it. Check physical aliases and cross-core reads before deferring a write.
3. Track elapsed time from input through the final surface, including the first cycle after restore. A faster animation by itself still leaves the user waiting for the app.

### QuartzCore color and mask tests

A diagnostic build sampled ARM64 user-mode basic blocks in three round trips with local loops and the shared merge table. It counted each translated block by its maximum instruction length and recorded a block address about every 32,749 instructions per core. The sample includes blocks that can exit early. It excludes kernel code, interpreted code and work already translated by the graphics bridge. The percentages estimate the distribution of translated instructions within each service. They do not measure elapsed time. The profiler and raw addresses are excluded from this release.

Before the first opening and closing motion messages, about 9.2% and 8.9% of SpringBoard samples respectively were in the Objective-C message dispatch sequence. Across the two actions the sample covered thousands of distinct block addresses. After the first motion message, two previously untranslated pixel loops accounted for about 17.3% and 18.0% of backboardd samples respectively. The loops multiply packed channels by a color and mix two rows through an alpha mask. A separate two-cycle trace observed 24,454,597 pixels in the first operation and 16,903,811 in the second, including work outside the timed transitions.

The isolated Wasm tests check every pair of 8-bit channel values at every mask alpha, plus every channel and color product. They include different values in neighboring channels, scalar tails and untouched source bytes. A separate local comparison used the original ARM64 instructions and the scalar version of the row bridge with simulated mappings and a trusted code signature. All 2,988 rows of 8–256 pixels matched the interpreter across the three calling sites, including the final CPU state and all 16 KiB of data memory. The test included page crossings. All 30 rejected inputs left memory and CPU state intact.

A separate Chromium test checked the arithmetic on synthetic, contiguous spans of 65,536 pixels. It ran the original instructions on the single-core ARM64 JIT and compared every output byte with the isolated Wasm SIMD implementation. Each timing is the median of seven samples after three warmups. Each sample ran 64 passes. The SIMD time includes resetting the first input for each pass. The tests omit page checks, row transfer and dispatch overhead in the live bridge. These figures describe arithmetic throughput only.

| Per 65,536 pixels | ARM64 JIT | Wasm SIMD |
| --- | ---: | ---: |
| Color modulation | 189.1 µs | 12.5 µs |
| Masked blending | 293.8 µs | 25.0 µs |

### Nested loops in generated Wasm before the SIMD changes

The single-core Chromium test executes 2,097,152 inner iterations in groups of 256. The median fell from 1.30 ms to 0.50 ms over three interleaved runs per build. Each run takes seven timed samples after three warmups. The test stops at every instruction around the inner loop exit and checks three registers and the program counter. An independent native test compares a nested loop with a faulting load and forward skip against the interpreter at both privilege levels, with and without a shared function table.

On the busier checkpoint a separate diagnostic before the loop changes recorded two pauses of 949 and 1,951 ms between changed layer draws on the way Home. The browser continued to invoke animation callbacks. In both cases the last confirmed drag had reached its supplied pose before iOS sent new matching geometry. A live swap can arrive during this interval. Waiting for new geometry affects perceived smoothness even when the browser is keeping up.

### Compute scheduling and guest time

Two diagnostic sessions per configuration logged animation callbacks and geometry messages during three round trips. The engine already included the two-way data probes and shared merge table. In the experimental build a separate browser worker ran WebGPU compute on another device queue. The display kept its original queue. Both paths handled real guest input and output on the same host.

| Compute queue | Clock | Home | Opening response | Closing response | Longest gap | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Display | 4.499 s | 3.237 s | 1476 ms | 1210 ms | 35.7 ms | 9 of 12 |
| Separate worker | 5.113 s | 3.212 s | 1425 ms | 1110 ms | 24.2 ms | 9 of 12 |

The separate worker shortened the largest measured gap. The median Clock time rose, and the number of animations passing both frame checks stayed the same. The release keeps the display queue. Three additional sessions each measured three round trips with 1, 2 or 8 instructions per core per 10 ns of guest time. Median Clock times ranged from 4.78 to 5.33 seconds and median Home times from 3.40 to 3.65 seconds. None met the target. Some of these runs overlapped a local build, so the results do not establish which setting is fastest. The release retains 4 for the interactive guest.

### Distance-field tests

A local test ran the original 83 ARM64 instructions on 524,288 synthetic pairs of distance and normal samples in the interpreter. The Wasm calculation matched every output pixel and cumulative floating-point flag, including 2,048 division overflows. The Rust test checks a digest of those outputs. A second local test compared 747 complete rows of 8 to 256 samples against the ARM64 interpreter, including page crossings. The final CPU state and all 16 KiB of test memory matched for every row. Twelve unsupported cases left state and memory unchanged. This harness used synthetic memory mappings with the code signature assumed valid. A separate Chromium test passed every one of the 65,536 table entries through the production worker and WebGPU queue. All four 32-bit words in every entry matched the reference.

In a Chromium test with 65,536 synthetic pixels the ARM64 JIT took 44.7 ms and the Wasm calculation with a populated table took 2.2 ms. All output bytes matched on every pass. The medians exclude three warmups and include seven timed runs alternating order. This measures the arithmetic alone. It excludes guest mapping checks, table initialization, row transfers and the last guest iteration. A separate GPU test took 1.75 ms to submit and read back the table once.

With the merge pipeline deliberately rejected by Chromium, the four workers used the local Wasm table for 640,172 pixels. A complete Clock and Home round trip took 7.183 and 3.333 seconds, with 27 direct swaps. The normal image operations continued on WebGPU.

### Conflicting page translations before the loop changes

A separate three-cycle instrumented run counted scalar user-mode reads before the first matching window geometry. Of 32.21 million probes during opening, 9.84 million missed the first slot and 9.61 million found the displaced translation in the second. On closing, 7.89 million of 28.63 million missed the first slot and 7.69 million hit the second. These are medians over all four cores. The new JIT can use those second hits directly in generated Wasm.

The single-core kernel benchmark follows two linked nodes in ordinary RAM 262,144 times. Nodes either map to separate slots or compete for the same slot. The table gives medians in milliseconds across three interleaved runs per build after three warmups and seven timed samples each. Separate tests check both privilege levels, top-byte tags, shared memory, acquire and release ordering, unaligned addresses and cross-page faults against the interpreter.

| Transfers | Prior separate | Current separate | Prior conflicting | Current conflicting |
| --- | ---: | ---: | ---: | ---: |
| Scalar | 0.6 | 0.6 | 1.7 | 1.1 |
| Pair | 0.5 | 0.5 | 2.6 | 1.4 |
| 128-bit vector | 0.7 | 0.6 | 2.7 | 0.7 |

### Earlier ARM64 register passing

In three diagnostic round trips the previous JIT counted loads and stores of general registers within generated Wasm across all four cores. The medians below exclude dispatcher entry and chain exits. Each column gives millions of accesses. The new path passes X30 and SP as arguments alongside X0 and X1. It still loads the four values at chain entry and writes them to the CPU state at chain exit.

| Input to first guest geometry | Compiled region entries | X30 reads | X30 writes | SP reads | SP writes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 20.60 | 12.05 | 10.16 | 8.37 | 7.13 |
| Closing | 19.80 | 11.59 | 9.66 | 7.75 | 6.67 |

The browser test runs 262,144 nested ARM64 calls across three executable pages. It preserves the outer return address either in a register or on the guest stack. The table shows medians in milliseconds across three interleaved runs per build. Each run takes seven timed samples after three warmups. The last column checks a separate sparse branch loop.

| Values passed | Register save | Stack save | Sparse branch |
| --- | ---: | ---: | ---: |
| X0, X1 | 2.60 | 3.40 | 0.70 |
| X0, X30 | 2.50 | 3.10 | 0.70 |
| X0, X1, X30 | 2.60 | 3.30 | 0.70 |
| X0, X1, X30, SP | 2.30 | 3.10 | 0.70 |
| X0, X1, X30, SP, X8 | 2.30 | 3.30 | 0.70 |

The four-register version tied for the fastest median in both nested tests. The native regression compares interpreter and JIT state around nested calls, budget stops and a fault in the inner callee. The browser test checks the observed link, stack and accumulated result.

### How much compilation happens after restore

A separate instrumented session sampled the workers at input and when the guest supplied the first matching layer geometry. Counts cover all four cores. The times in the last column sum synchronous module compilation and instantiation on the publishing workers. They exclude adoption on other workers, generation of the Wasm code, later compiler work in Chromium and time spent executing the code. Workers run concurrently, and secondary workers only publish JavaScript counters on periodic yields. These estimates cannot be subtracted from elapsed time.

| Action | ARM64 instructions | JIT share | New Wasm modules | New Wasm code | Compiler time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Clock 1 | 279 million | 97.8% | 1,550 | 28.5 MB | 149 ms |
| Home 1 | 264 million | 98.0% | 103 | 0.9 MB | 16 ms |
| Clock 2 | 375 million | 98.0% | 389 | 4.4 MB | 55 ms |
| Home 2 | 276 million | 98.5% | 128 | 1.4 MB | 16 ms |
| Clock 3 | 284 million | 98.6% | 65 | 0.8 MB | 9 ms |
| Home 3 | 253 million | 98.9% | 123 | 1.6 MB | 17 ms |

No code budget evictions occurred during these six actions. The three Home swipes reached their first matched geometry before submitting any of the eight accelerated image operations. The openings had zero, two and zero such submissions respectively. Increasing the number of GPU image operations would have little effect on that part of these runs.

Three additional sessions varied the number of entries required before compiling a block without a saved hint and the target number of regions per module. Each row gives the medians of one three-cycle session. These are exploratory runs.

| Entries | Batch | Clock | Home | Opening response | Closing response |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 40 | 24 | 5.318 s | 3.527 s | 1586 ms | 1252 ms |
| 96 | 8 | 4.381 s | 3.427 s | 1516 ms | 1152 ms |
| 192 | 24 | 4.155 s | 3.368 s | 1419 ms | 1169 ms |

None of the settings met the response and completion deadlines. The release keeps the existing threshold of 96 and batch of 24 for multi-core restores.

### Separating guest and display delays

The stricter timing harness records when the coordinator posts matching window geometry, when the first visibly changed sample finishes, when the coordinator sends the matching surface and when the GPU finishes that image. A separate three-cycle launcher test gave the following medians in milliseconds. Each column has its own median. Delivery includes main thread scheduling and the test's GPU readback overhead.

| Action | Input to geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
| Clock | 1398.25 | 17.54 | 4765.16 | 2.91 |
| Home | 1056.47 | 12.12 | 3078.70 | 3.15 |

A repeat comparison used the updated harness for both compilation thresholds. At 96 entries the median times were 4.768 s and 3.082 s for Clock and Home. At 192 entries they were 4.206 s and 3.317 s. The median visible responses were 1418 and 1069 ms at 96, compared with 1522 and 1252 ms at 192. Each setting ran in a fresh browser session.

In two other diagnostic round trips, Chromium sampled all four Wasm workers. Before the first opening and closing motion messages, about 51% and 48% of worker samples respectively were in waits or idle. This includes cores waiting for guest work. The proportions describe worker activity and cannot be interpreted as recoverable wall time. After those messages, about 7% and 12% of the samples respectively had a translated QuartzCore region on the stack. The private profiles include guest addresses and are excluded from the package.

A second two-cycle diagnostic build gave each type of wait its own function in the Chromium worker profiles. The percentages below use all samples during each phase, across four workers. The first phase ends at the first matching geometry message. The second runs from that message to the matching swap. The sample boundaries are approximate because the profiler started separately on each worker.

| Phase | Samples | Waiting for a guest interrupt | Waiting at the execution limit |
| --- | ---: | ---: | ---: |
| Clock, before motion | 15,156 | 49.5% | 2.6% |
| Home, before motion | 9,199 | 45.5% | 3.4% |
| Clock, after motion | 28,361 | 24.2% | 3.1% |
| Home, after motion | 16,978 | 15.4% | 2.3% |

Most of the waits were in the guest's wait-for-interrupt path. A smaller share occurred when a worker had reached the end of the coordinator's current execution budget. Increasing that budget alone is unlikely to remove the observed delays. These counts do not imply that interrupt waits themselves can be skipped. Advancing a sleeping core while other cores still have instructions to execute can change guest scheduling and timer delivery.

After motion starts, the QuartzCore routines that compute mask coverage and convert normal vectors to half precision are candidates for larger GPU batches.

### Corner rendering tests

Across two earlier sessions the last worker samples counted 24,863,232 pixels handled by the corner routine including 10,102,144 reused results (40.6%). These counters include idle time and intermediate screens. Each accepted pixel would otherwise run 171 ARM64 instructions. Different scheduling can affect the number of frames that iOS renders.

On this Mac a separate interpreter test ran the original ARM64 loop for 360,448 pixels with 32 observed shape configurations and synthetic coordinate variations. The Wasm routine accepted 351,744 pixels and matched the reference bytes, final coordinates and floating-point status for those rows. Direct calculation and cached output both passed. The other 8,704 pixels fell back to the guest. The included Rust tests use synthetic geometry and reference hashes, plus bit-level checks at every binary16 rounding boundary within range and 10,000 reciprocal square root inputs.

An isolated Chromium benchmark generated a 256 × 256 test shape in both the ARM64 JIT and Wasm rasterizer. All 262,144 output bytes matched on every pass. After three warmups, the seven alternating timed samples had medians of 73.90 ms with the JIT and 2.00 ms for direct calculation without cache reuse. This isolates the arithmetic and loop. It excludes the browser bridge checks, transfer to guest RAM and other iOS work.

### Earlier ARM64 register traffic

In Chromium a branch bypasses 24 general registers on 255 out of 256 trips through a small test loop. The median for 262,144 trips was 2.10 ms on the previous build and 0.70 ms on this build. A separate four-region loop carries arithmetic, logical and directly written condition codes across indirect branches and CPU budget boundaries. The test checks all resulting counters. Native tests compare registers, exception events and RAM against single stepping, including a fault between two writes to the same register. The random system comparison included seeds 0 through 799.

A separate diagnostic build replayed three round trips with counters on the executed paths. For each region it also counted how many integer loads and stores the old shared entry and exit would have issued on the same invocation. The table shows median reductions across the three runs. It counts Wasm accesses to the integer register file including SP. It excludes registers passed as arguments, SIMD registers, condition codes, and guest data reads and writes. The instrumentation adds work, so its timing is excluded.

| Interval from input | Register loads avoided | Register stores avoided | Fewer loads | Fewer stores |
| --- | ---: | ---: | ---: | ---: |
| Opening to first geometry | 34.93 million | 12.42 million | 22.7% | 9.6% |
| Closing to first geometry | 37.04 million | 13.54 million | 23.1% | 9.9% |
| Opening to first matching surface | 202.60 million | 67.33 million | 18.8% | 7.7% |
| Closing to first matching surface | 154.25 million | 45.91 million | 20.8% | 7.6% |

### Earlier mixed memory transfers and cold arithmetic

The first single-core Chromium comparison alternated between the previous release and the intermediate build with mixed transfers and cold arithmetic in three pairs. These are medians of the three run medians for each build. The mixed loop includes pre-indexed stores, post-indexed loads, signed integer pairs and scalar loads that clear the high vector lanes. The cold loop uses ADD, SUBS, ADC and a branch. Its instruction count confirms the loop stayed in the interpreter.

| 65,536 iterations | Previous | Intermediate |
| --- | ---: | ---: |
| Mixed loads and stores | 1.80 ms | 0.80 ms |
| Cold arithmetic and branches | 8.00 ms | 7.20 ms |

A second comparison alternated between the two new builds three times. With two data pages 4 MiB apart competing for a translation slot, the mixed loop took 4.20 ms with the first entry alone and 1.00 ms with both. The single-page case measured 0.80 ms with either version. The additional native test remaps a page with tagged and untagged aliases and verifies both cached addresses after invalidation.

The browser check also crosses page boundaries. The native parity test compares all registers, exception events, step counts and the RAM hash against single stepping. Its cases include three fault positions, a misaligned base and a group ending exactly at the page boundary.

On the intermediate build, three additional round trips counted the instructions in successful groups that the previous JIT would have split. The lookup savings estimate compares the new grouping with the old width, addressing and register rules on those same groups. It excludes misses and possible extra work on other instructions. The counters add overhead, so these runs contribute no timing results.

| From input to first matching guest geometry | ARM64 operations in newly combined groups | Estimated page checks avoided | Compiled region entries | Returns from compiled regions via RET |
| --- | ---: | ---: | ---: | ---: |
| Opening | 10.37 million | 3.95 million | 22.12 million | 6.21 million |
| Closing | 10.03 million | 3.76 million | 21.13 million | 5.99 million |

A separate diagnostic build with the same second lookup counted successful grouped accesses that needed the second cache entry. The following medians cover three instrumented round trips. These counts describe the work performed across the four cores.

| Phase | Groups using the second entry | ARM64 transfers in those groups |
| --- | ---: | ---: |
| Opening to first geometry | 1.41 million | 4.33 million |
| Closing to first geometry | 1.32 million | 3.97 million |
| Opening to first matching surface | 9.67 million | 28.90 million |
| Closing to first matching surface | 5.14 million | 15.83 million |

These are internal transitions between generated Wasm functions. A transition need not cross into JavaScript. The new placement of register loads and stores addresses part of this cost.

### What still delays an interaction

Seven additional diagnostic round trips across three development builds sampled the four workers when input arrived, when the first matching guest geometry became available and when the guest produced the destination surface. The table shows medians. Time spent in services running alongside the app contributes to these counts.

| Phase from input | ARM64 instructions | Observed throughput | Throughput needed for the same work by the deadline |
| --- | ---: | ---: | ---: |
| First opening geometry | 293 million | 204 MIPS | 1,172 MIPS |
| First closing geometry | 283 million | 247 MIPS | 1,132 MIPS |
| Clock surface | 2.339 billion | 445 MIPS | 1,170 MIPS |
| Home surface | 1.931 billion | 481 MIPS | 1,931 MIPS |

These estimates divide the median work by the target time. They assume unchanged work and leave no time for presentation. Actual scheduling and the amount of work vary. The eight accelerated image operations recorded zero jobs before the first closing geometry in all seven traces. Reducing the time to first motion needs earlier guest updates or faster ARM64 execution. A separate instrumented three-cycle run counted guest instructions by privilege level and the address spaces in the same settled checkpoint. Before the first matching layer geometry, SpringBoard accounted for a median 57.9% on opening and 52.0% on closing. The display service backboardd accounted for 8.5% and 3.9%. After the first geometry, backboardd accounted for 40.3% and 51.3% of instructions up to the destination surface. The percentages describe instruction counts. They do not measure time spent waiting on workers or GPU queues. The diagnostic counters and guest identifiers are excluded from the package.

After motion, the main opportunity is to combine larger drawing operations in backboardd so fewer intermediate surfaces travel back to Wasm.

The intermediate ASID build averaged about 60 FPS while opening but showed a 167 ms gap when closing. A follow-up trace showed that the live surface no longer matched the previous app window, the last presentation pose or the icon endpoint. The old matcher could use a late modifier to start a new animation over these unrelated pixels. The two new regression tests and a Chromium WebGPU test failed before the fix and passed afterward. The browser test checks three intermediate draws, an unmatched surface and a late modifier. The unmatched surface remains visible.

The material build passed 435 Rust library tests and 49 JavaScript tests including the large disk overlay. Earlier checks also covered the system probe, two native checkpoint hint tests and 55 native JIT tests. One separate native benchmark is marked ignored.

### Earlier ARM64 address space tests

In the single-core browser test, a loop over 32 instruction pages invalidates another ASID on each lap. The previous build needed 507,649 successful branch resolutions and took a median 3.5 ms per 65,536 branches. This build needed zero such resolutions and took 1.7 ms. Invalidating the current ASID still produced all 507,649 resolutions and took 3.7 ms in each build. A native test also remapped both code and data under the current 16-bit ASID. The interpreter and JIT agreed across 24 seeds.

In two instrumented Clock round trips the number of full code cache context resets due to translation invalidations went from 1,048 to eight. All eight occurred when the invalidation log overflowed and required a full reset. Those diagnostic runs executed 9.15 and 7.69 billion instructions respectively, so their counts reflect different amounts of guest work.

### Before selective ASID invalidation

This build fixed two interruptions during Swipe Home. A saved trace showed a second release returning the Home scale from 0.9976 to 0.88 after an intermediate swap. A regression test reproduces this reversal with a delayed scale removal. A separate test checks that new release geometry can cross a swap after the earlier drag already crossed one.

The two new tests failed before the fix. All 32 JavaScript tests passed after it, including the large disk overlay. A Chromium WebGPU test fed the matcher a sequence of motion and surface updates, checked three intermediate draws, verified that the background target remained at 0.9976 after detachment, and confirmed that the final swap ended the animation. This test uses generated surfaces.

A separate full Chromium run resumed the settled checkpoint and exercised the actual Clock and Home screens. Four Wasm cores and WebGPU ran in the same browser. Clock was already suspended. These measurements cover reopening that app. Other apps and first launches may take longer.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 7.474 s | 3.890 s | 2455 ms | 1366 ms | 60.03 | 60.00 | 18.15 ms | 18.14 ms |
| 2 | 4.874 s | 4.316 s | 1685 ms | 1119 ms | 60.12 | 60.05 | 18.51 ms | 23.98 ms |
| 3 | 4.683 s | 4.016 s | 1440 ms | 1051 ms | 60.08 | 60.02 | 17.98 ms | 21.08 ms |
| Median | 4.874 s | 4.016 s | 1685 ms | 1119 ms | 60.08 | 60.02 | 18.15 ms | 21.08 ms |

All six WebGPU layer animations passed both frame checks in this session. The browser drew an ordinary canvas at 60.00 Hz before this run, compared with 30.00 Hz during the preceding measurements. The rate change cannot be attributed to the software fix alone. The rates count distinct downsampled canvas images during layer motion. They exclude the delay before the first motion and the wait for a matching iOS swap. These rates say nothing about physical scanout or how many guest frames iOS generated.

Every action missed both the 250 ms response target and its completion deadline. In cycle 3 the Clock icon darkened after 238 ms. Only the matching layer motion counts for response. The final guest swap arrived a median 2.26 seconds after the last opening layer draw and 0.85 seconds after the last closing draw. Across 80 swaps the median time from worker post through GPU completion was 3.19 ms and the 95th percentile was 17.56 ms. The approximate median ARM64 workloads were 2.58 billion instructions for opening and 1.84 billion for closing, including background services.

### Earlier guest timings

A fresh desktop Chromium session on this Mac ran three Clock round trips with four Wasm workers, hardware WebGPU and the same compact 640 × 1384 saved system. Clock was already suspended. These measurements cover reopening that app. Other apps and first launches may take longer.

Only a matching live guest image ends each action. This measures the first matching surface. Controls and labels can still be loading. Response measures the first visible motion of the matching layer. The gaps are the longest intervals between changed animation frames. The rates cover the WebGPU layer animation between guest updates and exclude the wait for the first layer and the final guest frame.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 6.370 s | 3.913 s | 2435 ms | 1335 ms | 30.01 | 29.63 | 34.6 ms | 67.1 ms |
| 2 | 4.351 s | 3.012 s | 1468 ms | 1002 ms | 30.01 | 28.52 | 33.9 ms | 133.9 ms |
| 3 | 4.432 s | 3.284 s | 1402 ms | 1269 ms | 30.01 | 29.03 | 34.0 ms | 100.4 ms |
| Median | 4.432 s | 3.284 s | 1468 ms | 1269 ms | 30.01 | 29.03 | 34.0 ms | 100.4 ms |

In two measurements around the control run, the same Chromium browser drew a plain canvas without the emulator at 30.00 Hz. Run `node app/check-cadence.mjs` to check the local animation callback rate. The browser's animation callback rate limits the WebGPU layer animation. The test still requires 60 FPS and a gap of at most 25 ms. All six animations missed those checks.

An earlier control build in a separate fresh Chromium session on the same host took a median 4.482 s to reopen Clock and 4.113 s to return Home. First motion took 1536 and 1134 ms. Its layer rates were 30.02 and 30.01 FPS. This build returned Home 0.83 seconds sooner at the median, but the first closing motion arrived 135 ms later and the median longest gap grew from 36.5 to 100.4 ms. Its final Home swap followed the last animation frame by 13 ms at the median, compared with 1.05 seconds previously. Each session has just three samples per direction, which is too few to establish a consistent end-to-end speedup. The earlier series below ran with a faster display refresh.

From the worker posting a direct swap to GPU completion, the median across 78 frames was 3.27 ms and the 95th percentile was 20.41 ms. A separate drag test recorded 30 pointer events with a median 1.085 ms from the page to the emulator worker. The guest still has to process the input. The median wait from the last layer draw to Clock was 2.10 seconds.

The estimated median instruction counts were 1.95 billion for Clock and 1.47 billion for Home, including background tasks. The stricter timing test in `app/measure.mjs` uses live guest swaps for both endpoints. A separate three-cycle run passed the earlier target of under ten seconds for each action and at least 15 FPS during motion. Its median times were 4.847 s and 3.333 s.

The busier Interactive checkpoint took 11.001 s to reach Clock and 10.537 s to return Home. This separate graphics coverage run exercised all eight GPU paths on 2,670,878 pixels, including 50 QuartzCore BGRA8 transforms and 12 half-float sampling jobs.

### Isolated CPU measurements

In Chromium, an eight-block branch loop deliberately placed at addresses that collided under the previous index produced 589,767 jump-cache evictions across nine samples in the previous build and zero with the new index. The median for 65,536 branches after warm-up changed from 1.7 to 0.2 ms. A loop with signed loads, sparse offsets and paired transfers went from 0.5 to 0.4 ms per 65,536 iterations. A separate comparison with and without the FP16 refinement shortcut took 1.3 and 7.9 ms respectively for 65,536 iterations. Browser timer resolution limits these short measurements.

The timed build passed 420 Rust library and system tests, 44 native JIT tests and 30 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. A new exhaustive test compared both destination vectors and cumulative flags against the ARM interpreter for all 65,536 half inputs. The memory checks covered a partly completed store sequence followed by an unmapped page, a load changing the base, and an alignment fault after warm-up.

### Earlier interaction results

Two fresh desktop Chromium sessions on this Mac ran three Clock round trips each with four Wasm workers, hardware WebGPU and the same compact 640 × 1384 saved system. Clock was already suspended. These measurements cover reopening that app. Other apps and first launches may take longer.

Only a matching live guest image ends each action. This measures the first matching surface. Controls and labels can still be loading. Response measures the first visible motion of the matching layer. The gaps are the longest intervals between changed animation frames. The rates cover the WebGPU layer animation between guest updates and exclude the wait for the first layer and the final guest frame.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A1 | 7.751 s | 3.809 s | 2508 ms | 1183 ms | 60.04 | 58.46 | 17.9 ms | 67.2 ms |
| A2 | 4.669 s | 4.502 s | 1536 ms | 1052 ms | 60.10 | 60.04 | 17.4 ms | 36.2 ms |
| A3 | 4.170 s | 4.503 s | 1569 ms | 1021 ms | 60.03 | 59.63 | 18.6 ms | 32.8 ms |
| B1 | 7.524 s | 4.414 s | 2585 ms | 1300 ms | 60.08 | 58.03 | 22.9 ms | 98.9 ms |
| B2 | 4.727 s | 4.275 s | 1485 ms | 1002 ms | 60.15 | 58.22 | 19.0 ms | 83.8 ms |
| B3 | 4.504 s | 3.853 s | 1408 ms | 1052 ms | 60.02 | 59.44 | 19.0 ms | 35.3 ms |
| Median | 4.698 s | 4.345 s | 1552 ms | 1052 ms | 60.06 | 58.95 | 18.8 ms | 51.7 ms |

All six opening animations passed both the 60 FPS and 25 ms checks before rounding. All six closing animations missed the gap check. The longest pause on each return was between 33 and 99 ms. After the last layer draw, Clock still took a median 2.16 seconds to appear and Home took 1.06 seconds. The medians are computed independently. The display can interpolate real layer changes before the app is ready for input.

Run A measured 88 frames with a median of 3.20 ms and a 95th percentile of 5.66 ms from the worker posting a direct swap to GPU completion. Run B measured 98 frames with a median of 3.20 ms and a 95th percentile of 7.48 ms. The guest visibly dimmed the Clock icon on 2 of the six taps. That separate observation does not count as a transition. A separate drag test recorded 30 pointer events with a median 0.765 ms from the page to the emulator worker. The guest still has to process the touch and produce an image.

In a separate control session on this Mac, the previous release ran the same three-cycle test. Its medians were 4.976 s for Clock and 5.316 s for Home. Run B had medians of 4.727 s and 4.275 s. Three cycles in each session are insufficient to establish a general speedup. In a separate three-cycle test this release passed the earlier target of under ten seconds for each action and at least 15 FPS during motion. Its medians were 5.802 s and 3.707 s.

The busier Interactive checkpoint took 12.992 s to reach Clock and 8.982 s to return Home. That separate graphics coverage run exercised all eight GPU paths on 2,931,205 pixels. This included 47 QuartzCore BGRA8 transforms and 10 half-float sampling jobs. The workers still handle most short spans locally to avoid waiting on GPU readback.

### Earlier correctness checks

The release passed 419 Rust library and system tests, 43 native JIT tests and 29 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. The display checks exercised WebGPU and Canvas fallback. The threaded ARM64 test executed 1,000,000 instructions with a second core parked. The instruction counter reported 1,000,000.

The Wasm color cache agreed with the emulator’s ARM64 arithmetic for 136,031 pixels. WebGPU accepted 113,438 with no mismatches and returned 22,593 to Wasm for exact evaluation. Both WebGPU and Wasm passed 67,968 sampling cases per test, including all 63,488 finite 16-bit components. Separate local checks executed the original guest loops inside Chromium against the same reference arithmetic. All bytes matched. Guest code and private traces are excluded from this package.

A diagnostic run before the final presentation change logged instruction counts at input, at the first and last matched layer commands and at the final swap. Across three Clock round trips the worker executed 279–369 million instructions before the first opening command and 248–257 million before the first closing command. No compute shader finished in either initial interval. After the last opening command the guest executed another 1.52–2.30 billion instructions before the Clock surface was ready. This separates two different opportunities for improvement. The first is CPU execution and synchronization before a layer can move. The second is translating more of the drawing that produces the app's own image.

Across the six cycles, the estimated median instruction counts were 2.28 billion for Clock and 1.88 billion for Home. This includes other guest tasks. The timing check in `app/measure.mjs` reports the delay before visible motion and the wait after the last animated frame separately.

### Previous ARM64 and interaction results

In the previous build, two fresh Chromium sessions ran three Clock round trips each. Both used the same four-worker Wasm engine, hardware WebGPU, a 640 × 1384 display and a saved Home Screen with Clock suspended. Both runs used that release HTML with the standard measurement script. A separate control used the same conditions with the preceding build. They measure app reopening from a checkpoint. Other apps and first launches may take longer.

Only a matching guest image ends each action. Response means the first visible motion of the matching layer. The gaps are the longest intervals between changed animation frames. The rates exclude waiting for the first layer and the subsequent guest swap.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A1 | 7.281 s | 5.145 s | 2325 ms | 1185 ms | 60.00 | 60.01 | 22.1 ms | 18.8 ms |
| A2 | 5.011 s | 5.168 s | 1536 ms | 1202 ms | 60.08 | 59.59 | 17.7 ms | 32.5 ms |
| A3 | 5.701 s | 3.869 s | 1419 ms | 1385 ms | 59.99 | 60.08 | 17.8 ms | 19.9 ms |
| B1 | 7.312 s | 5.729 s | 2618 ms | 1200 ms | 59.45 | 60.03 | 33.9 ms | 23.2 ms |
| B2 | 4.812 s | 3.960 s | 1465 ms | 1403 ms | 60.02 | 60.08 | 17.8 ms | 21.5 ms |
| B3 | 5.074 s | 3.707 s | 1619 ms | 1302 ms | 60.07 | 60.07 | 17.7 ms | 38.0 ms |
| Median | 5.387 s | 4.553 s | 1577 ms | 1252 ms | 60.01 | 60.05 | 17.8 ms | 22.4 ms |

Across both runs, 8 of 12 animations passed both the 60 FPS and 25 ms checks before rounding. The median time between the first and last layer draws was 1.25 seconds while opening and 2.04 seconds while closing. After the last layer draw, Clock still took a median 2.60 seconds to appear and Home took 1.24 seconds. These medians are computed independently. High frame rates during motion do not establish that the app accepts input at that rate.

The guest visibly dimmed the Clock icon on 3 of the six taps. The three delays were 259 ms, 618 ms and 261 ms. This separate signal does not count toward the animation test. From the worker posting a direct swap to GPU completion, run A recorded 97 frames with a median of 3.26 ms and a 95th percentile of 4.96 ms. Run B recorded 86 frames with a median of 3.23 ms and a 95th percentile of 15.26 ms.

In a separate three-cycle run the release passed the earlier target, with median times of 4.824 s for Clock and 5.207 s for Home. With the busier Interactive checkpoint a single round trip took 12.318 s and 14.561 s respectively. That run exercised all six WebGPU rendering paths on 3,489,095 pixels. A 30-event drag test measured a median 0.97 ms for the browser to hand off input to the worker. That figure excludes guest processing and drawing.

Immediately before run B, the same test with the preceding build had medians of 6.169 s for Clock and 4.910 s for Home. Run B had medians of 5.074 s and 3.960 s. Three cycles in each session and the wide variation between cycles leave the effect on end-to-end latency uncertain. Longer intervals between CPU worker synchronizations did not consistently improve interactions, so the existing interval stays in use.

In a separate Chromium comparison the new decoded instruction cache and half-precision helpers reduced the time for 65,536 iterations of an ARM64 conversion, multiply-add and divide loop from 22.4 ms to 4.8 ms. The repeated-lane FP16 reciprocal square root loop went from 5.9 ms to 4.1 ms. The loop tests check the results, including the inexact flag after division. The larger suite compared 253,952 half divisions against the interpreter, including rounding at the smallest normal and largest finite values.

A separate profiling run sampled 2.6 seconds beginning around the tap. Of the sampled non-idle time, only about 0.1% was in the previously identified QuartzCore rendering address range. The rest included ordinary guest code, kernel work, dispatch and translation. This sample covers a subset of graphics routines. It suggests investigating the path from input through SpringBoard and backboardd before the first animation transaction.

Validation passed for 417 Rust library and system tests, 42 native JIT tests and 28 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored. The display checks exercised WebGPU and software fallback. The pixel comparisons covered 1,048,295 source-over pixels, all 65,536 pairs of 8-bit interpolation weights and 63,488 finite half conversions. The interaction test saw only the one loopback page request and the original guest files kept their timestamps.

### Previous settled Home Screen and WebGPU layers

On this Mac the settled checkpoint met the earlier interaction targets in three successive cycles in one newly started Chromium process. The test used the compact 640 × 1384 display, four ARM64 cores and hardware WebGPU. The page resumed the same guest for all three cycles. It waited two seconds after the first Home frame, then four seconds between actions. The thresholds are below 10 seconds for each action and at least 15 FPS for each layer animation.

| Cycle | Reopen Clock | Swipe Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 7.791 s | 7.007 s | 49.5 FPS | 33.6 FPS | 0.534 s |
| 2 | 5.738 s | 6.404 s | 54.5 FPS | 27.7 FPS | 0.551 s |
| 3 | 4.565 s | 6.375 s | 57.4 FPS | 27.4 FPS | 0.466 s |
| Median | 5.738 s | 6.404 s | 54.5 FPS | 27.7 FPS | 0.534 s |

Only an actual guest image matching the World Clock view or the Home grid can end an action. The WebGPU rate counts distinct canvas samples between the first and last layer draws. The guest itself renders fewer frames. In cycle 1 the first visible motion took 3.38 seconds after tapping and 1.27 seconds after swiping. The final Home frame arrived 3.51 seconds after the last interpolated draw. Across the three cycles the worker forwarded 103 direct swaps. Median time from the worker post to GPU completion was 1.90 ms. In a separate fresh launcher session, captures confirmed the correct screens at 7.421 and 7.020 seconds, with layer rates of 50.2 and 28.6 FPS.

The guest finished a burst of widget activity before the save. In a separate Chromium session we resumed Home, left the guest running for 168 seconds, opened Clock, swiped Home and saved again after another 6.2 seconds. That first round trip took 8.524 and 7.030 seconds. Nothing in the launcher replays those actions. The private TAB3 save is 1,645,331,782 bytes. The base images are unchanged. Timings depend on the guest state, the browser, and the host. This measures a suspended Clock app. Cold launches, arbitrary apps and a fresh system boot have different costs. An earlier build lost a CPU worker in a longer idle experiment after about 12½ minutes. The cause was not established. Save a private checkpoint before leaving a session running unattended.

The release also passed the full graphics coverage test using the busier Interactive save. That run sent 492 RenderBox matrices, eight vImage half expansions and five packing operations to WebGPU. It took 13.636 seconds to reopen Clock and 16.365 seconds to return Home. Other CPU tests ran concurrently with this coverage check. It demonstrates the extra image operations and shows that the performance thresholds do not apply to every guest state.

In isolated Chromium CPU tests, the earlier and final builds both verified the exact output of 65,536 iterations per sample. The cold integer loop took 9.6 and 8.2 ms. The two-lane FP32 reciprocal square root estimate used in QuartzCore took 24.0 and 2.3 ms. Invalidating an adjacent page in a loop caused one slow load, down from 65,528. Invalidating the actual data page still caused 65,528 slow loads. The kernel copy test ran 160,000 groups of 16 copies across two alternating table bases. Slow loads and stores each fell from 160,000 to two. The emulator checked the complete sum of the 2,560,000 copied values. These CPU figures cannot isolate how much of the Clock speedup came from the code changes and how much came from the quieter guest.

Validation covered 424 Rust CPU, JIT, MMU, platform, machine and system tests plus 42 separate native JIT tests. A standalone benchmark marked ignored by the native suite was skipped. All 23 app tests passed, including large disk overlays. Browser checks included the hardware WebGPU kernels, separate window and background motion, device loss, software fallback, unchanged base-file timestamps and one local HTTP request.

### Earlier browser build with indexed address invalidation

The following measurements use a fresh Chromium process, four WebAssembly cores and the same local Interactive checkpoint at 640 × 1384. Clock is suspended in this checkpoint. The two timing targets require new guest pixels less than ten seconds after each action. The animation test measures distinct WebGPU layer images between the first and last layer draws, including any pauses between them. The 15 FPS target applies in both directions. A normal guest frame still ends the layer presentation.

| Test | Reopen Clock | Swipe Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| Screen capture | 14.905 s | 17.213 s | 51.2 FPS | 15.8 FPS | 3.950 s |
| Integration run | 15.767 s | 17.201 s | Unmeasured | Unmeasured | Unmeasured |
| Launcher performance check | 13.947 s | 9.042 s | 54.3 FPS | 25.7 FPS | 2.085 s |

In the launcher check the return and both layer rates met their thresholds. Reopening Clock still exceeded ten seconds. The median of the three runs was 14.905 s to Clock and 17.201 s to Home. These samples do not establish a repeatable sub-ten-second return. All three used the original four-core Interactive checkpoint.

The screen capture recorded 577 RenderBox color-matrix submissions, 20 new SwapEnd frames and a 1.97 ms median from worker submission to completed GPU presentation. The first opening motion started 6.52 s after the tap and closing motion started 2.12 s after the swipe. The Clock capture shows that some tab labels are clipped. The guest also terminated a Stocks widget process during this run.

A separate three-cycle test kept one browser process and guest running. It used the same checkpoint and a four-second pause on Home between trials. Median reopening took 16.678 s and returning took 15.123 s. About 8.5 to 11.8 billion instructions ran across all four guest cores between a tap and the first matching Clock frame. The total includes background services.

| Cycle | Reopen Clock | Swipe Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 16.678 s | 10.516 s | 57.0 FPS | 20.2 FPS | 2.868 s |
| 2 | 18.654 s | 15.123 s | 55.2 FPS | 18.0 FPS | 2.867 s |
| 3 | 14.951 s | 17.616 s | 57.6 FPS | 15.9 FPS | 4.217 s |

A longer idle period did not reliably reduce work. A separate checkpoint made after the icon service settled restored correctly but took 27.805 s to reopen Clock and 23.905 s to return. The launcher does not use this checkpoint.

The isolated page-invalidation test executes 65,536 ARM64 TLBI instructions per timed sample. The median of seven samples fell from 32.3 ms before the memory-management changes to 12.8 ms in this build. A separate randomized CPU test compares the indexed lookup with a full scan across 8,192 operations including block mappings, address spaces and snapshot restore. The threaded browser build allocates 1.5 MiB more jump-cache storage per core than the original 32,768-entry configuration, plus indexing overhead.

### Earlier RenderBox and ARM64 tests

These are two measurements of the same HTML in separate Chromium processes with the four-core Interactive checkpoint at 640 × 1384. Each launch reopens a suspended Clock app. The capture checks the outgoing and incoming screens visually as well as sampling the canvas. The launcher test uses the same input sequence and enforces all the targets in one run.

| Run | Reopen Clock | Return Home | Opening layers | Closing layers | Longest pause during closing |
| --- | ---: | ---: | ---: | ---: | ---: |
| Screen capture | 15.600 s | 18.626 s | 53.7 FPS | 15.9 FPS | 4.218 s |
| Launcher check | 15.542 s | 19.149 s | 52.9 FPS | 11.1 FPS | 5.267 s |

Both runs missed the ten-second target in each direction. Layer rates count distinct canvas samples over the active animation interval. They exclude the delay until motion starts and the time waiting for the final guest frame. In the launcher test the first visible motion took 6.51 seconds on opening and 2.03 seconds on closing. The guest then needed another 6.40 and 9.75 seconds respectively after the last layer draw. The median time from posting a complete SwapEnd frame to GPU completion was 2.00 ms across 18 frames. These are small samples under variable host load.

The capture submitted 575 RenderBox matrices and the launcher run submitted 532. A submission can still fall back to Wasm. A separate instrumented session checked 402,472 live pixels in 57 jobs against the ARM64 reference with no differences. Another diagnostic left the original PACGA signal path enabled and compared 87,674 completed guest results with the fast implementation. All matched. Diagnostics recorded aggregate counts and are absent from this build.

The browser ARM64 test runs 65,536 iterations of an FP16 reciprocal square root refinement. The median of seven timed samples fell from 39.5 ms in the previous release to 5.5 ms with the helper. The same test checks both output vectors. This measures a short instruction sequence in isolation. It does not predict an equivalent app launch improvement.

### Earlier Core Animation and kernel work

This experiment uses the warmed Home checkpoint with a suspended Clock app, the compact display, four ARM64 workers and fresh desktop Chromium processes. Each run taps the same Clock icon and waits four seconds after a readable World Clock frame before using Swipe up. The timing starts at input. The first matching new guest surface after GPU completion ends it. The launch screen and interpolated frames cannot complete either measurement.

The isolated kernel-mode test checks a sequence of eight paired integer stores, four vector loads, four vector stores and eight paired integer loads. It verifies all 16 output registers both within one page and with the loads or stores crossing a page boundary. On this Mac the median time per 65,536 iterations was 2.7 ms before pair grouping and 1.1 ms with grouping. The measurements used eight timed samples per build. This loop covers just one portion of the emulated workload.

The following measurements used the release HTML. The animation rates count different hashes of a downsampled canvas from the first to the last GPU-completed layer draw during the interaction. They can include long pauses between stages of a gesture. They exclude the wait for the first layer update and for the final guest frame. They are neither guest FPS nor a measurement of every frame reaching the physical display. Readbacks introduce overhead.

| Run | Reopen Clock | Return Home | Opening layers | Closing layers |
| --- | ---: | ---: | ---: | ---: |
| Screen capture | 23.531 s | 39.103 s | 47.6 FPS | 9.3 FPS |
| Launcher check | 58.850 s | 38.656 s | No matching animation | 29.0 FPS |

For the first run, motion began 11.69 seconds after the tap and 3.82 seconds after Swipe up. The compositor showed 123 distinct opening frames over 2.56 seconds. During the return it showed 149 over 15.90 seconds, with a gap of 11.73 seconds. The finished guest display arrived about 19.4 seconds after the last of those frames. Median SwapEnd transport and presentation took 2.58 ms. The launcher check under heavy CPU contention produced no extra opening frames. It recorded 117 distinct closing frames with a maximum gap of 0.57 seconds. The first appeared 20.65 seconds after the swipe. The targets of under 10 seconds per interaction and 15 FPS in both directions have not been reached together.

The build passed 412 Rust tests and 20 component tests. In Chromium, the launch and return checks classify the new guest surfaces independently of the layer pass. The test checks input-file timestamps and restricts page traffic to the loopback document. The display tests also cover the transition to Canvas on device loss, cancelling motion on a swap and reduced motion.

The earlier build had medians of 21.518 s for Clock and 25.406 s for Home in separate tests. The one-minute host load average was about 20 during the first run and exceeded 80 during the launcher run on a Mac with 16 logical CPUs. A separate compilation on the Mac was active during part of testing. The measurements do not establish an end-to-end speedup or a sustained frame rate. A separate trial of a scheduler that slowed other virtual cores took 47.5 s to return Home, so that policy is excluded.

An earlier diagnostic run without the range index visited roughly 304 million software TLB entries on the sampled core. A run with the index visited about 18 million. A comparison of the banked and single kernel caches showed roughly 2 million versus 24 million evictions on root switches. These counters cover different runs with different amounts of guest work. They describe the cache mechanisms and cannot predict app latency.

### Earlier browser graphics comparison

The previous build, the initial QuartzCore translation and the release with row reuse all ran in fresh Chromium processes on the same Apple Silicon Mac. All trials used four Wasm CPU workers, WebGPU at 640 × 1384 and the same private checkpoint. Clock had run before the save. Times start at the tap or swipe and end at GPU queue completion for the first matching guest frame. The four-second hold before the swipe is excluded.

The first two builds ran in pairs. The earlier build ran first in trials 1 and 3. The last three trials measured the release separately, after revising the sampler. Trial 3 of the release used the packaged launcher logic and captured both screens. Each run used one local page request. Only one benchmark guest ran at a time.

| Trial | Previous Clock | Previous Home | Initial Clock | Initial Home | Release Clock | Release Home |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 21.77 s | 25.42 s | 21.49 s | 26.76 s | 23.76 s | 25.41 s |
| 2 | 24.78 s | 12.96 s | 20.93 s | 25.39 s | 21.52 s | 26.45 s |
| 3 | 22.23 s | 23.82 s | 19.98 s | 28.03 s | 21.27 s | 24.78 s |
| Median | 22.23 s | 23.82 s | 20.93 s | 26.76 s | 21.52 s | 25.41 s |

The median wait to reopen Clock was 3.2% shorter than before this graphics change. The wait to return Home was 6.7% longer. The large spread, the small sample and the separate follow-up runs limit what can be inferred about real-world speed. Neither interaction is close to real time. These results cover a warm app and a single swipe, with no cold-launch estimate.

| Trial | Previous GPU pixels | Release GPU pixels | Release pixels from cache | Release swap delivery, median |
| --- | ---: | ---: | ---: | ---: |
| 1 | 7,550 | 57,968 | 15,112,932 | 1.83 ms |
| 2 | 6,053 | 61,417 | 14,730,021 | 1.85 ms |
| 3 | 6,829 | 59,944 | 11,337,784 | 1.87 ms |
| Median | 6,829 | 59,944 | 14,730,021 | 1.85 ms |

GPU pixels count completed WebGPU image operations, excluding display presentation. Each draw counts its output samples, including repeated draws at the same location. The cache column is the last available worker sample and counts only outputs copied from verified previous GPU results. Most small draws ran in Wasm. Swap delivery measures the interval from a worker posting the finished surface to GPU queue completion. It excludes time spent waiting for the guest to produce the surface.

### QuartzCore and vImage checks

The graphics test runs the real shared-buffer protocol from two browser workers. It compares color and mask spans with an independent weighted-sum reference, checks all 63,488 finite half encodings and checks conversion at all halfway values between adjacent finite halves of either sign. It also covers oversized and unknown jobs, GPU channel shutdown and timeout recovery.

The isolated Wasm tests verify 1,048,295 source-over pixels, all 65,536 pairs of interpolation weights, half conversion, rounding and exception handling. In 2,520 generated spans with forward, reverse and clamped coordinates, the two-row sampler made 979,550 source reads for 3,924,000 neighbor pairs. All sampled bytes matched uncached reads. This is a count of fetch calls in a test workload. It does not measure application latency.

An instrumented development build sampled 1,578 calls during a Clock round trip. It computed the translated result, let the original ARM64 routine write the destination and compared the result and floating-point status on return. All 1,096,572 bytes and all sampled status values matched. The workload exercised five of the six QuartzCore routines and the new vImage pack operation. Separately, a browser test compared all six original QuartzCore routines with WebGPU on 24 generated spans, including affine masks. Every byte matched. These local comparisons used the prepared system's routines. No guest code is distributed with the tests.

### Earlier ARM64 JIT comparison

Each pair ran the previous direct graphics build first and this JIT build second, one at a time in fresh Chromium processes on the same Apple Silicon Mac. Both restored the same four-core Home Screen checkpoint at 640 × 1384. Clock had run before the save. The timer stops at the first matching guest frame after WebGPU queue completion. It excludes the four-second hold before the swipe. Each run required a live SwapEnd surface, both vImage command types, unchanged input modification times and only the initial local page request.

| Pair | Previous Clock | Previous Home | New Clock | New Home |
| --- | ---: | ---: | ---: | ---: |
| 1 | 26.86 s | 28.51 s | 27.96 s | 31.69 s |
| 2 | 29.59 s | 28.11 s | 23.39 s | 18.68 s |
| 3 | 24.52 s | 29.95 s | 25.77 s | 25.90 s |
| Median | 26.86 s | 28.51 s | 25.77 s | 25.90 s |

Median waits fell by 4.1% for reopening Clock and 9.2% for swiping back Home. These are small-sample observations. The new build was slower on both operations in the first pair and slower for Clock in the third. The workloads are still far from real time. These measurements do not predict the first launch of a new app. On the new build, the three median times for delivering a posted swap to the GPU were 2.04, 2.00 and 1.86 ms. They exclude the work iOS does before it posts the frame.

The isolated ARM64 test changes TTBR0 between groups of 16 stores and loads. It retires 16,000,005 guest instructions in the single-core browser engine and checks the final PC, loop counter, values and sum. In a paired run, both versions returned the correct values. Each type of slow memory callback fell from 2,559,985 to 160,000. Median elapsed time per two million instructions over seven timed samples fell from 22.0 to 5.5 ms. This measures a tight copy loop. Real launches also involve many other guest services, scheduling and software rendering.

A separate drag test sent 30 events on each build. Median browser-to-worker handoff was 0.245 ms before and 0.300 ms after. This interval ends before iOS processes the gesture. An additional check using the one-shot launcher restored a Home frame in 5.34 seconds. A separate launcher round trip reached Clock in 22.54 seconds and Home in 25.11 seconds, with a 1.85 ms median delivery time across 25 direct swaps. These checks are outside the paired comparison.

### Earlier direct graphics measurements

The guest still takes tens of seconds to open an app and return Home. This test shows that the new commands work. It does not establish a consistent end-to-end speedup. The previous build and release build used the same private four-core checkpoint and display size on the same Mac, each in a fresh Chromium process.

| Trial | Reopen World Clock | Swipe back to Home |
| --- | ---: | ---: |
| Previous WebGPU display | 30.5 s | 30.7 s |
| Direct graphics, visual check | 27.1 s | 33.3 s |
| Direct graphics, launcher check | 23.9 s | 25.3 s |
| Direct graphics, delivery measurement | 24.9 s | 25.6 s |

During the visual check, the first Home image came over the guest panel in 6.0 seconds. The following 26 swaps reached WebGPU directly, with zero reported panel fallbacks. At the end of the run the guest had used 22 GPU compute calls and 316,757 local Wasm image operations. The two vImage operations were typically narrow strips. The GPU handled every direct swap, while synchronous image readbacks were too costly for most strips.

In the delivery measurement, the median from posting a direct swap in the VM worker to GPU queue completion was 1.91 ms across 20 frames, with a 95th percentile of 3.35 ms. This includes the worker-to-page handoff, upload, shader, test instrumentation and completion callback. It excludes the guest’s drawing work, copying the guest surface into the packet, waiting for the worker to forward it and monitor scanout. This timing is only the last stage of the frame.

Background activity, app state and guest scheduling cause substantial variability. An earlier display-only prototype reached Clock in 21.7 seconds and returned in 24.9 seconds. Development runs with compute translation ranged from 28.1 to 35.8 seconds for Clock and 28.2 to 41.0 seconds for Home. One of those runs overlapped a build. Use repeated trials to evaluate any proposed improvement.

The Clock test opens a previously launched app from the compact Home Screen. Each trial starts a fresh Chromium process, restores the same four-core checkpoint and taps the Clock icon. It waits for the readable World Clock frame, waits four seconds, then sends a timed swipe up. The timing ends when a frame matches the target colors. The GPU test also waits for completion of the submitted GPU work. Display scanout is outside the measurement. Earlier experimental builds included one run that stayed on the Home Screen after the tap. Host load, guest services and compilation can change results substantially.

The browser graphics tests compare GPU results against a reference for 295,696 source-over pixels across two workers and all 63,488 finite half values per worker. They also check odd input lengths, an unavailable or stalled GPU, padded BGRA and half-float images, screen resizing and device loss. A separate local comparison of the Wasm routines covered 1,048,295 pixels across 16 widths, including saturation flags and row tails, and every finite half value.

### Earlier ARM64 measurements

The preceding build used WebGPU for presentation. Across three previous trials, Clock opened in 23.8–25.3 seconds and Home returned in 25.2–29.9 seconds. Background workload varied across sessions.

In a separate threaded Chromium test, 262,144 atomic increments followed by a short spin produced the correct counter in both builds. The previous engine ran 737,808 instructions in the JIT and took 96.8 ms. The revised engine ran 999,935 in the JIT and took 8.6 ms. These timings cover one run each. The single-core register loop also verified the vector-base alignment mask and the read-back values of the fault registers. These isolated loops exercise the changed code paths. They cannot predict the speedup for an iOS application.

### Earlier interactive tests

The interactive build is still much slower than a physical phone. These are elapsed times from a local four-core Chromium test with a single active guest. Each build started in a fresh browser from the same saved Home Screen. Clock had previously been opened and sent to the background. The original build used a copy with the new translation hints removed. The saved machine bytes and disk pages were verified identical.

| Event | Earlier build | Interactive build |
| --- | ---: | ---: |
| Restore to first Home frame | 5.1 s | 5.1–5.3 s |
| Tap to readable World Clock | 35.2 s | 26.2–26.5 s |
| Swipe up to Home grid | 44.6 s | 24.9–33.1 s |

A separate out-and-back drag produced 30 pointer events per build. The median time from the browser posting an input message to its receipt in the emulator worker fell from 30.84 ms to about 0.3 ms. This measures a single part of the input path. It excludes guest input processing, rendering and presentation.

The app timings use the first matching guest frame painted on the canvas. Clock's black or white launch screen does not count. The Home frame is the point at which the app grid is visible again. Browser scheduling, guest load and JIT warmup can change these times considerably. The earlier column shows one run. The interactive column shows the range over two runs. Background CPU load was not controlled. The guest still has to execute billions of ARM instructions, handle virtual memory and draw the screen in software.

Using the original Home checkpoint, with Clock unopened, the same full-brightness World Clock frame took 104 seconds in the earlier build and 76 seconds in the interactive build. The earlier test overlapped other benchmark work, so these two values only illustrate first-launch cost. Settings, which had not been opened in the warmed checkpoint, first showed its title and account panel 72 seconds after tapping. Text wrapped heavily and overlapped the search field on this compact screen. Opening an app before saving the new checkpoint can improve its next launch. Other apps can take longer or fail to launch. A checkpoint keeps the state of all apps at the time of saving. The base system files are unchanged.

### Cold boot and previous boot tests

A development build with the startup changes reached the compact Home Screen from disk in about nine minutes on this Mac. The browser displayed the Lock Screen after a wake event and accepted a swipe. Some icons were still placeholders. This was a separate run before the last graphics changes. Its one page request and unchanged disk modification times were verified on shutdown. The earlier interactive measurements used the settled compact checkpoint.


Local tests used Carryseed 0.1.5 with a prepared iPhone OS 27.2.1 system (24B156), an Apple Silicon Mac and desktop Chromium. In compact mode, a four-core run produced the first live frame after about 162 seconds. The earlier single-core build took about 290 seconds. Restoring the four-core boot logo from a 769 MiB checkpoint took 5–8 seconds in separate tests. Both tuning runs reached the Lock Screen. After waking and swiping up, the continuous four-core cold run reached the first Home Screen in about 44 minutes, including manual checks and saves. A fresh browser restored the first 1.6 GiB Home Screen checkpoint in about nine seconds. Some icons were still loading at that point. All 15 app icons and all four dock icons were visible by minute 58. A 1.84 GiB private checkpoint of this fully drawn Home Screen restored its first frame in 6.5 seconds using the Mac launcher. In a separate restored run, a tap on Clock opened World Clock in roughly two and a half minutes. The compact screen can clip text or controls. On a separate Lock Screen checkpoint the Swipe up control took about two minutes to show the grid under load. These are elapsed times on one machine. Guest time can advance far more slowly.

The two iOS tools exited with code 0. The browser check verified the originals' modification times, drag and drop, pause and resume, zero HTTP requests in file mode and one in launcher mode. The stress test exercised 576 MiB of private writes. The live guest reached 591 MiB and kept running. The tests used real browser execution throughout. Separate offline QEMU/HVF diagnostics compared timing and icon loading in temporary overlays. No native VM, native snapshot or display stream participates in the browser app.

On the old compact display the Weather and Calendar widgets can be blank or unavailable and some Clock labels are clipped. The standard guest has no Metal device, Internet bridge, audio playback, raw IPSW importer or IPA installer. The CPU implements a subset of later ARM extensions and approximates address authentication for Carryseed's key-disabled configuration. Individual services can fail. The serial console helps distinguish service startup, a listening display and a guest crash.

## Build and test

Rebuilding the bundled guest tools requires Xcode with the iPhoneOS SDK (tested with 27.3), Python 3, LLVM clang and lld. Set LINUX_CLANG to the LLVM clang executable if it is outside /opt/homebrew/opt/llvm/bin and put ld.lld on PATH. The distributed HTML already contains the guest tools.

This build uses Node 24, npm and the Rust nightly of 2026-10-25 with rust-src. The included build script overrides the older upstream toolchain pin. In the extracted directory run

```sh
rustup toolchain install nightly-2026-10-25 --profile minimal --component rust-src
LARGE=1 ./build.sh
```

This creates Tabphone.html beside the launcher and runs the component tests. LARGE enables the optional capacity test. Run `node app/check-pixels.mjs` to test the Wasm graphics routines without a guest or GPU. It builds an isolated test module under `Vetro/target` with the same Rust toolchain. The additional browser test uses a local Chromium executable and a directory with the three input filenames.

```sh
export CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node app/check-display.mjs
node app/check-glass.mjs
# Optional, requires a compatible local library
node app/check-metal.mjs /path/to/inputs/data.img
node app/check-mps.mjs /path/to/inputs/data.img
node app/check-siri.mjs /path/to/inputs/data.img
node app/check-maps.mjs /path/to/inputs/data.img
node app/check-fixed.mjs /path/to/inputs/data.img
node app/check-surface.mjs /path/to/inputs/data.img
node app/check-blur.mjs /path/to/inputs/data.img
node app/check-guest-metal.mjs Tabphone.html /path/to/inputs
node app/check-layout.mjs Tabphone.html
node app/check-cadence.mjs
node app/check-arm64.mjs Tabphone.html
node app/check-regions.mjs Tabphone.html
node app/check-browser.mjs Tabphone.html /path/to/inputs
```

For a system compositor test, set `METAL_BOOT=1 OBSERVE=48` when running `app/check-guest-metal.mjs` with the one-shot launcher URL and the three input files. Each observation allows five seconds. The check requires a fresh system pipeline and a completed shared write after launchd. Use `CAPTURE=/path/to/frame.png` to inspect the displayed image. Add `LONG_BOOT=1` to keep observing through the full interval even after the first frame. With `WAKE_DISPLAY=1` the test presses Wake when the display goes to sleep and tries a swipe 25 seconds later if the display is connected. Use `STRICT_METAL=1` to fail on a rejected command or pipeline during observation. A frame by itself does not establish that the system reached Home.

For the stock 24B156 layout, run `CHECK_HOME=1 node app/check-guest-metal.mjs "$url" /path/to/inputs` with a fresh one-shot URL. This mode includes the full cold boot, wakes the screen, swipes up and checks the rendered dock, icons and wallpaper along with both distance-texture and analytical glass backgrounds after launchd. A separate foreground program is only requested in some frames. Set `CHECK_SETTINGS=1` instead to continue by opening Settings, scrolling and opening Control Center. That mode waits up to 420 observations and requires additional glass draws, the Settings title and icons, and the Control Center sliders and play symbol. Set `CAPTURE` to a local PNG path to save screenshots. It fails on rejected pipelines. Set `OBSERVE` to change the default 300 observations. Layout changes or a different wallpaper can cause a false negative. The landmark check is only part of the test suite.

Set `CHECK_CLOCK=1` for a separate fresh boot. The test opens Clock, checks the World Clock tab and first time, switches to Stopwatch and requires a subsequent QuartzCore foreground draw plus the stopped digits and Start button. Use a new launcher URL per test. Both app tests assume the default Home icon positions. `CAPTURE=/path/to/screen.png` saves the latest view and a separate screenshot at each verified stage.

BOOT=1 waits for launchd, FRAME=1 waits for a guest frame and RESUME=/path/to/Tabphone.tps tests restoring. For parallel execution use the one-shot localhost URL printed by `./Open\ Tabphone.command --serve-test` as the first argument within 60 seconds. The automated test checks pixel delivery. Determining the content of a frame requires visual verification.

The layout check uses synthetic frames with the packaged HTML. It checks display proportions, the physical bezel, pointer coordinates, default resolution and switching back from a saved session. The region test runs a graph of branches across 1,024 ARM64 code pages. Pass two HTML paths to compare builds. It verifies register values and reports first and third circuit times.

Use METAL=1 together with GLASS=1, BACKDROP=1 and MATERIALS=1 to verify translated Home Screen and Control Center draws in the restore test. The display and glass checks require a hardware WebGPU adapter. The glass check uses generated surfaces to verify changing colors, preserved icons, redraws, toggling, shader failure and device loss. For a live Home Screen with a visible dock and Search, add GLASS=1 and WEBGPU=1 to the FRAME=1 restore test to check the switch. Add BACKDROP=1 to pull down Control Center, verify active backdrop cells, then check device loss. Add MATERIALS=1 to require the early WebGPU backdrop and module profiles from a 24B156 session. This test assumes an unlocked iPhone Home Screen and a hardware WebGPU adapter. The pixel tests cover all luma weight pairs, packed modulation, masked blending, every finite half-precision component and additional rows of different widths. For the compute comparison, use a fresh launcher URL and run `node app/check-blend.mjs "$LOOPBACK_URL"`. For the RenderBox test, run `node app/check-matrix.mjs "$LOOPBACK_URL"` with another fresh URL and stable Rust installed. It builds a test oracle from Vetro’s ARM floating-point model and compares GPU output words and per-pixel flags. Run `node app/check-tint.mjs "$LOOPBACK_URL"` on another fresh URL to check the BGRA8 transform and its retry path. With another fresh URL, run `node app/check-merge.mjs "$LOOPBACK_URL"` to compare 262,144 merge output words and all 65,536 luma weight pairs with CPU references. These checks use generated data only.

The ARM64 check uses the single-core browser engine. The vector fill test checks the two distinct lanes, guard bytes, counter and carry. The fixed-point tests cover contiguous and overlapping rows, a page crossing, fractional steps, signed coordinate wraparound and nine instruction budget cuts. It exercises two independently skipped register blocks and cross-page zero tests with and without live SIMD registers. It stops a counted loop inside a multi-block region at seven consecutive instructions and checks each register and PC against its expected value. It follows linked nodes on both distinct and conflicting virtual pages, using scalar, paired and vector transfers. It runs nested calls with register and stack saves across three code pages, including instruction budget exits. It exercises conditional register updates and passes flags through four translated regions. It checks 32 successive instruction pages under matching and unrelated ASID invalidations. It also includes mixed integer and SIMD transfers with writeback, PC-relative SIMD loads, cold and translated integer flag operations, inverse square root estimates and a pair of kernel tests that invalidate the current page or its neighbor. It verifies exception registers and the exact sum of 2,560,000 copy operations with repeated TTBR0 changes. To verify the threaded atomic path without guest files, run the launcher with `--serve-test` and pass the printed URL to `node app/check-atomics.mjs "$LOOPBACK_URL"`. The test uses a memory page accessed only by LDADD, checks for exactly 262,144 increments and reports the number of instructions run by the JIT. A second program checks read-only, write-only and combined cache conflicts and an exclusive update. It verifies all eight memory locations and the number of helper calls. For the Rust system tests, run the following from `Vetro`. The system probe checks the interpreter and JIT against the bundled QEMU reference, with the exact ID word adjusted for Tabphone’s existing LSE extension. It also compares branch outcomes, instruction counts and exception registers.

```sh
export RUSTUP_TOOLCHAIN=nightly-2026-10-25
cargo test --locked -p vetro-isa-tests --test system_probe
cargo test --locked --release -p vetro-machine --test hot_hint
cargo test --locked -p vetro-machine --lib -- worker_hint workers_return cold_fetch shape::tests merge::tests composite::
cargo test --locked -p vetro-cpu --lib plain_register_steps
cargo test --locked --release -p vetro-jit-native --test sys_parity -- mixed_runs tlbi_forgets_grouped conditional_registers nested_link_and_stack second_way_observes nested_branches conflicting_atomics sparse_blocks sampling_preserves vector_fill_preserves
```

For the native iPhone test, check that Clock is at 60% of the width and 46% of the height. The older compact benchmark expects Clock at 60% of the width and 42% of the height. The test taps there, looks for the dark World Clock view, waits four seconds and sends Swipe up. It identifies frame candidates by pixel colors specific to this layout. A different app, wallpaper, icon position, appearance or system version can invalidate the result. Inspect the screen separately when adapting the test. The timer for the worker message is independent of the framebuffer measurements. The test does not save guest images or a checkpoint.

```sh
node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

For a separate checkpoint test, set `RESAVE=1 WEBGPU=1` on the same command with the four-core compact Home Screen. After the round trip, the test downloads the checkpoint into a new private temporary directory, checks its sorted nine-byte hint records, stops the VM, selects the three system files with the new checkpoint and repeats the interaction. Allow space for the browser download and a temporary copy. The test removes its copy when finished and leaves the input files unchanged.

Run the stricter timing check on the settled checkpoint with a fresh launcher URL. It currently reports failures.

```sh
REALTIME=1 WEBGPU=1 CYCLES=3 node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

This checks all three cycles, including the first after resume. The first matching layer change must affect at least 20 sampled pixels outside the status and gesture bars and finish in under 250 ms. A darkening confined to the Clock icon is recorded separately when visible. A matching motion command must be posted after the input. Only a direct guest swap posted after input and matching the destination can finish the two-second reopen or one-second return. The worker and GPU timing breakdown uses the same browser time origin for the input, worker posts and queue completions. The animation test requires at least 60 distinct frames per second with no gap over 25 ms between changed samples. The test samples a downscaled canvas on GPU queue completion. It cannot verify physical display scanout. Look at the reported first and last delays as well as the rate between them.

Use `DRAG_HOME=1` with the stricter check to replace the Swipe up button with a bottom-edge pointer stroke on the display. This starts the Home timer at first contact, before the twelve moves and release. Keep the two input methods separate when comparing builds.

To check the previous milestone, start another fresh launcher URL.

```sh
MILESTONE=1 WEBGPU=1 CYCLES=3 node app/measure.mjs "$LOOPBACK_URL" /path/to/inputs /path/to/Tabphone.tps
```

This checks both interaction times, both layer frame rates, WebGPU, delivery of direct swaps and GPU source-over work. For additional graphics coverage run `DIRECT=1 WEBGPU=1 RENDER=1 MATRIX=1 CORNERS=1 TINT=1 HALF_SPANS=1 MERGES=1` on the earlier Interactive checkpoint. It exercises more effects. For example, a settled run passed the timing thresholds in 7.715 and 6.184 seconds but failed the additional coverage check because no half expansion ran on WebGPU. All coverage assertions still apply in that mode.

Add `CYCLES=3` to test three complete round trips in one browser session. The test waits four seconds on Home between taps and reports individual cycles and median wall times. With `MILESTONE=1` every cycle has to meet every target. The guest CPU work estimate uses the nearest previous worker samples and can miss part of the interval. Use a current build to exclude idle core shares. It does not affect the wall-time or frame-rate tests.

Set `LAYERS=1` in the direct WebGPU test to hash 100 × 216 canvas samples and report distinct images, average rate and longest gap from first to last GPU completion separately for opening and closing. The test checks for at least 15 FPS in both directions. Readbacks add work. A missed layer match or long pause can fail this optional performance test.

Set `COMPOSITE=1` to require both color modulation and masked blending in the worker counters. Set `LUMA=1` to require brightness-dependent blends and `MERGES=1` to require distance-field merges. With `WEBGPU=1` the test also requires exactly one GPU dispatch per requested table, reuse for live pixels and no local table fallback. Set `CORNERS=1` to check the Wasm corner calculation and repeated rows on a compatible guest. Set `WEBGPU=1` to require the GPU backend. Set `DIRECT=1` for the tested multi-core configuration to also require a live surface ID, GPU submissions for vImage blending and expansion and direct swap delivery. Set `RENDER=1` together with `DIRECT=1` to require WebGPU color resampling, mask sampling and half packing, and to print the most recent cache counters. Set `MATRIX=1` with `DIRECT=1` to additionally require RenderBox matrix submissions. Use `TINT=1` and `HALF_SPANS=1` with `DIRECT=1` to require both additional QuartzCore pipelines. Set `DRAG=1` for the separate pointer handoff test. It sends a continuous drag below the icon grid, then prints the event count and median. Use a fresh loopback URL for each run.

The Vetro directory contains the Rust workspace and JS files used for this build. The separate changes.patch records the modifications against the pinned upstream tree. Application source lives in app. The standalone HTML is assembled by app/build.mjs.

## Attribution

Modified 15 December 2026. Vetro copyright © 2026 Lucian Medrihan (https://github.com/1vcian/Vetro). The emulator and browser integration use AGPL-3.0-only. The independent Wasm shader compiler uses GPL-3.0-or-later. See LICENSE and Vetro/NOTICE. Changes include Core Animation presentation, kernel translation caches, Wasm register passing, large-disk offsets on wasm32, WebGPU image processing and direct IOSurface presentation, per-core translation hints, in-place register transfer, translated exception register accesses, scalar LSE atomics with checked translation refill in the parallel JIT, jump cache indexing, translation hints, prioritized input handling, support for the guest's arm64e execution mode, scalar and vector half-precision floating point, worker-owned virtual disks, multi-core support for these disks, checkpoint streaming and a new browser frontend. See virtual-metal/NOTICE.md and virtual-metal/COPYING for the guest driver, relay, probe and Carryseed compatibility components. The user supplies the runtime kernel and disks. Independent of Apple, Carryseed and iDroid.
