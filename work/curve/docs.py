from results import *
import json
s=Path('curve/before.md').read_text()
a=results('arc')
b=results('trim')
m=med(a)
passed,gap=stats(a)
assert all(f[3]>=250 for row in a for f in row) and all(row[0][0]>=2 and row[1][0]>=1 for row in a)
intro=f"""**Performance.** In six round trips from a saved Home Screen, reopening Clock took a median {m[0][0]:.3f} seconds and swiping Home took {m[1][0]:.3f} seconds. The median time to the first visible motion was {m[0][3]/1000:.2f} seconds on opening and {m[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. See the [repeated comparison](#repeated-comparison-on-the-settled-checkpoint) for the first reopen after each restore and the four later reopens.

"""
s=s[:s.index('**Performance.**')]+intro+s[s.index('## Start'):]
s=s.replace('| RenderBox color matrix |',"""| QuartzCore corner distance and normal vectors | Wasm translates a row of up to 512 samples at a time and caches the computed bytes. The guest runs the last pixel of every row. |
| RenderBox color matrix |""").replace('Eighteen graphics','Nineteen graphics').replace('seven QuartzCore samplers, a QuartzCore color transform','seven QuartzCore samplers, a corner rasterizer, a QuartzCore color transform')
s=s.replace('The half-float sampler reads',"""The corner rasterizer replaces the inner loop of one unrotated QuartzCore shape. The bridge checks the instruction bytes, stack frame, constants, register layout, FP mode, cumulative flags and writable memory. It computes a signed distance and two normal components per pixel. It keeps ARM rounding between operations, including the two reciprocal square root refinements. Unsupported values, changes to the normal transform, and rows that could introduce a new floating-point exception stay on ARM64. The last iteration still executes in the guest, preserving the temporary stack bytes, final register values and return.

Each core has up to 4,096 cached spans. A hash selects a slot. The origin, geometry, sample increment and length must all match before reusing bytes. The cache holds only results from the Wasm calculation. The worker reports both total translated pixels and the subset reused on its `[corners]` line. The eight existing WebGPU compute paths continue to handle larger image jobs. This short-row calculation uses Wasm so the guest can read the row immediately without waiting for a GPU readback.

The half-float sampler reads""")
before=s[:s.index('| Session and cycle')]
after=s[s.index('### ARM64 register traffic'):].replace('### ARM64 register traffic','### Earlier ARM64 register traffic').replace('The current release passed 422','The current release passed 426')
after=after.replace('cargo test --locked -p vetro-machine --lib cold_fetch','cargo test --locked -p vetro-machine --lib -- cold_fetch shape::tests')
after=after.replace('MATRIX=1 TINT=1 HALF_SPANS=1','MATRIX=1 CORNERS=1 TINT=1 HALF_SPANS=1').replace('Set `WEBGPU=1` to require','Set `CORNERS=1` to check the Wasm corner calculation and repeated rows on a compatible guest. Set `WEBGPU=1` to require')
s=before+"""| Session and cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
"""
for i,r in enumerate(a):
 s+=f'| {i//3+1}.{i%3+1} | {cells(r)} |\n'
g0,g1=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',Path('stretch/arc-gate.log').read_text()).groups())
gpu=Path('stretch/arc-coverage.log').read_text()
def get(k):
 return int(re.search(k+": '([0-9]+)'",gpu).group(1))
