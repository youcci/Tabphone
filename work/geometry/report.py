from pathlib import Path
src=Path('geometry/baseline/README.md').read_text()
def paragraph(prefix,body):
 global src
 a=src.index(prefix)
 b=src.index('\n\n',a)
 src=src[:a]+body+src[b:]
paragraph('**Performance.**',"""**Display.** New boots use the original device resolution. On this iPhone the display measures 390 × 844 points, backed by 1170 × 2532 pixels. An older 640 × 1384 save restores its narrow layout. For that case, use **Stop**, **Remove checkpoint**, then **Start** to boot at the original size. Removing a checkpoint from the picker leaves the file on disk.

**Performance.** The detailed timing comparisons below used the earlier 640 × 1384 display. The original panel has about 3.34 times as many pixels, and its interaction times can be longer. See [display tests](#display-tests) for the new configuration.""")
paragraph('**iOS tools** runs',"""**iOS tools** runs two short tests in the serial console. System boot uses the device’s original display at a requested 15 Hz. The optional **Reduced resolution** setting requests 780 × 1688 pixels at 10 Hz for iPhone images. The lower scale can still cause oversized controls. Keep this option off for accurate sizing and for other device families. Actual guest frame rates can be far lower. Four cores are recommended on a fast desktop with ample RAM.""")
src=src.replace('it then checks `../work/checkpoints/Settled.tps` (the measured Home Screen),','it then checks `../work/checkpoints/NativeDisplay.tps` (the original resolution), `../work/checkpoints/Settled.tps` (the earlier compact Home Screen),')
i=src.index('### Current interaction tests')
j=src.index('### Checkpoint training on four cores',i)
display=Path('geometry/results.md').read_text().strip()
src=src[:i]+"""### Display tests

"""+display+"""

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

"""+src[j:]
src=src.replace('The current release passed 431 Rust library and system tests, two native checkpoint hint tests, 55 native JIT tests and 35 JavaScript tests', 'The current release passed 433 Rust library and system tests, two native checkpoint hint tests, 55 native JIT tests and 36 JavaScript tests')
src=src.replace('The launcher continues to use the existing settled checkpoint for the interactive measurements.', 'The earlier interactive measurements used the settled compact checkpoint.')
src=src.replace('On this compact display the Weather', 'On the old compact display the Weather')
src=src.replace('node app/check-display.mjs\n','node app/check-display.mjs\nnode app/check-layout.mjs Tabphone.html\n')
src=src.replace('node app/check-arm64.mjs Tabphone.html\n','node app/check-arm64.mjs Tabphone.html\nnode app/check-regions.mjs Tabphone.html\n')
src=src.replace('The display check requires a hardware WebGPU adapter.', """The layout check uses synthetic frames with the packaged HTML. It checks display proportions, the physical bezel, pointer coordinates, default resolution and switching back from a saved session. The region test runs a graph of branches across 1,024 ARM64 code pages. Pass two HTML paths to compare builds. It verifies register values and reports first and third circuit times.

The display check requires a hardware WebGPU adapter.""")
src=src.replace('To reproduce the interactive benchmark on the tested compact Home Screen','To reproduce the earlier interactive benchmark on the tested compact Home Screen')
Path('README.md').write_text(src)

src=src.replace('To reproduce the earlier interactive benchmark on the tested compact Home Screen, check first that Clock is at 60% of the width and 42% of the height.', 'For the native iPhone test, check that Clock is at 60% of the width and 46% of the height. The older compact benchmark expects Clock at 60% of the width and 42% of the height.')
Path('README.md').write_text(src)
