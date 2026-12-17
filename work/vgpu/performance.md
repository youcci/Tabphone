# Tabphone display and performance

For the [verified Experimental Metal cold boot](#browser-performance-with-experimental-metal), open **Open Tabphone.command** and drop only **Image**, **rootfs.img** and **data.img** into Chrome. Choose **System boot**, four cores and **Experimental Metal**. Press **Start**. Press **Wake** if the screen sleeps, then **Swipe up** on the Lock Screen. Allow time for the wallpaper to appear.

For the earlier saved session, use **Open Tabphone.command** and drag the four shortcuts into Chrome. Choose **Resume**. The display header should say **1170 × 2532** on this Mac. The launcher prefers the new private Home Screen checkpoint in the workspace unless you put your own Tabphone.tps beside the app.

[Home Screen](Tabphone-Home.png) · [Second page](Tabphone-Page2.png) · [Clock](Tabphone-Clock.png) · [Control Center over Home](Tabphone-ControlCenter.png) · [Control Center over Clock](Tabphone-ControlCenter-Clock.png) · [Control Center over Settings](Tabphone-ControlCenter-Settings.png)

## Virtual Metal device

[Guest readback test](Tabphone-Metal-test.png) · [Apple logo](Tabphone-Metal-boot.png) · [Experimental Metal Home](Tabphone-Metal-Home.png) · [World Clock](Tabphone-Metal-Clock.png) · [Stopwatch with completed glass draws](Tabphone-Metal-Stopwatch.png) · [Settings](Tabphone-Metal-Settings.png) · [Control Center over Settings](Tabphone-Metal-ControlCenter-Settings.png) · [Control Center over Home](Tabphone-Metal-ControlCenter.png) · [Calculator](Tabphone-Metal-Calculator.png) · [Scientific Calculator menu](Tabphone-Metal-Calculator-Menu.png) · [Selected boot and GPU events](Tabphone-Metal-run.txt)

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

[Timed Home](Tabphone-Timed-Home.png) · [Clock](Tabphone-Timed-Clock.png) · [Stopwatch](Tabphone-Timed-Stopwatch.png) · [Settings](Tabphone-Timed-Settings.png) · [Control Center](Tabphone-Timed-ControlCenter.png) · [Selected test events](Tabphone-Timed-run.txt)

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

## Liquid Glass on the saved system

**Liquid Glass** uses material requests from iOS to prepare browser-rendered glass before Carryseed draws its solid substitute. Use the launcher with a multi-core guest and hardware WebGPU. The switch appears beside the session controls and defaults to on unless the browser requests reduced transparency or forced colors. Turning it off restores the original display.

To see the effect, drag from the top-right edge of the phone past the middle. Allow time for Control Center to open. Try it over both the Home Screen and World Clock. The same 12 controls pick up the colors underneath them. The browser can reuse the early blur where the screen still matches, even when iOS updates a widget elsewhere.

**The new path translates four original QuartzCore background functions.** When glass is enabled, a browser worker reads the framework's Metal library from the attached data disk and translates compatible AIR fragment programs to WGSL in Wasm. WebGPU compiles them once per session. Hover over the Liquid Glass switch to check whether the last frame used a translated pipeline. The HTML and source archive contain no Apple shader libraries or generated shader programs.

**Coverage is partial.** Carryseed's software renderer does not submit Metal command buffers. The browser chooses a function from the detected control shape, supplies an estimated distance field and material parameters, and samples a single filtered backdrop level. The blur, lighting, tint and foreground preservation still use Tabphone's own code. Missing libraries, unsupported functions and devices without WebGPU retain the existing fallback paths. This does not reproduce the entire Apple rendering pipeline.

The restored dock and Search were already solid when the session began. Clock's offscreen tab bar still needed a nearby-color estimate. Some shapes can be missed or misidentified. Unrecognized controls and Canvas keep their original pixels. Gestures and launches can still take seconds.

I tested the native 1170 × 2532 display in four-core Chromium. The dock, Home Screen Search, World Clock bar and selected tab used translated programs. Control Center drew 12 tiles. On the Settings page, iOS emitted glass and backdrop requests, but its floating Search control had no recognized mask and still overlapped the list. These checks cover rendering correctness. They do not measure gesture latency.

A separate WebGPU test translated the library on the same disk. It verified all four pipelines, matching BGRA and RGBA output, color changes on a split background, white levels and preservation of icon and text pixels. Clearing the Metal face color matrix changed a white sample from RGB (250, 253, 255) to (72, 75, 77). The test also checked the fallback for an invalid disk and invalid shader.

## Display sizing

The earlier compact option requested 640 × 1384 pixels at 2×, giving the guest 320 × 692 logical points. Some icons and controls kept their larger sizes. Scaling that whole frame in the browser also scales the existing overlap. The new default leaves the panel choice to the device. It uses 1170 × 2532 pixels at 3× on the tested iPhone, giving iOS 390 × 844 points. The browser now fits the inner screen to the guest aspect ratio with the bezel outside it. Pointer coordinates follow the same image.

In separate four-core Chromium boots from the three local files, the native and reduced displays both reached Home. The optional 780 × 1688 mode asks for the same point dimensions at 2×. The Lock Screen clock and controls still appeared oversized and dock spacing was tight at that scale. Use the original resolution for this image.

At the original resolution a horizontal pointer swipe reached the page with Weather, Stocks, Find My and Home at the top. No adjacent page intruded at the right edge, the labels fit and all four dock icons were separate. Clock showed the heading, two city names, the times and the selected World Clock tab. The remaining tab icons were missing and the Weather widget showed Unavailable.

A separate restore verified the Liquid Glass switch, recovery after WebGPU device loss, pause and resume, a single local page request and unchanged disk modification times.

## Older sessions

A saved session retains the screen size that iOS used when it started. If the header still says 640 × 1384, load the new checkpoint with the same three original files. Alternatively, save any changes you want to keep, choose **Stop** and **Remove checkpoint**, leave **Reduced resolution** off, and start from the three system files. A new boot can take many minutes. Removing the checkpoint from the picker leaves the file on disk.

The guest system and checkpoints are private. The [source archive](Tabphone-source.zip) contains the reproduction commands and the earlier timing comparisons on the narrow display. The targets of response within 250 ms, Clock within two seconds and Home within one second remain open.
