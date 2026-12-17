from pathlib import Path
src=Path('README.md')
s=src.read_text()
a=s.index('\n\nThe browser bridge recognizes')
s=s[:a]+'''
| Core Image color matrix | WebGPU applies a 4 × 4 matrix and bias to in-place four-channel half-float tiles up to 128 × 128. It rounds after each of four ARM64 fused operations per channel. |'''+s[a:]
s=s.replace('Fifteen instruction boundaries','Sixteen graphics boundaries').replace('three vImage operations, two display','three vImage operations, one Core Image transform, two display')
a=s.index('For horizontal and edge-clamped')
s=s[:a]+'''The Core Image worker passes the tile number, job dimensions, image descriptor and matrix. Wasm checks the calling site and verifies the entire routine. It validates each row of the tile for reading and writing before submission. The shader uses integer significands and round-to-nearest-even so a GPU cannot round an intermediate product early. Its status words carry inexact and underflow flags. If any intermediate overflows, the worker discards the entire result and continues in the original guest code. The same fallback handles nonfinite inputs, unsupported FPCR modes, unavailable GPU execution and inaccessible memory. A successful operation changes only the tile's active pixels and reproduces the worker's exit registers and flags.

'''+s[a:]
s=s.replace('Workers use the measured round trip','For the vImage and QuartzCore operations, workers use the measured round trip')
s=s.replace('live in `app/blend.mjs` and `app/display.mjs`','live in `app/blend.mjs`, `app/color.mjs` and `app/display.mjs`')
s=s.replace('position, bounds, opacity and uniform scale','position, bounds, corner radius, opacity and uniform scale')
s=s.replace('It approximates the rounded mask and fills exposed regions with diffuse colors sampled from the edges.', '''It applies the guest's animated corner radius when it observes a write on the window or on a plane in the same process with matching position, bounds and scale. The shader approximates the mask with a rounded rectangle. Without a matching value it estimates the radius from the scale. It fills exposed regions with diffuse colors sampled from the edges.''')
a=s.index('Linked system JIT regions')
s=s[:a]+'''Tabphone opts the browser system into a Carryseed 0.1.5 compatibility path for the ARM64 PACGA instruction. On this build the guest normally delivers SIGILL, runs its software implementation and returns from the signal. After the ordinary interrupt and instruction-fetch checks, Wasm can compute the same SipHash-2-4 result directly. It verifies the executable handler and reads the enabled flag and per-guest state through the current user mapping on every operation. No key is cached or sent to JavaScript. Other handlers, non-matching code, privileged instructions, unreadable state and unrecognized addresses retain normal exception handling. The accelerated path counts one instruction. It does not reproduce time spent in Linux's signal machinery.

The JIT's SIMD helper handles finite half-precision vector multiplication, reciprocal and inverse square root refinement steps, and extrema in default floating-point mode. It touches just the operand lanes and writes the destination only after every lane passes validation. A double-precision intermediate can exactly represent the product of two finite halves and the subtraction from 2 or 3 in the refinement step. Explicit rounding restores half precision and accumulates the ARM exception flags. Unsupported modes and nonfinite inputs use the original interpreter.

'''+s[a:]
s=s.replace('Continued touches use smaller runs,','The four-core browser limits a normal panel run to 1.4 million shared steps. Continued touches use smaller runs of 240,000 steps,')
s=s.replace('No guest files are needed for either test.', '''For the Core Image test, run `node app/check-matrix.mjs "$LOOPBACK_URL"` with another fresh URL and stable Rust installed. It builds a test oracle from Vetro’s ARM floating-point model and compares GPU output words and per-pixel flags. These checks use generated data only.''')
s=s.replace('Set `DRAG=1` for the separate pointer', 'Set `MATRIX=1` with `DIRECT=1` to additionally require Core Image matrix submissions. Set `DRAG=1` for the separate pointer')
s=s.replace('### Core Animation and kernel work','### Earlier Core Animation and kernel work',1)
src.write_text(s)