assert all(get(x)>0 for x in 'resamples blends expansions masks tints halfSpans matrices packs'.split())
c,h=re.findall(r'frame candidate after ([0-9.]+) s',gpu)
def corners(t): return tuple(map(int,re.search(r'\[corners\] (\d+) Wasm pixels, (\d+) reused',t).groups()))
pixels,reused=corners(gpu)
s+=f"""| Median | {cells(m)} |

{passed} of the twelve animations met both frame requirements using unrounded measurements. The longest interval between distinct frames was {gap:.2f} ms. The final guest swap arrived a median {m[0][4]/1000:.2f} seconds after the last opening layer draw and {m[1][4]/1000:.2f} seconds after the last closing draw. All twelve actions missed the first-motion and matching-surface deadlines.

The previous ten-second and 15 FPS requirement passed in a separate three-cycle test with median times of {g0:.3f} seconds for Clock and {g1:.3f} seconds for Home. The captures come from the last cycle, four seconds after a matching Clock image and three seconds after a matching Home image. Clock still shows clipped controls at the bottom. Recognizing an image cannot establish that all controls are drawn or the app is ready for further input.

On the busier Interactive checkpoint the launcher test exercised all eight GPU paths on {get("processedPixels"):,} pixels, including {get("matrices"):,} RenderBox matrices, {get("tints"):,} QuartzCore tints and {get("halfSpans"):,} half-float spans. The last worker sample reported {pixels:,} translated corner pixels including {reused:,} reused results. Clock took {c} seconds and Home took {h} seconds. The largest interval between changed frames in this test was {max(map(float,re.findall('maxGapMs: ([0-9.]+)',gpu))):.2f} ms.

### Repeated comparison on the settled checkpoint

The first pair ran the corner build before the general JIT build. A second pair reversed the order. The table shows medians in seconds for six actions per direction, then the two first actions after restore and the four later actions separately.

| Sample | Prior Clock | Current Clock | Prior Home | Current Home |
| --- | ---: | ---: | ---: | ---: |
"""
for label,fn in [('All',med),('First after restore',first),('Subsequent',later)]:
 x,y=fn(b),fn(a)
 s+=f'| {label} | {x[0][0]:.3f} | {y[0][0]:.3f} | {x[1][0]:.3f} | {y[1][0]:.3f} |\n'
total,reuse=map(sum,zip(*(corners(log('arc-'+suffix)) for suffix in ['first','repeat'])))
s+=f"""
The median time to first motion changed from {med(b)[0][3]:.0f} to {m[0][3]:.0f} ms on opening and {med(b)[1][3]:.0f} to {m[1][3]:.0f} ms on closing. The prior build met both frame requirements during {stats(b)[0]} of twelve animations. The first closing animation of the second session had a 283 ms gap. The longest gap on the prior build was {stats(b)[1]:.2f} ms. Both first actions after restore took longer on this build. The later actions had lower median times. Guest scheduling and background work varied. Two sessions per build cannot establish a reliable change in application latency.

The median time from browser input to the coordinator worker was 1.69 ms on presses and 2.08 ms on swipes. Four of the six Clock taps produced an identifiable darkened icon before moving. The median for those four was 245 ms. This local press feedback does not count as a moving layer. First motion still took more than a second in the median case. A separate GPU delivery measurement over 94 and 102 swaps in these two sessions gave median times of 3.23 and 3.21 ms from worker posting to GPU completion.

### Corner rendering tests

Across the two timed sessions the last worker samples counted {total:,} pixels handled by the corner routine including {reuse:,} reused results ({100*reuse/total:.1f}%). These counters include idle time and intermediate screens. Each accepted pixel would otherwise run 171 ARM64 instructions. Different scheduling can affect the number of frames that iOS renders.

On this Mac a separate interpreter test ran the original ARM64 loop for 360,448 pixels with 32 observed shape configurations and synthetic coordinate variations. The Wasm routine accepted 351,744 pixels and matched the reference bytes, final coordinates and floating-point status for those rows. Direct calculation and cached output both passed. The other 8,704 pixels fell back to the guest. The included Rust tests use synthetic geometry and reference hashes, plus bit-level checks at every binary16 rounding boundary within range and 10,000 reciprocal square root inputs.

"""
grid=json.loads(Path('curve/grid.log').read_text().splitlines()[-1])
u,v=grid['medians']
s+=f"""An isolated Chromium benchmark generated a 256 × 256 test shape in both the ARM64 JIT and Wasm rasterizer. All 262,144 output bytes matched on every pass. After three warmups, the seven alternating timed samples had medians of {u:.2f} ms with the JIT and {v:.2f} ms for direct calculation without cache reuse. This isolates the arithmetic and loop. It excludes the browser bridge checks, transfer to guest RAM and other iOS work.

"""
s+=after
assert len(s.splitlines())>600
Path('README.md').write_text(s)
