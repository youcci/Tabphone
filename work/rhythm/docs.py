from pathlib import Path
import re,statistics
from statistics import median
old=Path('rhythm/start-readme.md').read_text()
s=old.replace('Sixteen graphics boundaries pass through the interpreter, including six QuartzCore sampling routines, three vImage operations, one RenderBox transform, two display boundaries and four Core Animation observers.', 'Eighteen graphics boundaries pass through the interpreter. They cover seven QuartzCore samplers, a QuartzCore color transform, three vImage operations, one RenderBox transform, two display boundaries and four Core Animation observers.')
s=s.replace('| RenderBox color matrix |', '''| QuartzCore half-float sampling | One WebGPU dispatch reads four packed RGBA neighbors per output, expands their custom 16-bit components, quantizes them to BGRA bytes and performs two separately rounded interpolation steps. Wasm uses a lookup table and SIMD for short spans. |
| QuartzCore premultiplied BGRA8 color transform | WebGPU unpremultiplies the source, applies a color matrix and bias, multiplies RGB by the transformed alpha and packs four clamped bytes. Wasm resolves uncertain pixels with single-precision fused operations. |
| RenderBox color matrix |''',1)
s=s.replace('The RenderBox worker passes', '''The half-float sampler reads the actual texture pointer, pitch and transform after the guest sets up its loop. It verifies the loop, both conversion helpers and their shift constants. The conversion repeats mantissa bits when forming a 32-bit component. The integer shader reproduces the single rounding exception at `0x3aaa`. Nonfinite samples stay on ARM64. The final pixel runs in the guest so it performs the normal register updates and returns through its own epilogue.

The BGRA8 transform uses 21 fractional bits on WebGPU. The bridge accepts finite coefficients of magnitude at most two and requires the sum of absolute coefficients, including the bias, to be at most four for each output. Near a rounding boundary, or for non-premultiplied input, the shader asks Wasm to resolve the pixel. A 4,096-entry per-core cache checks the input color and resets on a matrix change. The last nontransparent pixel and trailing transparent pixels stay on ARM64. Both new operations require the expected caller, memory layout, floating-point mode and cumulative flags.

The RenderBox worker passes''',1)
s=s.replace('For the vImage and QuartzCore operations, workers use','For vImage and QuartzCore sampling, workers use').replace('They periodically measure it again using an eligible call.', 'They periodically measure it again using an eligible call. For BGRA8 transforms, each worker samples an eligible span of at least 128 pixels and waits 256 to 4,096 calls between submissions depending on observed latency.')
s=s.replace('`app/blend.mjs`, `app/color.mjs` and `app/display.mjs`.', '`app/blend.mjs`, `app/color.mjs`, `app/tint.mjs`, `app/half-span.mjs` and `app/display.mjs`.')
s=s.replace('### ARM64 and input performance\n', '''### ARM64 and input performance

The ARM64 JIT translates PC-relative SIMD loads of 32, 64 and 128 bits. The instruction address is known at compile time. The data still comes from the current guest mapping on every execution. A short load clears unused bits, and a fault in either part of a 128-bit load leaves the register unchanged.

Cold boot uses a slower virtual clock while services start. At the first user input Tabphone stops the cores, switches to the interactive rate, restarts them and delivers queued events in order. The guest process priority scan stops once the display services have been prioritized, or after 36 passes. These startup changes apply to new boots. Resuming an earlier checkpoint also restores any background processes that were already running when it was saved.

In parallel sessions each core reports its completed instruction count when its execution slice ends. The UI samples their sum about twice per second. It excludes the virtual time allocated to sleeping cores and idle jumps. It also excludes work removed by graphics translation. Earlier parallel builds inferred instructions from a virtual clock that advanced faster when other cores slept. Their instruction counts and MIPS can overstate CPU work. Wall-clock launch times and GPU timings are independent of these counters.
''',1)
s=s.replace('### Previous boot tests', '''### Cold boot and previous boot tests

A development build with the startup changes reached the compact Home Screen from disk in about nine minutes on this Mac. The browser displayed the Lock Screen after a wake event and accepted a swipe. Some icons were still placeholders. This was a separate run before the last graphics changes. Its one page request and unchanged disk modification times were verified on shutdown. The launcher continues to use the existing settled checkpoint for the interactive measurements.
''')
s=s.replace('The display check requires a hardware WebGPU adapter.', 'The display check requires a hardware WebGPU adapter. The sampling checks cover every finite half-precision component and additional rows of different widths.').replace('These checks use generated data only.', 'Run `node app/check-tint.mjs "$LOOPBACK_URL"` on another fresh URL to check the BGRA8 transform and its retry path. These checks use generated data only.')
s=s.replace('It includes cold and translated integer flag operations, inverse square root estimates','It includes PC-relative SIMD loads, cold and translated integer flag operations, inverse square root estimates')
s=s.replace('run `DIRECT=1 WEBGPU=1 RENDER=1 MATRIX=1`','run `DIRECT=1 WEBGPU=1 RENDER=1 MATRIX=1 TINT=1 HALF_SPANS=1`')
s=s.replace('Set `DRAG=1` for the separate pointer handoff test.', 'Use `TINT=1` and `HALF_SPANS=1` with `DIRECT=1` to require both additional QuartzCore pipelines. Set `DRAG=1` for the separate pointer handoff test.')
s=s.replace('### Effect of the ARM64 changes','### Previous ARM64 and interaction results')
s=s.replace('The guest CPU work estimate uses the nearest previous worker samples and can miss part of the interval.', 'The guest CPU work estimate uses the nearest previous worker samples and can miss part of the interval. Use a current build to exclude idle core shares.')
head=s[:s.index('The stricter test still fails.')]
history=s[s.index('The stricter test still fails.'):s.index('### Remaining work')]
history=history.replace('The stricter test still fails. On this Mac','In the previous build,').replace('Both runs used the release HTML','Both runs used that release HTML').replace('a separate control','a separate control')
tail='### Previous ARM64 and interaction results\n\n'+history+s[s.index('Immediately before run B,'):]
Path('rhythm/head.md').write_text(head)
Path('rhythm/tail.md').write_text(tail)
