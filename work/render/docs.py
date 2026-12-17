from pathlib import Path
src=Path('README.md')
s=Path('render/previous.md').read_text()
s=s.replace('A second compute shader expands finite half values','A compute shader expands finite half values')
s=s.replace('The browser bridge recognizes specific ARM64 code','''| QuartzCore color and coverage-mask sampling | WebGPU interpolates four neighboring samples for each pixel. It supports horizontal, affine and edge-clamped spans. The two stages round separately, just as on the guest CPU. Short spans can use Wasm SIMD. |
| vImage planar 32-bit float to 16-bit float | WGSL packs two samples into each output word with round-to-nearest-even. Wasm tracks the inexact flag. Out-of-range values, nonfinite values, nonzero binary32 subnormals, odd counts and unsupported floating-point modes return to the guest. |

The browser bridge recognizes specific ARM64 code''').replace('guest code. |\n\n| QuartzCore','guest code. |\n| QuartzCore')
s=s.replace('The JIT leaves four entry points to the interpreter.', 'Eleven entry points pass through the interpreter, including six QuartzCore sampling routines, three vImage operations and two display boundaries.')
s=s.replace('For display, Wasm keeps', '''Each core keeps a bounded cache of GPU results for small, repetitive jobs. The cache uses a short signature to select one of 256 slots per operation. It compares all source bytes and interpolation weights before copying any result. It also checks the destination again. Reusing an output requires no GPU readback. The console reports completed WebGPU jobs, Wasm jobs and cached draws separately. The cache stays in worker memory for this session and is excluded from saved checkpoints.

For display, Wasm keeps''')
s=s.replace('### ARM64 JIT comparison', '''### QuartzCore and vImage checks

The graphics test runs the real shared-buffer protocol from two browser workers. It compares color and mask spans with an independent weighted-sum reference, checks all 63,488 finite half encodings and checks conversion at all halfway values between adjacent finite halves of either sign. It also covers oversized and unknown jobs, GPU channel shutdown and timeout recovery.

An instrumented development build sampled 1,578 calls during a Clock round trip. It computed the translated result, let the original ARM64 routine write the destination and compared the result and floating-point status on return. All 1,096,572 bytes and all sampled status values matched. The workload exercised five of the six QuartzCore routines and the new vImage pack operation. Separately, a browser test compared all six original QuartzCore routines with WebGPU on 24 generated spans, including affine masks. Every byte matched. These local comparisons used the prepared system's routines. No guest code is distributed with the tests.

### Earlier ARM64 JIT comparison''')
s=s.replace('Set `DRAG=1` for ', 'Set `RENDER=1` together with `DIRECT=1` to require WebGPU color resampling, mask sampling and half packing, and to print the most recent cache counters. Set `DRAG=1` for ')
s=s.replace('GPU submissions from both vImage operations','GPU submissions for vImage blending and expansion')
src.write_text(s)
