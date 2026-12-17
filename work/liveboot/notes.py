from pathlib import Path
for name in ['README.md','vgpu/performance.md']:
 p=Path(name)
 s=p.read_text()
 s=s.replace('A cold system boot reached the Apple logo. The Home Screen still requires the ordinary display path.', 'A full cold boot on build 24B156 reached the Home Screen, opened Clock and switched to Stopwatch with guest QuartzCore glass shaders running on WebGPU. Support remains experimental.').replace('**[Liquid Glass](#liquid-glass)** now translates','In the ordinary saved-session path, **[Liquid Glass](#liquid-glass)** translates')
 s=s.replace('A fourth test renders seven fixed-function QuartzCore variants.', 'A fourth test renders eight fixed-function QuartzCore variants, including perspective interpolation.').replace('The seventh uses the function constants that the display service sent at wake.', 'The edge test uses function constants that the display service sent at wake.').replace('All twelve tested downsample,', 'Eleven additional transition variants check pipeline creation and resource selection, including the gamma lookup, mask, noise and second sampler. All twelve tested downsample,')
 a=s.index('**Experimental Metal has not yet reached Home.**')
 b=s.index('\n##',a)
 s=s[:a]+'''**Experimental Metal reached Home on iOS build 24B156.** Use the launcher with **Image**, **rootfs.img** and **data.img**. Leave out the checkpoint or click **Remove checkpoint**. Select **System boot**, four cores and **Experimental Metal**, then click **Start**. The guest runs its 28-buffer test first. Allow several minutes for launchd, SpringBoard and the Lock Screen. If the screen sleeps, click **Wake**. Wait for the clock and controls, then click **Swipe up**. It can take tens of seconds for a gesture to complete. The icons can appear before the wallpaper.

The cold boot uses a disposable disk overlay. It disables checkpoint saving and the saved session’s glass reconstruction. The Linux guest, Carryseed iOS user space, ARM64 translation and Metal translation run in Chromium. A local launcher serves the standalone page once to enable parallel WebAssembly. Rendering uses the browser’s WebGPU device. No separate graphics server is involved.

In the first diagnostic boot I paused rejected requests, updated the translator and retried them in place. The system reached a full-color 1170 × 2532 Home Screen. Clock opened, and switching to Stopwatch completed a 738-operation submission with `glass_background_sdf_minimal_lph` and `glass_foreground_sdf_lph`. Returning Home completed a 1,445-operation submission with `glass_background_sdf_cr_lph` and `glass_background_cr_lph`. Only new pipelines created after the diagnostic update carried execution labels. The screen later stopped changing despite completed WebGPU submissions. The last visible screen was Home. A Settings launch was unconfirmed in this run.

Read the serial console **after launchd**. A “Translated” entry means that the pipeline compiled. “QuartzCore glass executed” records a change in the set of glass functions used by completed draws. The device reports this after submission and shared-buffer readback. The startup conformance program uses its own controlled images. Its results alone do not verify a system or app screen.

**Limits.** The translator handles specific shader families and resource layouts. Other iOS builds, arbitrary app shaders, concurrent color outputs and some texture operations remain unsupported. A rejection can stop the display. The test guest also reported a ChronoCore breakpoint during startup. The browser has no pixel-for-pixel reference for an iPhone, and no test covers every app. App launches and gestures remain slow. The ordinary Home, Clock and Control Center images and performance measurements below refer to the saved session.

The hardware integration test in `app/check-surface.mjs` reads back both extended-range IOSurface formats, including an odd row width, independent alpha and padding. It checks A8 sampling, the two stages of luminance reduction, and the base and reduced mips produced by three QuartzCore imageblock kernels. The bridge checks AIR identities and interfaces before using the specialized WebGPU reductions. Render targets use half-float intermediates, so precision and rounding during blending can differ from Metal.
'''+s[b:]
 if name=='vgpu/performance.md':
  s=s.replace('[Experimental boot](Tabphone-Metal-boot.png)', '[Apple logo](Tabphone-Metal-boot.png) · [Experimental Metal Home](Tabphone-Metal-Home.png) · [World Clock](Tabphone-Metal-Clock.png) · [Stopwatch with completed glass draws](Tabphone-Metal-Stopwatch.png)')
 else:
  a=s.index('A luminance pass reads the previous pixel')
  b=s.index(' BGR5A1 supports transfers',a)
  s=s[:a]+'''The browser snapshots the current scissor region before each triangle that fetches its own attachment. Overlapping triangles therefore observe previous draws in submission order. A pool reuses snapshot textures within the command buffer. The implementation limits such draws to 512 triangles in a pass. An auxiliary mask can be cleared, written in its own pass and read by a later draw.

The device serializes submissions. It bounds retained resources at 768 MiB per client and 1 GiB across clients, with a 32 MiB buffer limit. It includes selected MPSImage filters, imageblock mip generation and two luminance reductions.''' +s[b:]
  s=s.replace('The device backs non-overlapping private heap allocations with separate WebGPU objects.', 'The device allocates separate WebGPU objects for live private textures. Automatic heaps can recycle offsets after a resource becomes aliasable. Explicit placements must stay disjoint.')
  s=s.replace('node app/check-fixed.mjs /path/to/inputs/data.img','node app/check-fixed.mjs /path/to/inputs/data.img\nnode app/check-surface.mjs /path/to/inputs/data.img')
  s=s.replace('A frame by itself does not establish that the system reached Home.', '''A frame by itself does not establish that the system reached Home.

For the stock 24B156 layout, run `CHECK_HOME=1 node app/check-guest-metal.mjs "$url" /path/to/inputs` with a fresh one-shot URL. This mode includes the full cold boot, wakes the screen, swipes up and checks the rendered dock, icons and wallpaper along with completed glass background and foreground programs after launchd. It fails on rejected pipelines. Set `OBSERVE` to change the default 300 observations. Layout changes or a different wallpaper can cause a false negative. The landmark check is only part of the test suite.''')
 p.write_text(s)
